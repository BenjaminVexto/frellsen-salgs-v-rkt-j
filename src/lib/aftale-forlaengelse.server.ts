import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hentAlle } from "@/lib/hent-alle";
import type { AftaleRegel } from "@/lib/master-agreement";
import {
  FORLAENGELSE_DAGE,
  bygForlaengelse,
  maaSeMaskine,
  sorterKunder,
  type ForlaengelseResultat,
  type ForlaengelseStatus,
  type RaaMaskine,
} from "@/lib/aftale-forlaengelse";

/** Fælles serverkode for "Aftaler der skal forlænges" og "Ugens fem". */

export function isoDag(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function vindueSlut(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + FORLAENGELSE_DAGE);
  return isoDag(d);
}

export type Adgang = { erAdmin: boolean; erTeam: boolean; afdelinger: number[] | null };

/** Hvem brugeren er, og hvad vedkommende må se. Afgøres altid på serveren. */
export async function hentAdgang(userId: string): Promise<Adgang> {
  const [{ data: roller, error: rErr }, { data: afd, error: aErr }] = await Promise.all([
    supabaseAdmin.from("user_roles").select("role").eq("user_id", userId),
    supabaseAdmin.from("user_afdeling_access").select("afdeling_nr").eq("user_id", userId),
  ]);
  if (rErr) throw new Error(rErr.message);
  if (aErr) throw new Error(aErr.message);
  const r = new Set((roller ?? []).map((x) => x.role as string));
  const erAdmin = r.has("admin");
  return {
    erAdmin,
    erTeam: erAdmin || r.has("salgssupport"),
    // Admin har adgang til alle afdelinger (som my_afdelinger i databasen).
    afdelinger: erAdmin ? null : (afd ?? []).map((x) => x.afdeling_nr as number),
  };
}

/** Rå maskiner. Med medType flettes leje/serviceaftale på (kun nødvendigt til visning). */
export async function hentRaa(til: string, serienrs: string[] | null, medType = false): Promise<RaaMaskine[]> {
  // Pagineret: PostgREST giver højst 1.000 rækker pr. kald.
  const [raa, typer] = await Promise.all([
    hentAlle<RaaMaskine>((fra, tilRaekke) =>
      (supabaseAdmin as any)
        .rpc("forlaengelse_maskiner", { _til: til, _serienrs: serienrs })
        .order("serienr", { ascending: true })
        .range(fra, tilRaekke),
    ),
    medType
      ? hentAlle<{ serienr: string; udstyr_type: string | null }>((fra, tilRaekke) =>
          (supabaseAdmin as any).rpc("forlaengelse_udstyrstyper", { _til: til }).order("serienr", { ascending: true }).range(fra, tilRaekke),
        )
      : Promise.resolve([]),
  ]);
  if (!medType) return raa;
  const t = new Map(typer.map((x) => [x.serienr, x.udstyr_type]));
  return raa.map((r) => ({ ...r, udstyr_type: t.get(r.serienr) ?? null }));
}

export async function hentAftaleRegler(): Promise<AftaleRegel[]> {
  const { data, error } = await supabaseAdmin.from("agreements").select("id, name, kp1_code, kp2_code, valid_to, maskiner_folger_hovedaftale, maskinudloeb_afgjort");
  if (error) throw new Error(error.message);
  return (data ?? []) as AftaleRegel[];
}

/** Omsætning seneste 12 hele måneder – samme kilde og periode som kundekortet. */
export async function hentOmsaetning(companyIds: string[], saelgerId: string | null): Promise<Map<string, number>> {
  const oms = new Map<string, number>();
  const CHUNK = 400;
  for (let i = 0; i < companyIds.length; i += CHUNK) {
    const rows = await hentAlle<{ company_id: string; omsaetning: number | string }>((fra, tilRaekke) =>
      (supabaseAdmin as any)
        .rpc("forlaengelse_omsaetning", { _company_ids: companyIds.slice(i, i + CHUNK), _saelger: saelgerId })
        .order("company_id", { ascending: true })
        .range(fra, tilRaekke),
    );
    for (const r of rows) oms.set(r.company_id, Number(r.omsaetning) || 0);
  }
  return oms;
}

/**
 * Hele forlængelseslisten for én sælger (eller alle, når saelgerId er null), med omsætning og sorteret.
 * En sælger får kun omsætningen fra de afdelinger, sælgeren selv står på.
 */
export async function bygListe(v: { today: string; saelgerId: string | null; afdelingNr: number | null; tilladteAfdelinger: number[] | null }): Promise<ForlaengelseResultat> {
  const [raa, aftaler] = await Promise.all([hentRaa(vindueSlut(v.today), null, true), hentAftaleRegler()]);
  const res = bygForlaengelse(raa, { today: v.today, aftaler, saelgerId: v.saelgerId, afdelingNr: v.afdelingNr, tilladteAfdelinger: v.tilladteAfdelinger });
  const oms = await hentOmsaetning(res.kunder.map((k) => k.companyId), v.saelgerId);
  for (const k of res.kunder) k.omsaetning = oms.get(k.companyId) ?? 0;
  return { ...res, kunder: sorterKunder(res.kunder) };
}

/**
 * Sætter (eller fjerner, når status er null) status på maskiner, efter at adgangen er tjekket pr. maskine.
 * Statussen gemmes sammen med maskinens bindingsdato, så den kun gælder dette udløb.
 */
export async function saetStatusPaaMaskiner(v: { userId: string; adgang: Adgang; serienrs: string[]; status: ForlaengelseStatus | null }): Promise<number> {
  const serienrs = Array.from(new Set(v.serienrs));
  if (!serienrs.length) return 0;
  const raa = await hentRaa(vindueSlut(isoDag(new Date())), serienrs);
  const fundne = new Map(raa.map((r) => [r.serienr, r]));
  const adgangsValg = { saelgerId: v.adgang.erTeam ? null : v.userId, afdelingNr: null, tilladteAfdelinger: v.adgang.afdelinger };
  for (const s of serienrs) {
    const r = fundne.get(s);
    if (!r || !maaSeMaskine(r, adgangsValg)) throw new Error("Du har ikke adgang til at ændre status på denne maskine.");
  }
  if (v.status == null) {
    const { error } = await supabaseAdmin.from("machine_agreement_status").delete().in("serienr", serienrs);
    if (error) throw new Error(error.message);
    return serienrs.length;
  }
  const rows = raa.map((r) => ({
    serienr: r.serienr,
    location_id: r.location_id,
    company_id: r.company_id,
    afdeling_nr: r.afdeling_nr ?? 11,
    status: v.status as string,
    binding_ophor: String(r.binding_ophor).slice(0, 10),
    updated_by: v.userId,
  }));
  const { error } = await supabaseAdmin.from("machine_agreement_status").upsert(rows, { onConflict: "serienr" });
  if (error) throw new Error(error.message);
  return rows.length;
}
