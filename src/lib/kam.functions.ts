import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { aftaleAntal, aftaleVismaNavn, type Niveau } from "@/lib/aftale-visma";
import { findKam, gruppeKam, gruppensAftale, kamGemMaal, unikkeKandidater, virksomhedKam, virksomhedNoegle, type AftaleKam, type KamKilde, type KamRaekke } from "@/lib/kam";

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
      hentAlle<KamRaekke>((fra, til) => sb.from("kam_tildeling").select("niveau, noegle, kam_user_id").order("niveau").order("noegle").range(fra, til)),
      hentAftaler(sb),
    ]);
    const medKam = aftaler.filter((a) => a.ansvarlig_id);
    return { rows, aftaler: medKam, navne: await navne(sb, [...rows.map((r) => r.kam_user_id), ...medKam.map((a) => a.ansvarlig_id)]) };
  });

/** Hvem der kan vælges som KAM (kun administrator). Samme navn vises én gang; se unikkeKandidater. */
export const listKamKandidater = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const { data: roller, error: rFejl } = await sb.from("user_roles").select("user_id").in("role", ["admin", "saelger", "salgssupport"]);
    fejl(rFejl);
    const ids = [...new Set(((roller ?? []) as any[]).map((r) => r.user_id as string))];
    if (!ids.length) return { liste: [], alias: {} as Record<string, string> };
    const { data, error } = await sb.from("profiles").select("id, full_name").eq("is_active", true).in("id", ids);
    fejl(error);
    const profiler = ((data ?? []) as any[]).map((p) => ({ id: p.id as string, full_name: (p.full_name ?? "Uden navn") as string, sidste_login: null as string | null }));
    // Kun når to profiler har samme navn, slås seneste login op, så den brugte profil vælges.
    const antal = new Map<string, number>();
    for (const p of profiler) antal.set(p.full_name.trim().toLowerCase(), (antal.get(p.full_name.trim().toLowerCase()) ?? 0) + 1);
    const dubletter = profiler.filter((p) => (antal.get(p.full_name.trim().toLowerCase()) ?? 0) > 1);
    if (dubletter.length) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await Promise.all(
        dubletter.map(async (p) => {
          const { data: u } = await supabaseAdmin.auth.admin.getUserById(p.id);
          p.sidste_login = u?.user?.last_sign_in_at ?? null;
        }),
      );
    }
    return unikkeKandidater(profiler);
  });

const maalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("aftale"), id: z.string().uuid() }),
  z.object({ type: z.literal("gruppe"), niveau: z.enum(["kp1", "kp2"]), kode: z.string().trim().regex(/^\d{1,6}$/) }),
  z.object({ type: z.literal("virksomhed"), company_id: z.string().uuid() }),
]);

/**
 * Vælger eller fjerner en KAM. På en prisgruppe uden aftalerække gemmes valget særskilt (kam_tildeling) – der oprettes
 * aldrig en række i agreements, for den ville kunne slå en KP1-aftales "Kontakt ikke kunden ved maskinudløb".
 */
export const saetKam = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ maal: maalSchema, kam_user_id: z.string().uuid().nullable() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const kam = data.kam_user_id;
    if (kam) {
      const [{ data: p, error: pFejl }, { data: r, error: rFejl }] = await Promise.all([
        sb.from("profiles").select("id").eq("id", kam).eq("is_active", true).maybeSingle(),
        sb.from("user_roles").select("user_id").eq("user_id", kam).in("role", ["admin", "saelger", "salgssupport"]).limit(1),
      ]);
      fejl(pFejl);
      fejl(rFejl);
      if (!p || !r?.length) throw new Error("Personen kan ikke vælges som KAM");
    }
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
      const { data: c, error } = await sb.from("companies").select("id, cvr").eq("id", m.company_id).maybeSingle();
      fejl(error);
      if (!c) throw new Error("Virksomheden blev ikke fundet");
      const n = virksomhedNoegle(c);
      await paaNoegle(n.niveau, n.noegle);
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
    const { data: c, error } = await sb.from("companies").select("id, cvr, customer_segment_1, customer_segment_2").eq("id", data.company_id).maybeSingle();
    fejl(error);
    if (!c) return { kam: null, egen_id: null };
    const [rows, aftaler] = await Promise.all([sb.from("kam_tildeling").select("niveau, noegle, kam_user_id").limit(1000), hentAftaler(sb)]);
    fejl(rows.error);
    const raekker = (rows.data ?? []) as KamRaekke[];
    const konto = { id: c.id as string, cvr: c.cvr as string | null, segment1: c.customer_segment_1 as string | null, segment2: c.customer_segment_2 as string | null };
    const fundet = findKam(konto, aftaler, raekker);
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
