/**
 * Baggrundskørslen for "Kontaktperson fra CVR": ét trin (op til 200 CVR-emner) ad gangen, kørt af serveren fra den
 * samme arbejder som P-enhedssynken – aldrig af en åben side. Databasen afgør alt, der kræver enighed: hvem der har
 * et trin (lås), at fremdriften kun flyttes én gang, og hvornår et job stoppes. Ren logik; databasen gives udefra.
 */
import type { BerigSvar } from "./cvr-direktoer";

export const DIREKTOER_TRIN = 200;
export const DIREKTOER_MAX_FORSOEG = 3;
/** Emner, hvor CVR ikke har en direktør, prøves tidligst igen efter så mange dage. */
export const DIREKTOER_GENTAG_DAGE = 90;

export type DirektoerTrin = { job_id: string; naeste: number; total: number; ids: string[] };

export type DirektoerKoeDb = {
  /** Lægger nye CVR-emner i kø (når intet kører) og tager næste trin under lås; null = intet at lave. */
  tagTrin(): Promise<DirektoerTrin | null>;
  /** Gemmer trinnet. false = jobbet stod ikke længere, hvor trinnet blev taget (en anden nåede det), så intet tælles dobbelt. */
  gemTrin(trin: DirektoerTrin, svar: BerigSvar): Promise<boolean>;
  /** Trinnet fejlede: fejlen gemmes, og jobbet stoppes efter 3 forsøg. Returnerer jobbets status. */
  trinFejl(jobId: string, fejl: string): Promise<string | null>;
};

export type KoeSvar =
  | { status: "intet" }
  | { status: "gemt" | "overhalet"; job_id: string; antal: number; fundet: number }
  | { status: "fejl"; job_id: string; fejl: string; stoppet: boolean };

/** Kører højst ét trin. Kaster aldrig: en fejl i direktør-køen må ikke vælte P-enhedssynken, som deler arbejderen. */
export async function koerDirektoerKoe(db: DirektoerKoeDb, berig: (ids: string[]) => Promise<BerigSvar>): Promise<KoeSvar> {
  let trin: DirektoerTrin | null;
  try {
    trin = await db.tagTrin();
  } catch (e) {
    return { status: "fejl", job_id: "", fejl: tekst(e), stoppet: false };
  }
  if (!trin) return { status: "intet" };
  try {
    const svar = await berig(trin.ids);
    const gemt = await db.gemTrin(trin, svar);
    return { status: gemt ? "gemt" : "overhalet", job_id: trin.job_id, antal: trin.ids.length, fundet: svar.fundet };
  } catch (e) {
    const fejl = tekst(e);
    let status: string | null = null;
    try {
      status = await db.trinFejl(trin.job_id, fejl);
    } catch {
      /* låsen udløber af sig selv, og trinnet tages igen */
    }
    return { status: "fejl", job_id: trin.job_id, fejl, stoppet: status === "fejl" };
  }
}

const tekst = (e: unknown) => String((e as any)?.message ?? e).slice(0, 500);

/** Skal et emne slås op igen af den automatiske kø? Emner med direktør aldrig; uden direktør tidligst efter 90 dage. */
export function skalHentesIgen(status: { fundet: boolean; tjekket_at: string } | null | undefined, nu: Date): boolean {
  if (!status) return true;
  if (status.fundet) return false;
  return nu.getTime() - new Date(status.tjekket_at).getTime() > DIREKTOER_GENTAG_DAGE * 86_400_000;
}

export type DirektoerJobLinje = { id: string; status: string; naeste: number; total: number; fundet: number; beskrivelse: string | null; fejl: string | null; opdateret_at: string; kilde: string };
export type DirektoerOverblik = {
  emner: number;
  med_direktoer: number;
  /** Hvornår baggrundskørslen sidst var i gang; null = den udgivne udgave har den ikke endnu. */
  server: string | null;
  koerer: DirektoerJobLinje | null;
  seneste: DirektoerJobLinje | null;
  fejlede: DirektoerJobLinje[];
};

/** Fremdriftslinjen vises kun, når noget kører. */
export function fremdrift(o: Pick<DirektoerOverblik, "koerer">): { pct: number; tekst: string } | null {
  const j = o.koerer;
  if (!j) return null;
  const pct = j.total ? Math.min(100, Math.round((j.naeste / j.total) * 100)) : 0;
  return { pct, tekst: `${j.naeste.toLocaleString("da-DK")} af ${j.total.toLocaleString("da-DK")}` };
}
