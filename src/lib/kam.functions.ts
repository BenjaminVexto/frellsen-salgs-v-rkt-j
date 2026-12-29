import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { aftaleAntal, aftaleVismaNavn, type Niveau } from "@/lib/aftale-visma";
import { erOffentligSegment, erUdbudskunde, findKam, gruppeKam, gruppensAftale, kamGemMaal, kamKundeLinjer, virksomhedKam, virksomhedNoegle, type AftaleKam, type KamKilde, type KamKundeLinje, type KamKundeRaa, type KamRaekke } from "@/lib/kam";

/**
 * KAM på aftaler og virksomheder – serverfunktioner. Læsning sker med brugerens egen adgang (RLS: alle interne
 * brugere må se, bureauet intet). Kun administrator kan ændre, og databasen afviser alle andre endnu en gang.
 * Intet her rører tildelt sælger, udløbslister eller provision.
 */

const fejl = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};

async function kraevAdmin(sb: any, userId: string) {
  const { data, error } = await sb.rpc("is_admin", { _user_id: userId });
  if (error) throw new Error("Adgangstjek fejlede");
  if (data !== true) throw new Error("Kun administratorer kan vælge KAM");
}

async function navne(sb: any, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const unikke = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unikke.length) return {};
  const { data, error } = await sb.from("profiles").select("id, full_name").in("id", unikke);
  fejl(error);
  return Object.fromEntries(((data ?? []) as any[]).map((p) => [p.id, p.full_name ?? "Uden navn"]));
}

const hentAftaler = async (sb: any): Promise<AftaleKam[]> => {
  const { data, error } = await sb.from("agreements").select("id, kp1_code, kp2_code, ansvarlig_id");
  fejl(error);
  return (data ?? []) as AftaleKam[];
};

/** KAM pr. prisgruppe uden aftalerække, og navnene på alle, der er KAM. Bruges af aftalelisten. */
export const hentKamOversigt = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    const [rows, aftaler] = await Promise.all([
      sb.from("kam_tildeling").select("niveau, noegle, kam_user_id").in("niveau", ["kp1", "kp2"]).limit(1000),
      hentAftaler(sb),
    ]);
    fejl(rows.error);
    const grupper = (rows.data ?? []) as KamRaekke[];
    return { grupper, navne: await navne(sb, [...grupper.map((r) => r.kam_user_id), ...aftaler.map((a) => a.ansvarlig_id)]) };
  });

/**
 * Alt, virksomhedslisten skal bruge for at vise KAM-mærket på hver række – hentet i ét kald og regnet ud i browseren
 * med samme regel som kortet (kamOpslag). Læses med brugerens egen adgang; bureauet får intet.
 */
export const hentKamListe = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    const { hentAlle } = await import("@/lib/hent-alle");
    const [rows, aftaler] = await Promise.all([
      hentAlle<KamRaekke>((fra, til) => sb.from("kam_tildeling").select("niveau, noegle, kam_user_id, ingen_kam").order("niveau").order("noegle").range(fra, til)),
      hentAftaler(sb),
    ]);
    const medKam = aftaler.filter((a) => a.ansvarlig_id);
    return { rows, aftaler: medKam, navne: await navne(sb, [...rows.map((r) => r.kam_user_id), ...medKam.map((a) => a.ansvarlig_id)]) };
  });

/** De to, der kan være KAM (kam_omraade): øst og vest. Læses med brugerens egen adgang. */
async function kamPersoner(sb: any): Promise<{ id: string; full_name: string; side: string }[]> {
  const { data, error } = await sb.from("kam_omraade").select("side, kam_user_id").order("side");
  fejl(error);
  const r = (data ?? []) as { side: string; kam_user_id: string }[];
  const n = await navne(sb, r.map((x) => x.kam_user_id));
  return r.map((x) => ({ id: x.kam_user_id, full_name: n[x.kam_user_id] ?? "Uden navn", side: x.side }));
}

async function kraevKamPerson(sb: any, id: string) {
  if (!(await kamPersoner(sb)).some((p) => p.id === id)) throw new Error("Personen kan ikke vælges som KAM");
}

/**
 * Gemmer valget på virksomheden (hele CVR-nummeret, ellers kontoen) som "sat af os". Uden KAM gemmes som en lås
 * (ingen_kam), ellers ville natkørslen sætte en KAM på igen. Offentlige kunder kan ikke få KAM.
 */
async function gemPaaVirksomhed(sb: any, userId: string, c: { id: string; cvr: string | null; customer_segment_3?: string | null }, kam: string | null) {
  const n = virksomhedNoegle(c);
  if (kam) {
    const { data: off, error } = await sb.rpc("kam_kunde_offentlig", { _company_id: c.id });
    fejl(error);
    if (off === true || erOffentligSegment(c.customer_segment_3)) throw new Error("Offentlige kunder kan ikke få KAM");
  }
  const { data: r, error } = await sb.from("kam_tildeling")
    .upsert({ niveau: n.niveau, noegle: n.noegle, kam_user_id: kam, ingen_kam: !kam, opdateret_af: userId, opdateret_at: new Date().toISOString() }, { onConflict: "niveau,noegle" })
    .select("niveau");
  fejl(error);
  if (!r?.length) throw new Error("KAM blev ikke gemt");
  return n;
}

/** Hvem der kan vælges som KAM (kun administrator): kun de to i kam_omraade. */
export const listKamKandidater = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const liste = (await kamPersoner(sb)).map((p) => ({ id: p.id, full_name: p.full_name })).sort((a, b) => a.full_name.localeCompare(b.full_name, "da"));
    return { liste, alias: {} as Record<string, string> };
  });

const maalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("aftale"), id: z.string().uuid() }),
  z.object({ type: z.literal("gruppe"), niveau: z.enum(["kp1", "kp2"]), kode: z.string().trim().regex(/^\d{1,6}$/) }),
  z.object({ type: z.literal("virksomhed"), company_id: z.string().uuid() }),
]);

/**
 * Vælger eller fjerner en KAM. På en prisgruppe uden aftalerække gemmes valget særskilt (kam_tildeling) – der oprettes
 * aldrig en række i agreements, for den ville kunne slå en KP1-aftales "Kontakt ikke kunden ved maskinudløb".
 * Kun de to i kam_omraade kan vælges. På virksomheden gemmes "ingen KAM" som en lås, og offentlige kunder afvises.
 */
export const saetKam = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ maal: maalSchema, kam_user_id: z.string().uuid().nullable() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const kam = data.kam_user_id;
    if (kam) await kraevKamPerson(sb, kam);
    const paaAftale = async (id: string) => {
      const { data: r, error } = await sb.from("agreements").update({ ansvarlig_id: kam }).eq("id", id).select("id");
      fejl(error);
      if (!r?.length) throw new Error("Aftalen blev ikke fundet");
    };
    const paaNoegle = async (niveau: string, noegle: string) => {
      const q = kam
        ? sb.from("kam_tildeling").upsert({ niveau, noegle, kam_user_id: kam, opdateret_af: context.userId, opdateret_at: new Date().toISOString() }, { onConflict: "niveau,noegle" }).select("niveau")
        : sb.from("kam_tildeling").delete().eq("niveau", niveau).eq("noegle", noegle).select("niveau");
      const { data: r, error } = await q;
      fejl(error);
      if (kam && !r?.length) throw new Error("KAM blev ikke gemt");
    };
    const m = data.maal;
    if (m.type === "aftale") {
      await paaAftale(m.id);
    } else if (m.type === "gruppe") {
      const maal = kamGemMaal(m.niveau, m.kode, await hentAftaler(sb));
      if (maal.tabel === "agreements") {
        await paaAftale(maal.id);
        // Aftalerækken er nu det ene sted, KAM står: ryd en evt. ældre særskilt gemt KAM for samme gruppe.
        const { error } = await sb.from("kam_tildeling").delete().eq("niveau", m.niveau).eq("noegle", m.kode);
        fejl(error);
      } else {
        await paaNoegle(maal.niveau, maal.noegle);
      }
    } else {
      const { data: c, error } = await sb.from("companies").select("id, cvr, customer_segment_3").eq("id", m.company_id).maybeSingle();
      fejl(error);
      if (!c) throw new Error("Virksomheden blev ikke fundet");
      // Fjernes KAM på kundekortet, låses kunden som uden KAM – ellers ville natkørslen sætte en på igen.
      await gemPaaVirksomhed(sb, context.userId, c, kam);
    }
    return { ok: true };
  });

export type VirksomhedKam = {
  /** Den KAM, der gælder for kontoen, efter prioriteten virksomhed → KP2 → KP1. */
  kam: { id: string; navn: string; kilde: KamKilde } | null;
  /** KAM sat direkte på virksomheden (CVR eller konto) – det, administratoren kan ændre på kortet. */
  egen_id: string | null;
};

export const getVirksomhedKam = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ company_id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }): Promise<VirksomhedKam> => {
    const sb = context.supabase as any;
    const { data: c, error } = await sb.from("companies").select("id, cvr, customer_segment_1, customer_segment_2, customer_segment_3").eq("id", data.company_id).maybeSingle();
    fejl(error);
    if (!c) return { kam: null, egen_id: null };
    const [rows, aftaler] = await Promise.all([sb.from("kam_tildeling").select("niveau, noegle, kam_user_id, ingen_kam").limit(1000), hentAftaler(sb)]);
    fejl(rows.error);
    const raekker = (rows.data ?? []) as KamRaekke[];
    const konto = { id: c.id as string, cvr: c.cvr as string | null, segment1: c.customer_segment_1 as string | null, segment2: c.customer_segment_2 as string | null };
    // Offentlige kunder får aldrig KAM; på udbudskunder (40) vises personen fortsat som "Udbud: navn".
    const s3 = c.customer_segment_3 as string | null;
    const fundet = erOffentligSegment(s3) && !erUdbudskunde(s3) ? null : findKam(konto, aftaler, raekker);
    const egen = virksomhedKam(konto, raekker);
    const n = await navne(sb, [fundet?.userId]);
    return { kam: fundet ? { id: fundet.userId, navn: n[fundet.userId] ?? "Uden navn", kilde: fundet.kilde } : null, egen_id: egen };
  });

/** En prisgruppe fra Visma uden (eller med) aftalerække: navn, antal konti og KAM. */
export const getPrisgruppe = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ niveau: z.enum(["kp1", "kp2"]), kode: z.string().trim().regex(/^\d{1,6}$/) }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    const { hentVismaIndeks } = await import("@/lib/aftale-visma.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [idx, aftaler, rows, hak] = await Promise.all([
      hentVismaIndeks(),
      hentAftaler(sb),
      sb.from("kam_tildeling").select("niveau, noegle, kam_user_id").eq("niveau", data.niveau).eq("noegle", data.kode),
      supabaseAdmin.from("agreements").select("kp1_code, kp2_code, maskiner_folger_hovedaftale"),
    ]);
    fejl(rows.error);
    fejl(hak.error);
    const niveau = data.niveau as Niveau;
    const koder = { kp1_code: niveau === "kp1" ? data.kode : null, kp2_code: niveau === "kp2" ? data.kode : null };
    const kamId = gruppeKam(niveau, data.kode, aftaler, (rows.data ?? []) as KamRaekke[]);
    // En ny KP2-række slår KP1-aftalen. Står alle gruppens kunder i dag under en KP1-aftale med hakket
    // "Kontakt ikke kunden ved maskinudløb", foreslås hakket derfor sat, så udløbslisterne ikke ændres ved et uheld.
    let arvetHak = false;
    if (niveau === "kp2") {
      const kp1 = Object.keys(idx.par).filter((k) => k.endsWith(`|${data.kode}`)).map((k) => k.split("|")[0]);
      const medHak = new Set(((hak.data ?? []) as any[]).filter((a) => a.maskiner_folger_hovedaftale && a.kp1_code && !a.kp2_code).map((a) => String(a.kp1_code).trim()));
      arvetHak = kp1.length > 0 && kp1.every((k) => medHak.has(k));
    }
    const n = await navne(sb, [kamId]);
    return {
      navn: aftaleVismaNavn({ ...koder, name: null }, idx),
      har_navn: !!idx.navn[niveau][data.kode],
      ...aftaleAntal(koder, idx),
      kam_id: kamId,
      kam_navn: kamId ? (n[kamId] ?? null) : null,
      aftale_id: gruppensAftale(niveau, data.kode, aftaler)?.id ?? null,
      arvet_hak: arvetHak,
    };
  });

/* ---------- Siden KAM-kunder (Admin → Datakvalitet) ---------- */

/** Alle KAM-kunder: én linje pr. kunde, og de to, der kan være KAM. Kun administrator (databasen afviser andre). */
export const hentKamKunder = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }): Promise<{ linjer: KamKundeLinje[]; kam: { id: string; navn: string }[] }> => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const [liste, grupper, aftaler, personer] = await Promise.all([
      sb.rpc("kam_kunder_liste"),
      sb.from("kam_tildeling").select("niveau, noegle, kam_user_id").in("niveau", ["kp1", "kp2"]).limit(1000),
      hentAftaler(sb),
      kamPersoner(sb),
    ]);
    fejl(liste.error);
    fejl(grupper.error);
    const linjer = kamKundeLinjer((liste.data ?? []) as KamKundeRaa[], aftaler, (grupper.data ?? []) as KamRaekke[]);
    // Østs KAM først, så rækkefølgen øverst på siden er fast.
    const kam = [...personer].sort((a, b) => a.side.localeCompare(b.side)).map((p) => ({ id: p.id, navn: p.full_name }));
    const kendte = new Set(kam.map((k) => k.id));
    const andre = await navne(sb, linjer.map((l) => l.kam_id).filter((id) => id && !kendte.has(id)));
    return { linjer, kam: [...kam, ...Object.entries(andre).map(([id, navn]) => ({ id, navn }))] };
  });

const forrigeSchema = z.object({ kam_user_id: z.string().uuid().nullable(), ingen_kam: z.boolean(), sat_af_os: z.boolean() }).nullable();

/**
 * Ændrer KAM for én kunde fra siden KAM-kunder: vælg en af de to, lås som uden KAM, lad systemet bestemme
 * (sletter rækken og kører reglen for kunden med det samme) eller fortryd (sætter rækken tilbage, som den var).
 */
export const saetKamKunde = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z.object({
      company_id: z.string().uuid(),
      handling: z.enum(["kam", "ingen", "system", "gendan"]),
      kam_user_id: z.string().uuid().nullable().optional(),
      forrige: forrigeSchema.optional(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const { data: c, error } = await sb.from("companies").select("id, cvr, customer_segment_3").eq("id", data.company_id).maybeSingle();
    fejl(error);
    if (!c) throw new Error("Virksomheden blev ikke fundet");
    const n = virksomhedNoegle(c);
    if (data.handling === "kam") {
      if (!data.kam_user_id) throw new Error("Vælg en KAM");
      await kraevKamPerson(sb, data.kam_user_id);
      await gemPaaVirksomhed(sb, context.userId, c, data.kam_user_id);
    } else if (data.handling === "ingen") {
      await gemPaaVirksomhed(sb, context.userId, c, null);
    } else if (data.handling === "system") {
      const { error: e } = await sb.rpc("kam_lad_systemet", { _niveau: n.niveau, _noegle: n.noegle });
      fejl(e);
    } else {
      const f = data.forrige ?? null;
      if (!f) {
        const { error: e } = await sb.from("kam_tildeling").delete().eq("niveau", n.niveau).eq("noegle", n.noegle);
        fejl(e);
      } else {
        if (f.ingen_kam !== (f.kam_user_id === null)) throw new Error("Ugyldig fortrydelse");
        if (f.kam_user_id) await kraevKamPerson(sb, f.kam_user_id);
        const { error: e } = await sb.from("kam_tildeling").upsert(
          { niveau: n.niveau, noegle: n.noegle, kam_user_id: f.kam_user_id, ingen_kam: f.ingen_kam, opdateret_af: f.sat_af_os ? context.userId : null, opdateret_at: new Date().toISOString() },
          { onConflict: "niveau,noegle" },
        );
        fejl(e);
      }
    }
    return { ok: true };
  });

/** Søger blandt eksisterende kunder til "Tilføj kunde" (navn, CVR eller by). Kun administrator. */
export const soegKamKunde = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ q: z.string().trim().min(2).max(80) }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const q = data.q.replace(/[,()%*\\"]/g, " ").trim();
    if (q.length < 2) return [];
    const { data: r, error } = await sb.from("companies").select("id, name, cvr, city, customer_segment_3, is_public")
      .in("customer_type", ["aktiv_kunde", "sovende_kunde", "servicekunde"])
      .or(`name.ilike.%${q}%,cvr.ilike.%${q}%,city.ilike.%${q}%`).order("name").limit(20);
    fejl(error);
    return ((r ?? []) as any[]).map((c) => ({
      id: c.id as string, navn: c.name as string, cvr: (c.cvr ?? null) as string | null, by: (c.city ?? null) as string | null,
      offentlig: c.is_public === true || erOffentligSegment(c.customer_segment_3),
    }));
  });
