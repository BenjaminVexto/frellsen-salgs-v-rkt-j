/**
 * SalesBot-siden: modelvalg til agenterne. Rene regler uden databaseadgang.
 * Hvilke modeller der findes, kommer fra Claudes Models API; prisen kommer altid fra salesbot_modelpriser.
 * Her ligger ingen liste over modeller, og en pris gættes eller genbruges aldrig.
 */

export type ModelprisRaekke = {
  model: string;
  input_usd: number | string | null;
  output_usd: number | string | null;
  cache_read_usd?: number | string | null;
  cache_write_usd?: number | string | null;
  soegning_usd?: number | string | null;
  max_prompt_tokens?: number | string | null;
  aendret_at?: string | null;
};

/** Prisen på én model: USD pr. mio. tokens, USD pr. søgning og en valgfri tokengrænse for prisen. */
export type Prisfelter = { input_usd: number; output_usd: number; cache_read_usd: number; cache_write_usd: number; soegning_usd: number; max_prompt_tokens: number | null };

export type ModelValg = {
  /** Model-id, som det sendes til API'et. */
  id: string;
  /** Læsbart navn; model-id'et, når det ikke kan læses ud af id'et. */
  navn: string;
  /** "billigst" / "grundigst" ud fra prisen; null for de øvrige. */
  beskrivelse: string | null;
  /** "0,10 / 0,50 USD pr. mio. tokens" (input / output). */
  pris: string;
  /** Hele linjen i dropdownen. */
  tekst: string;
  /** Hjælpetekst, der kun gælder denne model; null når der ingen er. */
  hjaelp: string | null;
  /** Den gemte pris, til "Ret pris". Manglende delpriser er null – de gættes ikke. */
  priser: { [K in keyof Prisfelter]: number | null };
  /** Hvornår prisen sidst er ændret; null når det ikke er registreret. */
  aendret: string | null;
};

const tal = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** "claude-haiku-5-5" → "Haiku 5.5"; null når id'et ikke har den kendte opbygning. */
export function modelNavn(id: string): string | null {
  const m = id.trim().match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i);
  if (!m) return null;
  const familie = (m[1] ?? "").toLowerCase();
  return `${familie.charAt(0).toUpperCase()}${familie.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}

const erHaiku = (id: string) => /^claude-haiku-/i.test(id.trim());

/** Hele tal uden decimaler, ellers to: 2 → "2", 0.1 → "0,10". */
export function prisTal(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString("da-DK") : n.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Valgmulighederne: kun modeller med pris, billigste først. navne er de læsbare navne fra Models API. */
export function modelValg(raekker: ModelprisRaekke[], navne?: ReadonlyMap<string, string>): ModelValg[] {
  const medPris = raekker
    .map((r) => ({ id: (r.model ?? "").trim(), ind: tal(r.input_usd), ud: tal(r.output_usd), max: tal(r.max_prompt_tokens), r }))
    .filter((r): r is { id: string; ind: number; ud: number; max: number | null; r: ModelprisRaekke } => !!r.id && r.ind != null && r.ud != null && r.ind > 0 && r.ud > 0)
    .sort((a, b) => a.ind + a.ud - (b.ind + b.ud) || a.id.localeCompare(b.id));
  const sidste = medPris.length - 1;
  return medPris.map((r, i) => {
    const navn = navne?.get(r.id)?.trim() || (modelNavn(r.id) ?? r.id);
    const beskrivelse = sidste < 1 ? null : i === 0 ? "billigst" : i === sidste ? "grundigst" : null;
    const pris = `${prisTal(r.ind)} / ${prisTal(r.ud)} USD pr. mio. tokens`;
    const hjaelp = erHaiku(r.id) ? `${r.max ? `Højst ${r.max.toLocaleString("da-DK")} tokens pr. kald. ` : ""}Brug højst 2 søgninger.` : null;
    const priser = { input_usd: r.ind, output_usd: r.ud, cache_read_usd: tal(r.r.cache_read_usd), cache_write_usd: tal(r.r.cache_write_usd), soegning_usd: tal(r.r.soegning_usd), max_prompt_tokens: r.max };
    return { id: r.id, navn, beskrivelse, pris, tekst: `${navn}${beskrivelse ? ` – ${beskrivelse}` : ""} · ${pris}`, hjaelp, priser, aendret: r.r.aendret_at ?? null };
  });
}

export const findModel = (valg: ModelValg[], id: string | null | undefined): ModelValg | null => valg.find((v) => v.id === (id ?? "").trim()) ?? null;

/** Kan modellen gemmes på en agent? Kun modeller, der står på listen med pris. */
export const gyldigModel = (valg: ModelValg[], id: string | null | undefined): boolean => findModel(valg, id) != null;

/** Navnet i agentens overskriftslinje: læsbart navn, eller "Ukendt model", når den gemte model ikke er på listen. */
export const modelOverskrift = (valg: ModelValg[], id: string): string => findModel(valg, id)?.navn ?? "Ukendt model";

/* ───────── Models API ───────── */

/** Én model fra GET /v1/models – kun de felter, siden bruger. */
export type ApiModel = { id: string; display_name: string; max_input_tokens: number | null; max_tokens: number | null };

/** Læser én side fra Models API. Ukendt eller ødelagt indhold giver en fejl i stedet for en tom liste. */
export function laesModelSide(json: unknown): { modeller: ApiModel[]; hasMore: boolean; lastId: string | null } {
  const j = (json ?? {}) as Record<string, unknown>;
  if (!Array.isArray(j["data"])) throw new Error("Uventet svar fra Models API");
  const modeller: ApiModel[] = [];
  for (const x of j["data"] as Record<string, unknown>[]) {
    const id = typeof x?.["id"] === "string" ? (x["id"] as string).trim() : "";
    if (!id) continue;
    const navn = typeof x["display_name"] === "string" ? (x["display_name"] as string).trim() : "";
    modeller.push({ id, display_name: navn || id, max_input_tokens: tal(x["max_input_tokens"]), max_tokens: tal(x["max_tokens"]) });
  }
  return { modeller, hasMore: j["has_more"] === true, lastId: typeof j["last_id"] === "string" ? (j["last_id"] as string) : null };
}

/** Henter alle sider: følger has_more/last_id, uden dubletter, og stopper efter 20 sider. */
export async function hentAlleModelSider(hentSide: (efterId: string | null) => Promise<unknown>): Promise<ApiModel[]> {
  const ud = new Map<string, ApiModel>();
  let efter: string | null = null;
  for (let side = 0; side < 20; side++) {
    const s = laesModelSide(await hentSide(efter));
    for (const m of s.modeller) if (!ud.has(m.id)) ud.set(m.id, m);
    if (!s.hasMore || !s.lastId || s.lastId === efter) break;
    efter = s.lastId;
  }
  return [...ud.values()];
}

/* ───────── Oversigt til siden ───────── */

export type ModelUdenPris = { id: string; navn: string; max_input_tokens: number | null; max_tokens: number | null };

export type ModelGrupper = {
  /** true når listen fra Models API er kendt; false når kun pristabellen kan bruges. */
  kendt: boolean;
  /** "Klar til brug": findes i API'et og har pris. Uden API-liste: alle med pris, som før. */
  klar: ModelValg[];
  /** "Mangler pris": findes i API'et, men har ingen pris – kan ikke vælges. */
  manglerPris: ModelUdenPris[];
  /** Har pris, men findes ikke længere i API'et – kan ikke vælges. */
  udgaaede: ModelValg[];
};

export function modelGrupper(priser: ModelprisRaekke[], api: ApiModel[] | null): ModelGrupper {
  if (!api) return { kendt: false, klar: modelValg(priser), manglerPris: [], udgaaede: [] };
  const iApi = new Map(api.map((m) => [m.id, m]));
  const navne = new Map(api.map((m) => [m.id, m.display_name]));
  const pris = (r: ModelprisRaekke) => (r.model ?? "").trim();
  const medPris = new Set(modelValg(priser).map((v) => v.id));
  return {
    kendt: true,
    klar: modelValg(priser.filter((r) => iApi.has(pris(r))), navne),
    manglerPris: api.filter((m) => !medPris.has(m.id)).map((m) => ({ id: m.id, navn: m.display_name, max_input_tokens: m.max_input_tokens, max_tokens: m.max_tokens })),
    udgaaede: modelValg(priser.filter((r) => !iApi.has(pris(r)))),
  };
}

export type AgentModelStatus = "ok" | "udgaaet" | "mangler_pris" | "ukendt";

/** Status for en agents gemte model. Modellen skiftes aldrig automatisk – status er kun til visning og validering. */
export function agentModelStatus(g: ModelGrupper, id: string | null | undefined): AgentModelStatus {
  const m = (id ?? "").trim();
  if (g.klar.some((v) => v.id === m)) return "ok";
  if (!g.kendt) return "ukendt";
  return g.manglerPris.some((v) => v.id === m) ? "mangler_pris" : "udgaaet";
}

export const MODEL_STATUS_TEKST: Record<Exclude<AgentModelStatus, "ok">, string> = {
  udgaaet: "Modellen findes ikke længere. Vælg en ny.",
  mangler_pris: "Modellen mangler pris. Tilføj en pris, eller vælg en anden model.",
  ukendt: "Den gemte model er ikke på listen. Vælg en gyldig model, før agenten kan gemmes.",
};

/** Navnet i agentens overskriftslinje, også for modeller der ikke kan vælges. */
export function modelOverskriftFra(g: ModelGrupper, id: string): string {
  const m = id.trim();
  return [...g.klar, ...g.udgaaede, ...g.manglerPris].find((v) => v.id === m)?.navn ?? "Ukendt model";
}

/** Alle priser kræves og skal være over 0; tokengrænsen er valgfri, men et helt tal over 0, når den er sat. */
export function prisFejl(p: { [K in keyof Prisfelter]: number | null }): string | null {
  for (const k of ["input_usd", "output_usd", "cache_read_usd", "cache_write_usd", "soegning_usd"] as const) {
    const v = p[k];
    if (v == null || !Number.isFinite(v) || v <= 0) return "Alle priser skal udfyldes og være over 0.";
  }
  const g = p.max_prompt_tokens;
  if (g != null && (!Number.isInteger(g) || g <= 0)) return "Tokengrænsen skal være et helt tal over 0 – eller tom.";
  return null;
}

/** "0,10" eller "0.10" → 0.1; tomt eller ugyldigt → null. */
export function laesTal(tekst: string): number | null {
  const t = tekst.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** Må der gemmes en pris på modellen? Kun modeller fra API'et, eller modeller der allerede har en pris. */
export function maaFaaPris(g: ModelGrupper, id: string): boolean {
  const m = id.trim();
  return [...g.klar, ...g.udgaaede, ...g.manglerPris].some((v) => v.id === m);
}
