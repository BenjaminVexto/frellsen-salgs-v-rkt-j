/** SalesBot – køregler uden server-afhængigheder, så de kan afprøves med mocks. */

export const FASTLAAST_MS = 2 * 60 * 1000;
export const FASTLAAST_TEKST = "Jobbet startede ikke. Prøv igen";
export const START_FRIST_MS = 20_000;

export type KoeJob = { status: string; oprettet_at: string; startet_at: string | null };

/**
 * Samme regel som SQL-funktionen _salesbot_ryd_koe: et job i kø, der aldrig er startet og er over 2 minutter gammelt,
 * er fastlåst – medmindre køen stadig bevæger sig (et andet job er startet inden for de seneste 2 minutter).
 */
export function erFastlaast(job: KoeJob, nu: Date, senesteStart: string | null): boolean {
  if (job.status !== "koe" || job.startet_at) return false;
  if (nu.getTime() - new Date(job.oprettet_at).getTime() < FASTLAAST_MS) return false;
  return !senesteStart || nu.getTime() - new Date(senesteStart).getTime() >= FASTLAAST_MS;
}

export type StartDep = {
  start: (jobId: string) => Promise<void>;
  /** Markerer jobbet som fejl, så det ikke bliver liggende i kø. */
  markerFejl: (jobId: string, tekst: string) => Promise<void>;
  /** Oversætter en fejl fra start til en kort tekst. */
  fejltekst: (e: unknown) => string;
  fristMs?: number;
  nu?: () => number;
};

/**
 * Starter de bestilte job inden for én samlet frist, så bestillingsdialogen aldrig hænger.
 * Et job, der ikke når at starte, markeres som fejl med det samme.
 */
export async function startMedFrist(jobIds: string[], dep: StartDep): Promise<{ startet: number; fejl: string | null }> {
  const nu = dep.nu ?? Date.now;
  const frist = nu() + (dep.fristMs ?? START_FRIST_MS);
  let startet = 0;
  let fejl: string | null = null;
  for (const jobId of jobIds) {
    const rest = frist - nu();
    let ur: ReturnType<typeof setTimeout> | undefined;
    try {
      if (rest <= 0) throw new Fristen();
      const p = dep.start(jobId);
      p.catch(() => {}); // en sen fejl efter fristen må ikke vælte serveren
      await Promise.race([p, new Promise<never>((_, afvis) => { ur = setTimeout(() => afvis(new Fristen()), rest); })]);
      startet++;
    } catch (e) {
      fejl = e instanceof Fristen ? FASTLAAST_TEKST : dep.fejltekst(e);
      await dep.markerFejl(jobId, fejl).catch(() => {});
    } finally {
      if (ur) clearTimeout(ur);
    }
  }
  return { startet, fejl };
}
class Fristen extends Error {}
