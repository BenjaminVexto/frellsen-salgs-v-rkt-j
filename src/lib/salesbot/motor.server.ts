import { beregnPris, forbrugFraUsage, laegSammen, overPrisgraense, reservation, TOMT_FORBRUG, type Forbrug, type Modelpris } from "./pris";
import { bygEmneData, bygOplaegBruger, erReklameEmne, bygRunde1Vaerktoejer, bygRunde2Vaerktoejer, bygRundeBruger, bygSoegeData, bygSystem, bygVaerktoejer } from "./prompt";
import { erGodKontakt, justerSikkerhed, runde1Graense, runde2Graense, TOM_KONTAKT, vaelgKontakt } from "./runder";
import { erEmneAgent, formatOplaeg, kontaktSvarSchema, oplaegSvarSchema, sideSvarSchema, type Agent, type KontaktSvar, type Profil, type SideSvar } from "./typer";

/**
 * SalesBot-motoren. Kører ét job ad gangen og kender hverken databasen eller firmaet:
 * alt kommer ind gennem MotorDb (se db.server.ts) og agentens instruks/profil.
 * Motoren sender aldrig mail/SMS og kontakter ingen; den kalder kun Messages API.
 * Agent 2 arbejder i to runder (find siden, find personen), hver som et nyt kald, så konteksten holdes lille;
 * grænserne for søgninger og hentninger gælder samlet, og forbruget summeres på samme job.
 */

export const API_URL = "https://api.anthropic.com/v1/messages";
export const API_VERSION = "2023-06-01";
const MAX_FORTSAET = 3; // stop_reason pause_turn
const MAX_VENT = 2; // 429/529 pr. job-kørsel
const MAX_VENT_MS = 90_000;
const KALD_TIMEOUT_MS = 240_000;

export type Job = { id: string; agent_kode: string; assignment_id: string | null; nyt_oplaeg: boolean; forsoeg: number; proeve?: boolean };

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
  /** Prøvekørsel: skriver kun i jobloggen. */
  gemProeve(jobId: string, resultat: Record<string, unknown>): Promise<void>;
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

export class JobFejl extends Error {
  constructor(
    message: string,
    readonly proevIgen: boolean,
  ) {
    super(message);
  }
}
/** Svaret blev afkortet af max_tokens. Bærer det modtagne indhold, så søgeresultaterne kan genbruges uden at søge igen. */
export class Afkortet extends JobFejl {
  constructor(readonly indhold: Record<string, unknown>[]) {
    super("Svaret blev afkortet (max_tokens)", false);
  }
}
export class NoegleAfvist extends Error {}
export class Stoppet extends Error {}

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

export const OVER_GRAENSE_TEKST = "Prompten er større end det, modelprisen gælder for";
export type Vaerktoejer = ReturnType<typeof bygVaerktoejer>;
export type SpoergSvar = { input: unknown; indhold: Record<string, unknown>[]; overGraense: boolean };
export type SpoergValg = {
  afleverTrodsGraense?: boolean;
  /** Indhold fra et tidligere svar (fx søgeresultater), som lægges ind som assistentens tur, fulgt af opfølgningen. */
  genbrug?: Record<string, unknown>[];
  opfoelgning?: string;
};
export type Spoerg = (bruger: string, v: Vaerktoejer, g: { soegninger: number; hentninger: number }, o?: SpoergValg) => Promise<SpoergSvar>;

/**
 * Ét selvstændigt forløb mod Messages API (med fortsættelser og ventetid). Loft og kvote tjekkes før hvert kald.
 * Deles af alle agenter: emne-agenterne (2 og 3) og søgningen efter nyheder (1B).
 */
export function lavSpoerg(a: {
  deps: Pick<MotorDeps, "fetch" | "apiKey" | "vent"> & { db: Pick<MotorDb, "foerKald" | "efterKald"> };
  jobId: string;
  agent: Pick<Agent, "max_tokens">;
  model: string;
  pris: Modelpris | null;
  system: string;
  paaForbrug: (f: Forbrug, prisUsd: number) => void;
}): Spoerg {
  const { system, model } = a;
  return async (bruger, v, g, o) => {
      const alt: Record<string, unknown>[] = [];
      const messages: { role: "user" | "assistant"; content: unknown }[] = [{ role: "user", content: bruger }];
      let ekstraTegn = 0;
      if (o?.genbrug?.length && o.opfoelgning) {
        messages.push({ role: "assistant", content: o.genbrug }, { role: "user", content: o.opfoelgning });
        // Det genbrugte indhold er en del af prompten og tæller med i reservationen.
        ekstraTegn = JSON.stringify(o.genbrug).length + o.opfoelgning.length;
      }
      // Ukendt modelpris = intet kald: uden pris reserveres 0, og databasen stopper jobbet i foerKald.
      const reserver = a.pris
        ? reservation({ promptTegn: system.length + bruger.length + ekstraTegn, maxTokens: a.agent.max_tokens, maxSoegninger: g.soegninger, maxHentninger: g.hentninger }, a.pris)
        : 0;
      let fortsat = 0;
      let ventet = 0;
      for (;;) {
        const grund = await a.deps.db.foerKald(a.jobId, reserver);
        if (grund) throw new Stoppet(grund);
        const pris = a.pris;
        if (!pris) throw new JobFejl(`Ukendt modelpris for ${model}`, false);
        if (!a.deps.apiKey) throw new JobFejl("API-nøglen mangler", false);

        let res: Response;
        try {
          res = await a.deps.fetch(API_URL, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": a.deps.apiKey,
              "anthropic-version": API_VERSION,
              ...(v.beta ? { "anthropic-beta": v.beta } : {}),
            },
            body: JSON.stringify({
              model: model,
              max_tokens: a.agent.max_tokens,
              system,
              messages,
              tools: v.tools,
              ...(v.tool_choice ? { tool_choice: v.tool_choice } : {}),
            }),
            signal: AbortSignal.timeout(KALD_TIMEOUT_MS),
          });
        } catch (e) {
          await a.deps.db.efterKald(a.jobId, TOMT_FORBRUG, 0);
          throw new JobFejl(`Ingen forbindelse til API'et (${e instanceof Error ? e.name : "fejl"})`, true);
        }

        if (!res.ok) {
          await a.deps.db.efterKald(a.jobId, TOMT_FORBRUG, 0);
          if (res.status === 401 || res.status === 403) throw new NoegleAfvist();
          if (res.status === 429 || res.status === 529) {
            if (ventet >= MAX_VENT) throw new JobFejl(`API'et er optaget (${res.status})`, true);
            ventet++;
            await a.deps.vent(ventetid(res));
            continue;
          }
          throw new JobFejl(await apiFejltekst(res), res.status >= 500);
        }

        let svar: { stop_reason?: unknown; content?: unknown; usage?: unknown };
        try {
          svar = (await res.json()) as typeof svar;
        } catch {
          await a.deps.db.efterKald(a.jobId, TOMT_FORBRUG, 0);
          throw new JobFejl("Ulæseligt svar fra API'et", true);
        }

        // Forbruget tælles altid med – også når svaret bagefter viser sig ubrugeligt.
        const f = forbrugFraUsage(svar.usage);
        const p = beregnPris(f, pris);
        a.paaForbrug(f, p);
        await a.deps.db.efterKald(a.jobId, f, p);
        // Over tokengrænsen: normalt en fejl. Med afleverTrodsGraense afleveres det, der er fundet, og der kaldes ikke igen.
        const over = overPrisgraense(f, pris);
        if (over && !o?.afleverTrodsGraense) throw new JobFejl(OVER_GRAENSE_TEKST, false);

        const indhold = Array.isArray(svar.content) ? (svar.content as Record<string, unknown>[]) : [];
        alt.push(...indhold);
        if (svar.stop_reason === "pause_turn") {
          if (over) throw new JobFejl(OVER_GRAENSE_TEKST, false);
          if (fortsat >= MAX_FORTSAET) throw new JobFejl("Agenten blev ikke færdig (for mange fortsættelser)", false);
          fortsat++;
          messages.push({ role: "assistant", content: indhold });
          continue;
        }
        if (svar.stop_reason === "max_tokens") throw new Afkortet(alt);
        const blok = indhold.find((b) => b["type"] === "tool_use" && b["name"] === v.aflever);
        if (!blok) throw new JobFejl("Ugyldigt svar: agenten afleverede ikke med værktøjet", false);
        return { input: blok["input"], indhold: alt, overGraense: over };
      }
  };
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
    // Kun emne-agenterne kører her; søgningen efter nyheder (1B) har sin egen kørsel i soeg-motor.server.ts.
    if (!agent || !erEmneAgent(agent.kode) || !job.assignment_id) throw new JobFejl("Agenten er ikke bygget endnu", false);
    if (!k.profil) throw new JobFejl("Der er ingen aktiv profil", false);
    if (!k.virksomhed || !k.emne) throw new JobFejl("Emnet findes ikke længere", false);

    const system = bygSystem(agent, k.profil);

    const spoergAlt = lavSpoerg({
      deps, jobId: job.id, agent, model: agent.model, pris: k.pris, system,
      paaForbrug: (f, p) => { forbrug = laegSammen(forbrug, f); prisUsd += p; },
    });
    const spoerg = async (bruger: string, v: Vaerktoejer, g: { soegninger: number; hentninger: number }): Promise<unknown> => (await spoergAlt(bruger, v, g)).input;

    if (agent.kode === "2") {
      const proeve = job.proeve === true;
      const raa = { virksomhed: k.virksomhed, emne: k.emne, kontakter: k.kontakter };
      const data = bygSoegeData(raa, proeve);
      let side: SideSvar | null = null;
      let k1: KontaktSvar | null = null;
      let brugt = 0;
      let runder = 0;
      let bemaerkning: string | null = null;

      // Runde 1: find siden. Springes over, når agenten slet ikke må søge.
      const g1 = runde1Graense(agent);
      if (g1.soegninger > 0) {
        const foer = forbrug.soegninger;
        const r = sideSvarSchema.safeParse(await spoerg(bygRundeBruger(1, data), bygRunde1Vaerktoejer(g1), g1));
        if (!r.success) throw new JobFejl("Ugyldigt svar fra agenten", false);
        side = r.data;
        runder = 1;
        brugt = forbrug.soegninger - foer;
      }
      // Egen side = den bekræftede hjemmeside; ellers de mulige domæner fra CRM'et.
      const bekraeftet = !!side?.hjemmeside && side.bekraeftet_af !== "ingen";
      const egne = bekraeftet && side?.hjemmeside ? [side.hjemmeside] : data.mulige_domaener_skal_bekraeftes;
      if (side?.kontakt) k1 = justerSikkerhed(side.kontakt, egne);

      // Runde 2: kun når runde 1 ikke gav en person med høj/middel sikkerhed. Et nyt, selvstændigt kald.
      let endelig = k1;
      if (!erGodKontakt(k1)) {
        const g2 = runde2Graense(agent, brugt);
        if (!side || g2.soegninger + g2.hentninger > 0) {
          try {
            const r = kontaktSvarSchema.safeParse(await spoerg(bygRundeBruger(2, data, { side, kontakt: k1 }), bygRunde2Vaerktoejer(g2), g2));
            if (!r.success) throw new JobFejl("Ugyldigt svar fra agenten", false);
            endelig = vaelgKontakt(k1, justerSikkerhed(r.data, egne));
            runder++;
          } catch (e) {
            // Fejler runde 2 (fx over tokengrænsen), afleveres resultatet fra runde 1 i stedet for en fejl.
            if (!(e instanceof JobFejl) || !side) throw e;
            bemaerkning = `Runde 2 blev ikke gennemført: ${e.message}`;
          }
        }
      }

      const resultat = {
        ...(endelig ?? TOM_KONTAKT),
        hjemmeside: side?.hjemmeside ?? null,
        hjemmeside_bekraeftet: bekraeftet,
        hjemmeside_bekraeftet_af: side?.bekraeftet_af ?? null,
        hjemmeside_begrundelse: side?.begrundelse ?? null,
        hovednummer: side?.hovednummer ?? null,
        links: side?.links ?? [],
        runder,
        bemaerkning,
      };
      // Prøvekørsel: resultatet gemmes kun i jobloggen – ingen kontakt, hjemmeside, anledning eller oplæg bagefter.
      if (proeve) {
        await db.gemProeve(job.id, resultat);
        return ud("faerdig", "Prøvekørsel: resultatet ligger kun i loggen", null);
      }
      const naeste = await db.gemKontakt(job.id, resultat);
      return ud("faerdig", undefined, naeste);
    }

    const aflevering = await spoerg(bygOplaegBruger(bygEmneData({ virksomhed: k.virksomhed, emne: k.emne, kontakter: k.kontakter }), erReklameEmne(k.emne)), bygVaerktoejer(agent), { soegninger: agent.max_soegninger, hentninger: agent.max_hentninger });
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
