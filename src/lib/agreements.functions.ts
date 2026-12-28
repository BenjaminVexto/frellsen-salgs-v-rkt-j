import { kraevIntern } from "@/lib/kraev-intern";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  aftaleLinjeSynlig,
  aftaleLinjeVises,
  undertrykkelseForKunde,
  type AftaleRegel,
  type SuppressionMap,
} from "@/lib/master-agreement";
import { aftaleAntal, aftaleVismaNavn, kodeTekst } from "@/lib/aftale-visma";
import { hentVismaIndeks } from "@/lib/aftale-visma.server";

async function ensureAdmin(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: kun administratorer");
}

const BUCKET = "agreement-documents";

export const AGREEMENT_TYPES = ["offentlig", "erhverv", "ski", "ukendt"] as const;
export type AgreementType = (typeof AGREEMENT_TYPES)[number];

const baseInput = {
  // Navnet kommer altid fra Visma; feltet modtages kun som reserve, når Visma ikke har et navn for koden.
  name: z.string().trim().max(255).optional(),
  kp1_code: z.string().trim().max(50).nullable().optional(),
  kp2_code: z.string().trim().max(50).nullable().optional(),
  valid_from: z.string().nullable().optional(),
  valid_to: z.string().nullable().optional(),
  is_public_sector: z.boolean(),
  maskiner_folger_hovedaftale: z.boolean().optional(),
  ansvarlig_id: z.string().uuid().nullable().optional(),
  governing_party_name: z.string().trim().max(255).nullable().optional(),
  governing_party_company_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  aftale_type: z.enum(AGREEMENT_TYPES).optional(),
  aftale_type_manuel: z.boolean().optional(),
};

// PostgREST-filter: feltet starter med koden ("59", "59 ...", "59[...", "59\t...").
function kodeFilter(col: string, code: string): string {
  return [`${col}.eq.${code}`, `${col}.ilike.${code} %`, `${col}.ilike.${code}[%`, `${col}.ilike.${code}\t%`].join(",");
}
const kode = (v: string | null | undefined) => {
  const k = String(v ?? "").trim();
  return /^\d{1,6}$/.test(k) ? k : null;
};

// Aftalerækkerne med navn og antal konti fra Visma (KP1, KP2 eller begge; afløste konti tælles ikke).
// Navnet udledes ved visning; det gemte navn ændres ikke.
export const listAgreements = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async () => {
    const [{ data: agreements, error }, idx] = await Promise.all([
      supabaseAdmin.from("agreements").select("*"),
      hentVismaIndeks(),
    ]);
    if (error) throw new Error(error.message);
    return (agreements ?? [])
      .map((a: any) => {
        const antal = aftaleAntal(a, idx);
        const name = aftaleVismaNavn(a, idx);
        return {
          ...a,
          name,
          aftale_type: a.aftale_type_manuel ? a.aftale_type : deriveAgreementTypeFromName(name),
          company_count: antal.konti,
          active_count: antal.aktive,
        };
      })
      .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name), "da"));
  });

// Vismas prisgrupper med navn og antal konti – til de linjer i aftalelisten, der ikke har en aftalerække.
export const listVismaGrupper = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async () => {
    const idx = await hentVismaIndeks();
    return { navn: idx.navn, antal: idx.antal };
  });

// Aftaler kommer kun fra Vismas prisgrupper: en række oprettes kun for en eksisterende KP1- eller KP2-kode, når
// administratoren vil tilføje dokument, gyldighed, noter eller hakket om maskinudløb. Navnet tages fra Visma.
export const createAgreement = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) => z.object(baseInput).parse(input))
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);
    const k1 = kode(data.kp1_code);
    const k2 = kode(data.kp2_code);
    if (!k1 && !k2) throw new Error("Aftaler kommer kun fra Vismas prisgrupper");
    let findes = supabaseAdmin.from("agreements").select("id");
    findes = k1 ? findes.eq("kp1_code", k1) : findes.is("kp1_code", null);
    findes = k2 ? findes.eq("kp2_code", k2) : findes.is("kp2_code", null);
    const { data: f, error: fErr } = await findes.limit(1);
    if (fErr) throw new Error(fErr.message);
    if (f?.length) throw new Error("Aftalen findes allerede");
    const idx = await hentVismaIndeks();
    const name = aftaleVismaNavn({ kp1_code: k1, kp2_code: k2, name: data.name ?? null }, idx);
    const { data: row, error } = await supabaseAdmin
      .from("agreements")
      .insert({
        name,
        kp1_code: k1,
        kp2_code: k2,
        valid_from: data.valid_from ?? null,
        valid_to: data.valid_to ?? null,
        is_public_sector: data.is_public_sector,
        maskiner_folger_hovedaftale: data.maskiner_folger_hovedaftale ?? false,
        ansvarlig_id: data.ansvarlig_id ?? null,
        notes: data.notes ?? null,
        created_by: context.userId,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    // KAM står nu på aftalerækken: ryd den særskilt gemte KAM for samme prisgruppe.
    if (!(k1 && k2)) {
      await supabaseAdmin.from("kam_tildeling").delete().eq("niveau", k2 ? "kp2" : "kp1").eq("noegle", (k2 ?? k1)!);
    }

    // Registrér i importhistorik så aftalen kan slettes derfra
    await supabaseAdmin.from("import_batches").insert({
      kind: "agreement",
      filename: `Aftale: ${name}`,
      created_by: context.userId,
      company_count: 0,
      item_count: 1,
      payload: { agreement_id: row.id } as any,
    });

    return { id: row.id };
  });

// Retter kun CRM'ets egne oplysninger. Navn og KP-koder kommer fra Visma og ændres aldrig herfra;
// felter, der ikke sendes med, bliver stående.
export const updateAgreement = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid(), ...baseInput }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);
    const patch: Record<string, unknown> = {
      valid_from: data.valid_from ?? null,
      valid_to: data.valid_to ?? null,
      is_public_sector: data.is_public_sector,
      maskiner_folger_hovedaftale: data.maskiner_folger_hovedaftale ?? false,
      notes: data.notes ?? null,
    };
    if (data.ansvarlig_id !== undefined) patch["ansvarlig_id"] = data.ansvarlig_id;
    if (data.governing_party_name !== undefined) patch["governing_party_name"] = data.governing_party_name;
    if (data.governing_party_company_id !== undefined) patch["governing_party_company_id"] = data.governing_party_company_id;
    const { data: r, error } = await supabaseAdmin.from("agreements").update(patch as any).eq("id", data.id).select("id");
    if (error) throw new Error(error.message);
    if (!r?.length) throw new Error("Aftalen blev ikke fundet");
    return { ok: true };
  });

export const deleteAgreement = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);
    const { data: row } = await supabaseAdmin
      .from("agreements")
      .select("document_path")
      .eq("id", data.id)
      .maybeSingle();
    if (row?.document_path) {
      await supabaseAdmin.storage.from(BUCKET).remove([row.document_path]);
    }
    const { error } = await supabaseAdmin
      .from("agreements")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const uploadAgreementDocument = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z
      .object({
        agreement_id: z.string().uuid(),
        filename: z.string().trim().min(1).max(255),
        file_base64: z.string().min(1),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);

    const buffer = Buffer.from(data.file_base64, "base64");
    if (buffer.byteLength > 10 * 1024 * 1024) {
      throw new Error("Filen er for stor (max 10 MB)");
    }

    const { data: existing } = await supabaseAdmin
      .from("agreements")
      .select("document_path")
      .eq("id", data.agreement_id)
      .maybeSingle();
    if (existing?.document_path) {
      await supabaseAdmin.storage.from(BUCKET).remove([existing.document_path]);
    }

    const safeName = data.filename.replace(/[^\w.\-]+/g, "_");
    const path = `${data.agreement_id}/${Date.now()}_${safeName}`;

    const { error: upErr } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(path, buffer, { contentType: "application/pdf", upsert: false });
    if (upErr) throw new Error(upErr.message);

    const { error: dbErr } = await supabaseAdmin
      .from("agreements")
      .update({ document_path: path, document_filename: data.filename })
      .eq("id", data.agreement_id);
    if (dbErr) {
      await supabaseAdmin.storage.from(BUCKET).remove([path]);
      throw new Error(dbErr.message);
    }
    return { path };
  });

export const getAgreementDocumentUrl = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ agreement_id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data }) => {
    const { data: row } = await supabaseAdmin
      .from("agreements")
      .select("document_path, document_filename")
      .eq("id", data.agreement_id)
      .maybeSingle();
    if (!row?.document_path) throw new Error("Intet dokument");
    const { data: signed, error } = await supabaseAdmin.storage
      .from(BUCKET)
      .createSignedUrl(row.document_path, 3600);
    if (error) throw new Error(error.message);
    return { url: signed.signedUrl, filename: row.document_filename };
  });

export const downloadAgreementDocument = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ agreement_id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data }) => {
    const { data: row } = await supabaseAdmin
      .from("agreements")
      .select("document_path, document_filename")
      .eq("id", data.agreement_id)
      .maybeSingle();
    if (!row?.document_path) throw new Error("Intet dokument");
    const { data: file, error } = await supabaseAdmin.storage
      .from(BUCKET)
      .download(row.document_path);
    if (error || !file) throw new Error(error?.message ?? "Kunne ikke hente fil");
    const buf = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < buf.length; i += chunk) {
      binary += String.fromCharCode(...buf.subarray(i, i + chunk));
    }
    const base64 = btoa(binary);
    return {
      base64,
      filename: row.document_filename ?? "aftale.pdf",
      content_type: "application/pdf",
    };
  });

// ============================================================
// Agreement detail + companies + lookup by KP1
// ============================================================

export const getAgreement = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data }) => {
    const { data: row, error } = await supabaseAdmin
      .from("agreements")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Aftale ikke fundet");
    let ansvarlig_navn: string | null = null;
    if (row.ansvarlig_id) {
      const { data: p } = await supabaseAdmin
        .from("profiles")
        .select("full_name")
        .eq("id", row.ansvarlig_id)
        .maybeSingle();
      ansvarlig_navn = p?.full_name ?? null;
    }
    const idx = await hentVismaIndeks();
    const antal = aftaleAntal(row, idx);
    return { ...row, name: aftaleVismaNavn(row, idx), kode_tekst: kodeTekst(row), ansvarlig_navn, company_count: antal.konti, active_count: antal.aktive };
  });

// Konti på aftalen i Visma: via KP1-koden, KP2-koden – eller begge, når aftalen har begge (så skal begge passe).
// Afløste konti er ikke med. Aktive kunder først.
export const listAgreementCompanies = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data }) => {
    const { data: agr, error: aErr } = await supabaseAdmin
      .from("agreements")
      .select("kp1_code, kp2_code")
      .eq("id", data.id)
      .maybeSingle();
    if (aErr) throw new Error(aErr.message);
    const k1 = kode(agr?.kp1_code);
    const k2 = kode(agr?.kp2_code);
    if (!k1 && !k2) return [];
    const { hentAlle } = await import("@/lib/hent-alle");
    const rows = await hentAlle<any>((fra, til) => {
      let q = supabaseAdmin
        .from("companies")
        .select("id, name, city, zip, assigned_to, customer_type, customer_segment_1, customer_segment_2, last_purchase_date")
        .is("afloest_af_company_id", null);
      if (k1) q = q.or(kodeFilter("customer_segment_1", k1));
      if (k2) q = q.or(kodeFilter("customer_segment_2", k2));
      return q.order("name", { ascending: true }).order("id", { ascending: true }).range(fra, til);
    });

    const sellerIds = Array.from(
      new Set(rows.map((r: any) => r.assigned_to).filter(Boolean)),
    );
    const sellerMap: Record<string, string> = {};
    if (sellerIds.length) {
      const { data: profs } = await supabaseAdmin
        .from("profiles")
        .select("id, full_name")
        .in("id", sellerIds);
      (profs ?? []).forEach((p: any) => {
        sellerMap[p.id] = p.full_name;
      });
    }
    const aktiv = (r: any) => (r.customer_type === "aktiv_kunde" ? 0 : 1);
    return rows
      .map((r: any) => ({
        ...r,
        seller_name: r.assigned_to ? sellerMap[r.assigned_to] ?? null : null,
      }))
      .sort((a: any, b: any) => aktiv(a) - aktiv(b) || String(a.name).localeCompare(String(b.name), "da"));
  });

// ============================================================
// Hovedaftale-undertrykkelse: har kundens afgørende aftale hakket
// "Kontakt ikke kunden ved maskinudløb" (maskiner_folger_hovedaftale),
// holdes kundens maskiner altid ude af udløbslister og -advarsler.
// Reglen (KP2 før KP1) ligger i src/lib/master-agreement.ts.
// ============================================================
export const getMasterAgreementSuppression = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ companyIds: z.array(z.string().uuid()).max(5000) }).parse(input),
  )
  .handler(async ({ data }) => {
    const result: SuppressionMap = {};
    if (!data.companyIds.length) return result;

    // Også aftaler uden hak: en KP2-aftale uden hak slår en KP1-aftale med hak.
    const { data: agreements, error: aErr } = await supabaseAdmin
      .from("agreements")
      .select("id, name, kp1_code, kp2_code, valid_to, maskiner_folger_hovedaftale");
    if (aErr) throw new Error(aErr.message);
    const aftaler = (agreements ?? []) as AftaleRegel[];
    if (!aftaler.some((a) => a.maskiner_folger_hovedaftale)) return result;

    const CHUNK = 200;
    for (let i = 0; i < data.companyIds.length; i += CHUNK) {
      const slice = data.companyIds.slice(i, i + CHUNK);
      const { data: companies, error: cErr } = await supabaseAdmin
        .from("companies")
        .select("id, customer_segment_1, customer_segment_2")
        .in("id", slice);
      if (cErr) throw new Error(cErr.message);
      for (const c of (companies ?? []) as any[]) {
        const sup = undertrykkelseForKunde(
          aftaler,
          c.customer_segment_1,
          c.customer_segment_2,
        );
        if (sup) result[c.id] = sup;
      }
    }
    // Aftalens navn vises, som det hedder i Visma.
    if (Object.keys(result).length) {
      const idx = await hentVismaIndeks();
      const navn = new Map(aftaler.map((a) => [a.id, aftaleVismaNavn(a, idx)]));
      for (const sup of Object.values(result)) sup.agreementName = navn.get(sup.agreementId) ?? sup.agreementName;
    }
    return result;
  });

// Én linje pr. hovedaftale til forsidens udløbskort: aftaler med hakket sat
// og en slutdato, der er overskredet eller ligger inden for 180 dage.
// Ses af den ansvarlige og af admin; uden ansvarlig kun af admin.
// seSomUserId bruges kun, når en admin "ser som" en sælger.
export const getMasterAgreementLines = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ seSomUserId: z.string().uuid().nullable().optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: adminRow, error: rErr } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (rErr) throw new Error(rErr.message);
    const callerErAdmin = !!adminRow;
    const seSom =
      callerErAdmin && data.seSomUserId && data.seSomUserId !== context.userId
        ? data.seSomUserId
        : null;
    const viewerId = seSom ?? context.userId;
    const viewerErAdmin = callerErAdmin && !seSom;

    const { data: rows, error } = await supabaseAdmin
      .from("agreements")
      .select("id, name, kp1_code, kp2_code, valid_to, maskiner_folger_hovedaftale, ansvarlig_id")
      .eq("maskiner_folger_hovedaftale", true)
      .not("valid_to", "is", null)
      .order("valid_to", { ascending: true });
    if (error) throw new Error(error.message);

    const today = new Date().toISOString().slice(0, 10);
    const synlige = ((rows ?? []) as any[]).filter(
      (a) =>
        aftaleLinjeVises(a, today) &&
        aftaleLinjeSynlig(a.ansvarlig_id, viewerId, viewerErAdmin),
    );
    if (!synlige.length) return [];

    const { data: antal, error: nErr } = await (supabaseAdmin as any).rpc(
      "aftale_lejemaskiner",
      { _ids: synlige.map((a) => a.id) },
    );
    if (nErr) throw new Error(nErr.message);
    const antalPrAftale = new Map<string, number>(
      ((antal ?? []) as any[]).map((r) => [r.agreement_id, Number(r.antal)]),
    );
    const idx = await hentVismaIndeks();

    return synlige.map((a) => ({
      agreementId: a.id as string,
      agreementName: aftaleVismaNavn(a, idx),
      validTo: a.valid_to as string,
      overskredet: (a.valid_to as string) < today,
      lejemaskiner: antalPrAftale.get(a.id) ?? 0,
    }));
  });

export const getAgreementByKp1 = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({ kp1: z.string().trim().min(1).max(50) }).parse(input),
  )
  .handler(async ({ data }) => {
    const { data: row, error } = await supabaseAdmin
      .from("agreements")
      .select("id, name, is_public_sector")
      .eq("kp1_code", data.kp1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return row;
  });

// ============================================================
// Import af aftale-emner: CVR-liste → opretter/matcher virksomheder,
// opretter kontaktliste og tildeler alle til listen
// ============================================================

function normCvr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const digits = String(v).replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(0, 8) : null;
}

export const previewAgreementProspects = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({
      cvrs: z.array(z.string()).min(1).max(20000),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);
    const normalized = Array.from(
      new Set(data.cvrs.map((c) => normCvr(c)).filter((v): v is string => !!v)),
    );
    if (!normalized.length) return { existing: [], missing: [], total: 0 };
    const existing = new Set<string>();
    for (let i = 0; i < normalized.length; i += 500) {
      const slice = normalized.slice(i, i + 500);
      const { data: rows, error } = await supabaseAdmin
        .from("companies")
        .select("cvr")
        .in("cvr", slice);
      if (error) throw new Error(error.message);
      (rows ?? []).forEach((r: any) => r.cvr && existing.add(r.cvr));
    }
    const missing = normalized.filter((c) => !existing.has(c));
    return {
      existing: Array.from(existing),
      missing,
      total: normalized.length,
    };
  });

export const importAgreementProspects = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({
      agreement_id: z.string().uuid(),
      list_name: z.string().trim().min(1).max(255),
      rows: z.array(z.object({
        cvr: z.string(),
        name: z.string().trim().max(255).optional(),
      })).min(1).max(20000),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);

    const { data: agr, error: aErr } = await supabaseAdmin
      .from("agreements")
      .select("kp1_code, is_public_sector")
      .eq("id", data.agreement_id)
      .maybeSingle();
    if (aErr) throw new Error(aErr.message);

    const seen = new Set<string>();
    const incoming: { cvr: string; name: string | null }[] = [];
    for (const r of data.rows) {
      const cvr = normCvr(r.cvr);
      if (!cvr || seen.has(cvr)) continue;
      seen.add(cvr);
      incoming.push({ cvr, name: r.name?.trim() || null });
    }
    if (!incoming.length) {
      throw new Error("Ingen gyldige CVR-numre i filen");
    }

    const allCvrs = incoming.map((r) => r.cvr);
    // Multi-match: én CVR kan tilhøre flere companies (multi-CVR/koncern).
    // Vi binder aftale-emnet til ALLE matchende companies i stedet for
    // arbitrært at vælge én via en Map<cvr,id> som overskriver dubletter.
    const existingMap = new Map<string, string[]>();
    for (let i = 0; i < allCvrs.length; i += 500) {
      const slice = allCvrs.slice(i, i + 500);
      const { data: rows, error } = await supabaseAdmin
        .from("companies")
        .select("id, cvr")
        .in("cvr", slice);
      if (error) throw new Error(error.message);
      (rows ?? []).forEach((r: any) => {
        const list = existingMap.get(r.cvr) ?? [];
        list.push(r.id);
        existingMap.set(r.cvr, list);
      });
    }

    const toInsert = incoming
      .filter((r) => !existingMap.has(r.cvr))
      .map((r) => ({
        cvr: r.cvr,
        name: r.name || `CVR ${r.cvr}`,
        customer_segment_1: agr?.kp1_code ?? null,
        is_public: agr?.is_public_sector ?? false,
        sources: ["aftale-import"],
        source: "aftale-import",
        source_created_by: context.userId,
      }));

    let createdCount = 0;
    if (toInsert.length) {
      for (let i = 0; i < toInsert.length; i += 500) {
        const slice = toInsert.slice(i, i + 500);
        const { data: inserted, error } = await supabaseAdmin
          .from("companies")
          .insert(slice as any)
          .select("id, cvr");
        if (error) throw new Error(error.message);
        (inserted ?? []).forEach((r: any) => {
          const list = existingMap.get(r.cvr) ?? [];
          list.push(r.id);
          existingMap.set(r.cvr, list);
          createdCount++;
        });
      }
    }


    const { data: list, error: listErr } = await supabaseAdmin
      .from("contact_lists")
      .insert({
        name: data.list_name,
        description: "Auto-oprettet fra aftale-emne import",
        purpose: "aftale-emner",
        created_by: context.userId,
        is_active: true,
      })
      .select("id")
      .single();
    if (listErr) throw new Error(listErr.message);

    // Flad ud: én aftale-emne-binding per (cvr × matchende company).
    // Dedupé på company_id i fald samme firma optræder via flere CVR-rækker.
    const companyIdsForAssignment = new Set<string>();
    for (const r of incoming) {
      const ids = existingMap.get(r.cvr) ?? [];
      for (const id of ids) companyIdsForAssignment.add(id);
    }
    const assignments = Array.from(companyIdsForAssignment).map((company_id) => ({
      contact_list_id: list.id,
      company_id,
      status: "ny" as const,
      priority: "middel" as const,
    }));


    // Én aktiv liste pr. virksomhed: konflikter springes over, resten tilføjes.
    const { tilfoejTilListe, konfliktTekst } = await import("@/lib/liste-konflikter");
    const tilfoejResultat = await tilfoejTilListe(supabaseAdmin, list.id as string, assignments);
    const assigned = tilfoejResultat.tilfoejet;

    return {
      list_id: list.id as string,
      total: incoming.length,
      created: createdCount,
      matched: incoming.length - createdCount,
      assigned,
      sprunget_tekst: konfliktTekst(tilfoejResultat.sprunget),
      company_ids: Array.from(companyIdsForAssignment),
    };
  });

// Klient-side helper med samme regler som public.derive_agreement_type i SQL
export function deriveAgreementTypeFromName(name: string | null | undefined): AgreementType {
  const n = (name ?? "").trim();
  if (!n) return "ukendt";
  if (/\b(SKI|T-SKI)\b|rammeaftale|f[æa]llesindk[øo]b|samk[øo]b|kommuneindk[øo]b/i.test(n)) return "ski";
  if (/kommune|region(shospital)?|\bSKAT\b|politi|\bADST\b|ministeri|styrelse|universitet|gymnasium|folkeskole|hospital|sygehus|forsvar|departement/i.test(n)) return "offentlig";
  return "erhverv";
}

export const setAgreementType = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z.object({
      id: z.string().uuid(),
      aftale_type: z.enum(AGREEMENT_TYPES),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.userId);
    const { error } = await supabaseAdmin
      .from("agreements")
      .update({
        aftale_type: data.aftale_type,
        aftale_type_manuel: true,
      } as any)
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
