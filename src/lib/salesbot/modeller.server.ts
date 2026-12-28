import { hentAlleModelSider, modelGrupper, type ApiModel, type ModelGrupper, type ModelprisRaekke } from "@/lib/salesbot-modeller";

/**
 * SalesBot – modellisten fra Claudes Models API. Kaldet bruger ingen tokens.
 * Nøglen læses kun på serveren, sendes aldrig til browseren og logges aldrig.
 * Databasen nås kun gennem ModelDb, så det hele kan testes med mocks.
 */

const MODELS_URL = "https://api.anthropic.com/v1/models";
export const CACHE_MS = 24 * 3_600_000;
const PAUSE_EFTER_FEJL_MS = 5 * 60_000;

export type ModelApiAarsag = "mangler_noegle" | "noegle_afvist" | "ikke_naaet";
export class ModelApiFejl extends Error {
  constructor(public aarsag: ModelApiAarsag) {
    super(aarsag);
  }
}

export const MODEL_API_BESKED: Record<ModelApiAarsag, string> = {
  mangler_noegle: "Listen over modeller kunne ikke opdateres: der er ingen API-nøgle.",
  noegle_afvist: "Listen over modeller kunne ikke opdateres: API-nøglen blev afvist.",
  ikke_naaet: "Listen over modeller kunne ikke opdateres: Claudes Models API kunne ikke nås.",
};

type Fetch = (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** GET /v1/models, side for side. Kaster ModelApiFejl uden nøgle, svartekst eller andre detaljer. */
export async function hentClaudeModeller(dep: { fetch: Fetch; apiKey: string | undefined }): Promise<ApiModel[]> {
  const noegle = dep.apiKey;
  if (!noegle) throw new ModelApiFejl("mangler_noegle");
  try {
    return await hentAlleModelSider(async (efterId) => {
      const url = `${MODELS_URL}?limit=100${efterId ? `&after_id=${encodeURIComponent(efterId)}` : ""}`;
      const r = await dep.fetch(url, { method: "GET", headers: { "x-api-key": noegle, "anthropic-version": "2023-06-01" } });
      if (r.status === 401 || r.status === 403) throw new ModelApiFejl("noegle_afvist");
      if (!r.ok) throw new ModelApiFejl("ikke_naaet");
      return r.json();
    });
  } catch (e) {
    throw e instanceof ModelApiFejl ? e : new ModelApiFejl("ikke_naaet");
  }
}

export type ModelDb = {
  erAdmin(): Promise<boolean>;
  erTelemarketing(): Promise<boolean>;
  laesCache(): Promise<{ modeller: ApiModel[] | null; hentet: string | null }>;
  gemCache(modeller: ApiModel[], hentet: string): Promise<void>;
  laesPriser(): Promise<ModelprisRaekke[]>;
};

export type Modeloversigt = ModelGrupper & {
  /** Hvornår listen sidst blev hentet fra Models API; null når den ikke er kendt. */
  hentet: string | null;
  /** Kort besked, når listen ikke kunne opdateres; ellers null. */
  besked: string | null;
};

let sidsteFejl = 0;
/** Kun til test: glem pausen efter en fejl. */
export const nulstilModelPause = () => {
  sidsteFejl = 0;
};

/**
 * Modeloversigten til SalesBot-siden. Kun admin; sælgere og telemarketing afvises, før noget læses eller hentes.
 * - "auto": bruger den gemte liste i højst 24 timer og henter ellers en ny.
 * - "tving": henter altid en ny ("Opdatér modeller").
 * - "aldrig": bruger kun den gemte liste (validering ved gem).
 * Kan API'et ikke nås, eller afvises nøglen, vises modellerne med pris som før, med en kort besked. Intet slukkes.
 */
export async function modeloversigt(
  dep: { db: ModelDb; fetch: Fetch; apiKey: string | undefined; nu: Date },
  hent: "auto" | "tving" | "aldrig",
): Promise<Modeloversigt> {
  if (await dep.db.erTelemarketing()) throw new Error("Ingen adgang");
  if (!(await dep.db.erAdmin())) throw new Error("Ingen adgang");

  const [priser, cache] = await Promise.all([dep.db.laesPriser(), dep.db.laesCache()]);
  const alder = cache.hentet ? dep.nu.getTime() - Date.parse(cache.hentet) : Infinity;
  // En gemt liste bruges højst i 24 timer.
  let api = cache.modeller && alder >= 0 && alder < CACHE_MS ? cache.modeller : null;
  let hentet = api ? cache.hentet : null;
  let besked: string | null = null;

  const skalHente = hent === "tving" || (hent === "auto" && !api && dep.nu.getTime() - sidsteFejl > PAUSE_EFTER_FEJL_MS);
  if (skalHente) {
    try {
      const nye = await hentClaudeModeller(dep);
      const tid = dep.nu.toISOString();
      await dep.db.gemCache(nye, tid);
      api = nye;
      hentet = tid;
      sidsteFejl = 0;
    } catch (e) {
      sidsteFejl = dep.nu.getTime();
      besked = e instanceof ModelApiFejl ? MODEL_API_BESKED[e.aarsag] : "Listen over modeller kunne ikke opdateres.";
    }
  } else if (hent === "auto" && !api) {
    besked = "Listen over modeller kunne ikke opdateres. Prøv \"Opdatér modeller\" om lidt.";
  }
  return { ...modelGrupper(priser, api), hentet, besked };
}
