import {
  anvendKontrol, bygKontrolBruger, bygKontrolVaerktoejer, KONTROL_FRAFALD_TEKST, KONTROL_TEGN, laesKontrolSvar, type KontrolLog,
} from "./kontrol";
import type { SignalRettelse } from "./loes.server";
import { JobFejl, lavSpoerg, NoegleAfvist, Stoppet, type Job, type JobResultat, type MotorDb, type MotorDeps } from "./motor.server";
import { laegSammen, reservation, TOMT_FORBRUG, type Modelpris } from "./pris";
import { bygSystem } from "./prompt";
import type { Signal } from "./signaler";
import { hentedeSider, taelFund } from "./soegning";
import type { Agent, Profil } from "./typer";

/**
 * SalesBot agent 1C – kørslen af nattens kontrol. Hvert nyt fund holdes op mod kildens tekst: serveren henter siden, og
 * kun når det ikke lykkes, må modellen selv hente netop den adresse. Svaret lægges på fundet af ren kode (kontrol.ts).
 * Genbruger motorens kald med samme budgetvagt, joblog og prisberegning som de øvrige agenter, og kender kun databasen
 * gennem KontrolDb. Den kontakter ingen og afleverer intet.
 */

export type KontrolKontekst = { agent: Agent | null; profil: Profil | null; pris: Modelpris | null; model: string; idag: string };
export type KontrolDb = Pick<MotorDb, "claim" | "foerKald" | "efterKald" | "fejl" | "noegleAfvist"> & {
  hentKontrolKontekst(job: Job): Promise<KontrolKontekst>;
  /** Nattens fund i den rækkefølge, de skal kontrolleres (de mest lovende først, højst 12). */
  ukontrollerede(): Promise<Signal[]>;
  opdaterSignal(id: string, r: SignalRettelse): Promise<void>;
  distrikt(postnr: string | null, by: string | null): Promise<{ distrikt_id: string; distrikt_navn: string } | null>;
  gemSoegning(jobId: string, resultat: Record<string, unknown>, rotation: never[]): Promise<void>;
};
export type KontrolDeps = Pick<MotorDeps, "fetch" | "apiKey" | "vent"> & {
  db: KontrolDb;
  /** Kildens tekst, hentet af serveren og afkortet – eller null, når siden ikke kunne hentes. */
  hentSide(url: string): Promise<string | null>;
};

/** Det højeste, kontrollen af så mange fund kan koste (det beløb, der reserveres mod loftet). */
export function kontrolHoejstPris(antal: number, agent: { max_tokens: number; max_soegninger: number }, pris: Modelpris): number {
  const et = reservation({ promptTegn: KONTROL_TEGN + 3000, maxTokens: agent.max_tokens, maxSoegninger: Math.min(1, Math.max(0, agent.max_soegninger)), maxHentninger: 0 }, pris);
  return Math.round(antal * et * 10000) / 10000;
}

/** Kontrollerer ét fund og gemmer resultatet på det. En fejl i ét fund stopper ikke de andre; fundet prøves igen næste nat. */
export async function kontrollerSignal(
  s: Signal, db: Pick<KontrolDb, "opdaterSignal" | "distrikt">,
  o: { idag: string; soegninger: number; hentSide(url: string): Promise<string | null>; spoerg: ReturnType<typeof lavSpoerg> },
): Promise<KontrolLog> {
  const navn = s.navn ?? "";
  const log = (udfald: KontrolLog["udfald"], note: string | null = null): KontrolLog => ({ signal_id: s.id, navn, udfald, note });
  const side = s.kilde_url ? await o.hentSide(s.kilde_url).catch(() => null) : null;
  const v = bygKontrolVaerktoejer({ soegninger: o.soegninger, hent: !side, kilde_url: s.kilde_url });
  const svar = await o.spoerg(
    bygKontrolBruger({ navn, by: (s.data?.["by"] as string | null) ?? null, type: s.type, tekst: s.tekst, kilde_url: s.kilde_url }, side, o.idag),
    v, { soegninger: Math.min(1, o.soegninger), hentninger: side ? 0 : 1 }, { afleverTrodsGraense: true },
  );
  const k = laesKontrolSvar(svar.input);
  if (!k) return log("ulaeseligt", "svaret kunne ikke læses; prøves igen næste nat");
  const kildetekst = side ?? ([...hentedeSider(svar.indhold).values()].join("\n") || null);
  const r = anvendKontrol(s, k, { idag: o.idag, kildetekst });
  const data = { ...r.rettelse.data };
  // Distriktet følger det nye sted, som kontrollanten har læst det.
  if (!data["distrikt_id"] && (data["ny_postnr"] || data["ny_by"])) {
    const d = await db.distrikt((data["ny_postnr"] as string | null) ?? null, (data["ny_by"] as string | null) ?? null);
    if (d) { data["distrikt_id"] = d.distrikt_id; data["distrikt_navn"] = d.distrikt_navn; }
  }
  const faelles = { navn: r.rettelse.navn, tekst: r.rettelse.tekst, haendelse_dato: r.rettelse.haendelse_dato, planlagt: r.rettelse.planlagt, kilde_dato: r.rettelse.kilde_dato };
  if (r.frafald) {
    await db.opdaterSignal(s.id, { ...faelles, behandling: "fjernet", behandlet_at: new Date().toISOString(), data: { ...data, frafald: r.frafald } });
    return log(r.frafald, KONTROL_FRAFALD_TEKST[r.frafald] ?? null);
  }
  await db.opdaterSignal(s.id, { ...faelles, data });
  return log(k.sikker ? "kontrolleret" : "usikker", k.sikker ? (r.rettelse.navn && r.rettelse.navn !== navn ? `fuldt navn: ${r.rettelse.navn}` : null) : (k.begrundelse ?? "kontrollen var ikke sikker"));
}

/** Kører ét kontroljob. Kaster aldrig. Stopper budgetvagten undervejs, beholdes det, der allerede er kontrolleret. */
export async function koerKontrolJob(jobId: string, deps: KontrolDeps): Promise<JobResultat> {
  const { db } = deps;
  let forbrug = TOMT_FORBRUG;
  let prisUsd = 0;
  const ud = (status: JobResultat["status"], besked?: string): JobResultat => ({ status, forbrug, prisUsd, ...(besked ? { besked } : {}) });
  let job: Job | null = null;
  const log: KontrolLog[] = [];
  try {
    job = await db.claim(jobId);
    if (!job) return ud("sprunget_over");
    const k = await db.hentKontrolKontekst(job);
    if (!k.agent || k.agent.kode !== "1C") throw new JobFejl("Agent 1C findes ikke", false);
    if (!k.profil) throw new JobFejl("Der er ingen aktiv profil", false);
    const spoerg = lavSpoerg({
      deps, jobId: job.id, agent: k.agent, model: k.model, pris: k.pris, system: bygSystem(k.agent, k.profil),
      paaForbrug: (f, p) => { forbrug = laegSammen(forbrug, f); prisUsd += p; },
    });
    for (const s of await db.ukontrollerede()) {
      try {
        log.push(await kontrollerSignal(s, db, { idag: k.idag, soegninger: Math.max(0, k.agent.max_soegninger), hentSide: deps.hentSide, spoerg }));
      } catch (e) {
        if (e instanceof Stoppet) return ud("stoppet", e.message);
        if (!(e instanceof JobFejl)) throw e;
        log.push({ signal_id: s.id, navn: s.navn ?? "", udfald: "fejl", note: "kunne ikke kontrolleres; prøves igen næste nat" });
      }
    }
    const antal = (u: KontrolLog["udfald"]) => log.filter((l) => l.udfald === u).length;
    await db.gemSoegning(job.id, {
      fund: [], taelling: taelFund([]), kontrol: log,
      bemaerkning: `${antal("kontrolleret")} fund kontrolleret, ${antal("usikker")} usikre, ${antal("allerede_sket")} allerede sket, ${antal("ikke_arbejdsplads")} uden arbejdsplads, ${antal("fejl") + antal("ulaeseligt")} prøves igen`,
    }, []);
    return ud("faerdig");
  } catch (e) {
    if (e instanceof Stoppet) return ud("stoppet", e.message);
    if (!job) return ud("fejl", "Jobbet kunne ikke startes");
    try {
      if (e instanceof NoegleAfvist) {
        await db.noegleAfvist(job.id);
        return ud("fejl", "API-nøglen afvises");
      }
      const tekst = e instanceof JobFejl ? e.message : "Uventet fejl under kontrollen af fundene";
      if (!(e instanceof JobFejl)) console.error("[salesbot] uventet fejl i kontrol af fund", e instanceof Error ? e.message : String(e));
      await db.fejl(job.id, tekst, false);
      return ud("fejl", tekst);
    } catch {
      return ud("fejl", "Fejlen kunne ikke gemmes");
    }
  }
}
