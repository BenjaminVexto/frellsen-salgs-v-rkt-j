/** SalesBot – prisberegning. Priser er USD pr. mio. tokens og USD pr. websøgning. */

export type Modelpris = {
  input_usd: number;
  output_usd: number;
  cache_read_usd: number;
  cache_write_usd: number;
  soegning_usd: number;
  /** Prisen gælder kun prompts op til dette antal tokens. */
  max_prompt_tokens: number | null;
};

export type Forbrug = {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  soegninger: number;
};

export const TOMT_FORBRUG: Forbrug = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, soegninger: 0 };

const tal = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** Læser usage-blokken fra et svar fra Messages API. */
export function forbrugFraUsage(usage: unknown): Forbrug {
  const u = (usage ?? {}) as Record<string, unknown>;
  const st = (u["server_tool_use"] ?? {}) as Record<string, unknown>;
  return {
    input_tokens: tal(u["input_tokens"]),
    output_tokens: tal(u["output_tokens"]),
    cache_read_tokens: tal(u["cache_read_input_tokens"]),
    cache_write_tokens: tal(u["cache_creation_input_tokens"]),
    soegninger: tal(st["web_search_requests"]),
  };
}

export function laegSammen(a: Forbrug, b: Forbrug): Forbrug {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
    cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens,
    soegninger: a.soegninger + b.soegninger,
  };
}

export function beregnPris(f: Forbrug, p: Modelpris): number {
  const usd =
    (f.input_tokens * p.input_usd + f.output_tokens * p.output_usd + f.cache_read_tokens * p.cache_read_usd + f.cache_write_tokens * p.cache_write_usd) / 1_000_000 +
    f.soegninger * p.soegning_usd;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/** Hele prompten (inkl. cache) i ét kald. */
export const promptTokens = (f: Forbrug): number => f.input_tokens + f.cache_read_tokens + f.cache_write_tokens;

/** Er kaldet større end det, modelprisen gælder for? */
export const overPrisgraense = (f: Forbrug, p: Modelpris): boolean => p.max_prompt_tokens != null && promptTokens(f) > p.max_prompt_tokens;

/**
 * Forsigtigt overslag over, hvad ét kald højst kan koste. Beløbet reserveres mod månedsloftet, før kaldet foretages.
 * Hver søgning og hentning lægger tekst i prompten, så de tæller med som input.
 */
export function reservation(
  g: { promptTegn: number; maxTokens: number; maxSoegninger: number; maxHentninger: number },
  p: Modelpris,
): number {
  const input = Math.ceil(g.promptTegn / 2) + g.maxSoegninger * 12_000 + g.maxHentninger * 25_000;
  return beregnPris({ input_tokens: input, output_tokens: g.maxTokens, cache_read_tokens: 0, cache_write_tokens: 0, soegninger: g.maxSoegninger }, p);
}
