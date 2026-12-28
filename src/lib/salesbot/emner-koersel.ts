import { FORSLAG_PR_DISTRIKT, danskDato, ugeStart, vaelgEmner, type Afvisning, type Brancheregel, type Forslag, type Kandidat } from "./emner";

/**
 * Kørslen af agent 1A. Når databasen kun gennem EmneDb, så den kan testes med mocks.
 * - "plan" (mandag morgen) kører kun, når hovedafbryderen OG agent 1A er tændt.
 * - "manuel" ("Foreslå emner nu") kører også, når 1A er slukket.
 * - "afvisning" fylder op med det næste i rækken, uden at røre de forslag, der står der.
 */

export type Grundlag = { vurderet: number; frafald: Record<string, number>; kandidater: Kandidat[]; afvisninger: Afvisning[] };
export type UgeRaekke = { p_nummer: string; cvr: string; distrikt_id: string; status: "foreslaaet" | "godkendt" | "afvist" };
export type GemArgs = {
  uge: string;
  raekker: Forslag[];
  erstat: boolean;
  maks: number;
  koersel: { kilde: "plan" | "manuel"; vurderet: number; frafald: Record<string, number>; regler: { id: string; antal: number }[] } | null;
};

export interface EmneDb {
  afbrydere(): Promise<{ hoved: boolean; agent: boolean }>;
  grundlag(): Promise<Grundlag>;
  regler(): Promise<Brancheregel[]>;
  ugensRaekker(uge: string): Promise<UgeRaekke[]>;
  gem(args: GemArgs): Promise<number>;
}

export type Kilde = "plan" | "manuel" | "afvisning";
export type KoerselResultat = { koert: boolean; grund: string | null; uge: string; antal: number };

export async function koerUgensEmner(db: EmneDb, opts: { kilde: Kilde; nu: Date }): Promise<KoerselResultat> {
  const uge = ugeStart(opts.nu);
  if (opts.kilde === "plan") {
    const a = await db.afbrydere();
    if (!a.hoved) return { koert: false, grund: "SalesBot er slukket", uge, antal: 0 };
    if (!a.agent) return { koert: false, grund: "Agent 1A er slukket", uge, antal: 0 };
  }
  const erstat = opts.kilde !== "afvisning";
  const [grundlag, regler, raekker] = await Promise.all([db.grundlag(), db.regler(), db.ugensRaekker(uge)]);

  // Det, der bliver stående: godkendte altid; åbne forslag kun, når der blot fyldes op.
  const staar = raekker.filter((r) => r.status === "godkendt" || (!erstat && r.status === "foreslaaet"));
  const optaget: Record<string, number> = {};
  for (const r of staar) optaget[r.distrikt_id] = (optaget[r.distrikt_id] ?? 0) + 1;

  const valg = vaelgEmner(grundlag.kandidater, regler, grundlag.afvisninger, {
    idag: danskDato(opts.nu),
    prDistrikt: FORSLAG_PR_DISTRIKT,
    optaget,
    brugteCvr: staar.map((r) => `${r.cvr}|${r.distrikt_id}`),
    udelukP: staar.map((r) => r.p_nummer),
  });

  const frafald = { ...grundlag.frafald };
  for (const [a, n] of Object.entries(valg.frafald)) frafald[a] = (frafald[a] ?? 0) + n;
  const antal = await db.gem({
    uge,
    raekker: valg.forslag,
    erstat,
    maks: FORSLAG_PR_DISTRIKT,
    koersel: opts.kilde === "afvisning" ? null : { kilde: opts.kilde, vurderet: grundlag.vurderet, frafald, regler: valg.regler },
  });
  return { koert: true, grund: null, uge, antal };
}

/** Kun administrator. Bureauet (telemarketing) og sælgere afvises – bruges af alle serverfunktioner for Ugens emner. */
export async function kraevEmneAdgang(db: { erAdmin(): Promise<boolean>; erTelemarketing(): Promise<boolean> }): Promise<void> {
  if (await db.erTelemarketing()) throw new Error("Ingen adgang");
  if (!(await db.erAdmin())) throw new Error("Ingen adgang");
}

/** EmneDb oven på en Supabase-klient: brugerens egen (admin, RLS) eller serverens (den planlagte kørsel). */
export function emneDb(sb: any): EmneDb {
  const tjek = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  return {
    async afbrydere() {
      const [ind, agent] = await Promise.all([
        sb.from("salesbot_indstillinger").select("aktiv").maybeSingle(),
        sb.from("salesbot_agenter").select("aktiv").eq("kode", "1A").maybeSingle(),
      ]);
      return { hoved: !!tjek<any>(ind)?.aktiv, agent: !!tjek<any>(agent)?.aktiv };
    },
    async grundlag() {
      const g = tjek<any>(await sb.rpc("ugens_emner_grundlag")) ?? {};
      return { vurderet: Number(g.vurderet ?? 0), frafald: g.frafald ?? {}, kandidater: g.kandidater ?? [], afvisninger: g.afvisninger ?? [] };
    },
    async regler() {
      return (tjek<any[]>(await sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, aktiv")) ?? []) as Brancheregel[];
    },
    async ugensRaekker(uge) {
      return (tjek<any[]>(await sb.from("salesbot_emneforslag").select("p_nummer, cvr, distrikt_id, status").eq("uge", uge).limit(1000)) ?? []) as UgeRaekke[];
    },
    async gem(a) {
      return Number(tjek<any>(await sb.rpc("ugens_emner_gem", { _uge: a.uge, _raekker: a.raekker, _erstat: a.erstat, _maks: a.maks, _koersel: a.koersel })) ?? 0);
    },
  };
}
