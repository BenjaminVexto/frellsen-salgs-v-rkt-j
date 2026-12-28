/**
 * SalesBot-siden: modelvalg til agenterne. Rene regler uden databaseadgang.
 * Listen kommer altid fra salesbot_modelpriser – her ligger ingen liste over modeller.
 */

export type ModelprisRaekke = { model: string; input_usd: number | string | null; output_usd: number | string | null; max_prompt_tokens?: number | string | null };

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

/** Valgmulighederne: kun modeller med pris, billigste først. */
export function modelValg(raekker: ModelprisRaekke[]): ModelValg[] {
  const medPris = raekker
    .map((r) => ({ id: (r.model ?? "").trim(), ind: tal(r.input_usd), ud: tal(r.output_usd), max: tal(r.max_prompt_tokens) }))
    .filter((r): r is { id: string; ind: number; ud: number; max: number | null } => !!r.id && r.ind != null && r.ud != null && r.ind > 0 && r.ud > 0)
    .sort((a, b) => a.ind + a.ud - (b.ind + b.ud) || a.id.localeCompare(b.id));
  const sidste = medPris.length - 1;
  return medPris.map((r, i) => {
    const navn = modelNavn(r.id) ?? r.id;
    const beskrivelse = sidste < 1 ? null : i === 0 ? "billigst" : i === sidste ? "grundigst" : null;
    const pris = `${prisTal(r.ind)} / ${prisTal(r.ud)} USD pr. mio. tokens`;
    const hjaelp = erHaiku(r.id) ? `${r.max ? `Højst ${r.max.toLocaleString("da-DK")} tokens pr. kald. ` : ""}Brug højst 2 søgninger.` : null;
    return { id: r.id, navn, beskrivelse, pris, tekst: `${navn}${beskrivelse ? ` – ${beskrivelse}` : ""} · ${pris}`, hjaelp };
  });
}

export const findModel = (valg: ModelValg[], id: string | null | undefined): ModelValg | null => valg.find((v) => v.id === (id ?? "").trim()) ?? null;

/** Kan modellen gemmes på en agent? Kun modeller, der står på listen med pris. */
export const gyldigModel = (valg: ModelValg[], id: string | null | undefined): boolean => findModel(valg, id) != null;

/** Navnet i agentens overskriftslinje: læsbart navn, eller "Ukendt model", når den gemte model ikke er på listen. */
export const modelOverskrift = (valg: ModelValg[], id: string): string => findModel(valg, id)?.navn ?? "Ukendt model";
