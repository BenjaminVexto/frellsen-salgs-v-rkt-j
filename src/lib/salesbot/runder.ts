import { erKontaktregister, domaene, hoererTil, type Agent, type KontaktSvar } from "./typer";

/** SalesBot agent 2 – regler for de to runder. Ren kode uden server- eller firmaspecifikke afhængigheder. */

export const TOM_KONTAKT: KontaktSvar = {
  navn: null, titel: null, telefon: null, mail: null, sikkerhed: "ikke_fundet", kilde_url: null, kilde_dato: null,
  oplysning: null, oplysning_dato: null, oplysning_url: null, advarsel: null, indgang: false,
};

/** God nok til at stoppe: en navngiven person med høj eller middel sikkerhed. */
export const erGodKontakt = (k: KontaktSvar | null): boolean => !!k && !!k.navn && (k.sikkerhed === "hoej" || k.sikkerhed === "middel");

/**
 * Sikkerheden afgøres også i koden ud fra kildens domæne:
 * kontaktregistre giver aldrig mere end lav, og høj kræver, at kilden er virksomhedens egen side.
 */
export function justerSikkerhed(k: KontaktSvar, egneDomaener: readonly string[]): KontaktSvar {
  if (k.sikkerhed !== "hoej" && k.sikkerhed !== "middel") return k;
  if (erKontaktregister(k.kilde_url)) return { ...k, sikkerhed: "lav" };
  if (k.sikkerhed === "hoej" && !hoererTil(domaene(k.kilde_url), egneDomaener)) return { ...k, sikkerhed: "middel" };
  return k;
}

const RANG: Record<KontaktSvar["sikkerhed"], number> = { hoej: 3, middel: 2, lav: 1, ikke_fundet: 0 };
/** Den bedste af de to runders kontakt; runde 2 vinder ved lighed. Oplysning og advarsel fra runde 1 går ikke tabt. */
export function vaelgKontakt(r1: KontaktSvar | null, r2: KontaktSvar | null): KontaktSvar {
  const a = r1 ?? TOM_KONTAKT;
  const b = r2 ?? TOM_KONTAKT;
  const [vinder, anden] = RANG[b.sikkerhed] >= RANG[a.sikkerhed] && (b.navn || !a.navn) ? [b, a] : [a, b];
  return {
    ...vinder,
    ...(vinder.oplysning ? {} : { oplysning: anden.oplysning, oplysning_dato: anden.oplysning_dato, oplysning_url: anden.oplysning_url }),
    advarsel: vinder.advarsel ?? anden.advarsel,
  };
}

export type Rundegraense = { soegninger: number; hentninger: number };

/** Runde 1 søger kun. Når agenten må søge mere end én gang, gemmes én søgning til runde 2. */
export function runde1Graense(agent: Pick<Agent, "max_soegninger">): Rundegraense {
  const s = Math.max(0, agent.max_soegninger);
  return { soegninger: s >= 2 ? s - 1 : s, hentninger: 0 };
}

/** Runde 2 får resten: højst én ny søgning og alle hentninger. Grænserne gælder samlet for begge runder. */
export function runde2Graense(agent: Pick<Agent, "max_soegninger" | "max_hentninger">, brugteSoegninger: number): Rundegraense {
  return { soegninger: Math.min(1, Math.max(0, agent.max_soegninger - brugteSoegninger)), hentninger: Math.max(0, agent.max_hentninger) };
}
