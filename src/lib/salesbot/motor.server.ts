import { beregnPris, forbrugFraUsage, laegSammen, overPrisgraense, reservation, TOMT_FORBRUG, type Forbrug, type Modelpris } from "./pris";
import { bygBruger, bygEmneData, bygSystem, bygVaerktoejer } from "./prompt";
import { erBygget, formatOplaeg, kontaktSvarSchema, oplaegSvarSchema, type Agent, type Profil } from "./typer";

/**
 * SalesBot-motoren. Kører ét job ad gangen og kender hverken databasen eller firmaet:
 * alt kommer ind gennem MotorDb (se db.server.ts) og agentens instruks/profil.
 * Motoren sender aldrig mail/SMS og kontakter ingen; den kalder kun Messages API.
 */

export const API_URL = "https://api.anthropic.com/v1/messages";
export const API_VERSION = "2023-06-01";
const MAX_FORTSAET = 3; // stop_reason pause_turn
const MAX_VENT = 2; // 429/529 pr. job-kørsel
const MAX_VENT_MS = 90_000;
const KALD_TIMEOUT_MS = 240_000;

export type Job = { id: string; agent_kode: string; assignment_id: string; nyt_oplaeg: boolean; forsoeg: number };

export type Kontekst = {
  agent: Agent | null;
  profil: Profil | null;
  pris: Modelpris | null;
  virksomhed: Record<string, unknown> | null;
  emne: Record<string, unknown> | null;
  kontakter: Record<string, unknown>[];
};

export type MotorDb = {
  claim(jobId: string): Promise<Job | null>;
  hentKontekst(job: Job): Promise<Kontekst>;
  /** Atomisk tjek + reservation før HVERT kald. Returnerer en forklaring, hvis kaldet ikke må foretages. */
  foerKald(jobId: string, reserverUsd: number): Promise<string | null>;
  efterKald(jobId: string, forbrug: Forbrug, prisUsd: number): Promise<void>;
  /** Returnerer jobbets nye status: 'koe' (prøves igen) eller 'fejl'. */
  fejl(jobId: string, tekst: string, proevIgen: boolean): Promise<string | null>;
  noegleAfvist(jobId: string): Promise<void>;
  gemKontakt(jobId: string, resultat: Record<string, unknown>): Promise<string | null>;
  gemOplaeg(jobId: string, oplaeg: string, resultat: Record<string, unknown>): Promise<boolean>;
};

export type MotorDeps = {
  db: MotorDb;
  fetch: typeof fetch;
  apiKey: string | undefined;
  vent: (ms: number) => Promise<void>;
};

export type JobResultat = {
  status: "faerdig" | "fejl" | "stoppet" | "proev_igen" | "sprunget_over";
  besked?: string;
  /** Agent 3-job, der blev sat i kø, da agent 2 blev færdig. */
  naesteJobId?: string | null;
  forbrug: Forbrug;
  prisUsd: number;
};

class JobFejl extends Error {
  constructor(
    message: string,
    readonly proevIgen: boolean,
  ) {
    super(message);
  }
}
class NoegleAfvist extends Error {}
class Stoppet extends Error {}

function ventetid(res: Response): number {
  const h = Number(res.headers.get("retry-after"));
  const ms = Number.isFinite(h) && h > 0 ? h * 1000 : 20_000;
  return Math.min(ms, MAX_VENT_MS);
}

/** Kort fejltekst fra API'et. Indeholder aldrig forespørgslen eller nøglen. */
async function apiFejltekst(res: Response): Promise<string> {
  let detalje = "";
  try {
    const j = (await res.json()) as { error?: { type?: unknown; message?: unknown } };
    detalje = [j.error?.type, j.error?.message].filter((x) => typeof x === "string").join(": ");
  } catch {
    /* intet brugbart svar */
  }
  return `API-fejl ${res.status}${detalje ? ` (${detalje.slice(0, 300)})` : ""}`;
}

export async function koerJob(jobId: string, deps: MotorDeps): Promise<JobResultat> {
  const { db } = deps;
  let forbrug = TOMT_FORBRUG;
  let prisUsd = 0;
  const ud = (status: JobResultat["status"], besked?: string, naesteJobId?: string | null): JobResultat => ({
    status,
    forbrug,
    prisUsd,
    ...(besked ? { besked } : {}),
    ...(naesteJobId !== undefined ? { naesteJobId } : {}),
  });

  const job = await db.claim(jobId);
  if (!job) return ud("sprunget_over");

  try {
    const k = await db.hentKontekst(job);
    const agent = k.agent;
    if (!agent || !erBygget(agent.kode)) throw new JobFejl("Agenten er ikke bygget endnu", false);
    if (!k.profil) throw new JobFejl("Der er ingen aktiv profil", false);
    if (!k.virksomhed || !k.emne) throw new JobFejl("Emnet findes ikke længere", false);

    const system = bygSystem(agent, k.profil);
    const bruger = bygBruger(bygEmneData({ virksomhed: k.virksomhed, emne: k.emne, kontakter: k.kontakter }));
    const v = bygVaerktoejer(agent);
    const messages: { role: "user" | "assistant"; content: unknown }[] = [{ role: "user", content: bruger }];
    // Ukendt modelpris = intet kald: uden pris reserveres 0, og databasen stopper jobbet i foerKald.
    const reserver = k.pris
      ? reservation({ promptTegn: system.length + bruger.length, maxTokens: agent.max_tokens, maxSoegninger: agent.max_soegninger, maxHentninger: agent.max_hentninger }, k.pris)
      : 0;

    let fortsat = 0;
    let ventet = 0;
    let aflevering: unknown;
    for (;;) {
      const grund = await db.foerKald(job.id, reserver);
      if (grund) throw new Stoppet(grund);
      const pris = k.pris;
      if (!pris) throw new JobFejl(`Ukendt modelpris for ${agent.model}`, false);
      if (!deps.apiKey) throw new JobFejl("API-nøglen mangler", false);

      let res: Response;
      try {
        res = await deps.fetch(API_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": deps.apiKey,
            "anthropic-version": API_VERSION,
            ...(v.beta ? { "anthropic-beta": v.beta } : {}),
          },
          body: JSON.stringify({
            model: agent.model,
            max_tokens: agent.max_tokens,
            system,
            messages,
            tools: v.tools,
            ...(v.tool_choice ? { tool_choice: v.tool_choice } : {}),
          }),
          signal: AbortSignal.timeout(KALD_TIMEOUT_MS),
        });
      } catch (e) {
        await db.efterKald(job.id, TOMT_FORBRUG, 0);
        throw new JobFejl(`Ingen forbindelse til API'et (${e instanceof Error ? e.name : "fejl"})`, true);
      }

      if (!res.ok) {
        await db.efterKald(job.id, TOMT_FORBRUG, 0);
        if (res.status === 401 || res.status === 403) throw new NoegleAfvist();
        if (res.status === 429 || res.status === 529) {
          if (ventet >= MAX_VENT) throw new JobFejl(`API'et er optaget (${res.status})`, true);
          ventet++;
          await deps.vent(ventetid(res));
          continue;
        }
        throw new JobFejl(await apiFejltekst(res), res.status >= 500);
      }

      let svar: { stop_reason?: unknown; content?: unknown; usage?: unknown };
      try {
        svar = (await res.json()) as typeof svar;
      } catch {
        await db.efterKald(job.id, TOMT_FORBRUG, 0);
        throw new JobFejl("Ulæseligt svar fra API'et", true);
      }

      // Forbruget tælles altid med – også når svaret bagefter viser sig ubrugeligt.
      const f = forbrugFraUsage(svar.usage);
      const p = beregnPris(f, pris);
      forbrug = laegSammen(forbrug, f);
      prisUsd += p;
      await db.efterKald(job.id, f, p);
      if (overPrisgraense(f, pris)) throw new JobFejl("Prompten er større end det, modelprisen gælder for", false);

      const indhold = Array.isArray(svar.content) ? (svar.content as Record<string, unknown>[]) : [];
      if (svar.stop_reason === "pause_turn") {
        if (fortsat >= MAX_FORTSAET) throw new JobFejl("Agenten blev ikke færdig (for mange fortsættelser)", false);
        fortsat++;
        messages.push({ role: "assistant", content: indhold });
        continue;
      }
      if (svar.stop_reason === "max_tokens") throw new JobFejl("Svaret blev afkortet (max_tokens)", false);
      const blok = indhold.find((b) => b["type"] === "tool_use" && b["name"] === v.aflever);
      if (!blok) throw new JobFejl("Ugyldigt svar: agenten afleverede ikke med værktøjet", false);
      aflevering = blok["input"];
      break;
    }

    if (agent.kode === "2") {
      const r = kontaktSvarSchema.safeParse(aflevering);
      if (!r.success) throw new JobFejl("Ugyldigt svar fra agenten", false);
      const naeste = await db.gemKontakt(job.id, r.data);
      return ud("faerdig", undefined, naeste);
    }
    const r = oplaegSvarSchema.safeParse(aflevering);
    if (!r.success) throw new JobFejl("Ugyldigt svar fra agenten", false);
    const gemt = await db.gemOplaeg(job.id, formatOplaeg(r.data), { grundlag: r.data.grundlag });
    return ud("faerdig", gemt ? undefined : "Emnet har allerede et oplæg; det nye ligger kun i loggen");
  } catch (e) {
    if (e instanceof Stoppet) return ud("stoppet", e.message);
    if (e instanceof NoegleAfvist) {
      await db.noegleAfvist(job.id);
      return ud("fejl", "API-nøglen afvises");
    }
    const tekst = e instanceof JobFejl ? e.message : "Uventet fejl i SalesBot";
    if (!(e instanceof JobFejl)) console.error("[salesbot] uventet fejl", e instanceof Error ? e.message : String(e));
    const status = await db.fejl(job.id, tekst, e instanceof JobFejl ? e.proevIgen : true);
    return ud(status === "koe" ? "proev_igen" : "fejl", tekst);
  }
}
