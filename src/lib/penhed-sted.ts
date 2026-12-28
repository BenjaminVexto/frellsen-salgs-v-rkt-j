/**
 * Visning af reglen "samme afdeling" (P-enheder på samme vej som en afdeling, vi leverer til).
 * Selve reglen beregnes kun i SQL (_penhed_sted); her formateres og fordeles resultatet.
 */

export type StedPenhed = {
  p_number: string;
  address: string | null;
  ansatte: number | null;
  ansatte_interval: string | null;
  location_id: string | null;
  company_id: string | null;
};

/** Statusser fra cvr_penhed_oversigt_v2, der tæller som dækket. */
export function erDaekketStatus(status: string | null | undefined): boolean {
  return status === "direkte" || status === "indirekte" || status === "samme_sted";
}

/** "Industrivej Vest 39" → "39", "Park Allé 350A" → "350A", "Midtermolen 5, 7." → "5". */
export function husnummer(adresse: string | null | undefined): string | null {
  const foerKomma = (adresse ?? "").split(",")[0] ?? "";
  const m = foerKomma.match(/^[^0-9]*[^0-9\s]\s*([0-9]+)\s*([a-zæøå]?)(?:[^a-zæøå]|$)/i);
  if (!m) return null;
  return `${m[1]}${(m[2] ?? "").toUpperCase()}`;
}

export function ansatteTekst(ansatte: number | null, interval: string | null): string {
  if (ansatte != null) return `${ansatte.toLocaleString("da-DK")} ansatte`;
  if (interval) return `${interval.replace("-", "–")} ansatte`;
  return "ukendt antal ansatte";
}

function opremsning(dele: string[]): string {
  if (dele.length <= 1) return dele[0] ?? "";
  return `${dele.slice(0, -1).join(", ")} og ${dele[dele.length - 1]}`;
}

const MAKS_I_LINJE = 3;

/** "Omfatter også nr. 39 (226 ansatte) og nr. 46 (0 ansatte)". Størst først; null når der ikke er nogen. */
export function omfatterTekst(rows: StedPenhed[]): string | null {
  if (!rows.length) return null;
  const sorteret = [...rows].sort(
    (a, b) => (b.ansatte ?? -1) - (a.ansatte ?? -1) || a.p_number.localeCompare(b.p_number),
  );
  const dele = sorteret.slice(0, MAKS_I_LINJE).map((r) => {
    const nr = husnummer(r.address);
    return `${nr ? `nr. ${nr}` : r.address ?? `P-nr. ${r.p_number}`} (${ansatteTekst(r.ansatte, r.ansatte_interval)})`;
  });
  const flere = sorteret.length - MAKS_I_LINJE;
  if (flere > 0) dele.push(`${flere} ${flere === 1 ? "anden" : "andre"}`);
  return `Omfatter også ${opremsning(dele)}`;
}

/**
 * Lægger hver "samme afdeling"-P-enhed under den viste række, den hører til:
 * først rækken med selve lokationen, ellers en række på samme konto. Resten returneres,
 * så ingen P-enhed forsvinder fra siden.
 */
export function fordelSted<T extends StedPenhed>(
  rows: T[],
  raekker: { key: string; locIds: string[]; kontoId: string | null }[],
): { pr: Map<string, T[]>; rest: T[] } {
  const pr = new Map<string, T[]>();
  const rest: T[] = [];
  for (const p of rows) {
    const maal =
      raekker.find((r) => !!p.location_id && r.locIds.includes(p.location_id)) ??
      raekker.find((r) => !!p.company_id && r.kontoId === p.company_id);
    if (!maal) {
      rest.push(p);
      continue;
    }
    const liste = pr.get(maal.key) ?? [];
    liste.push(p);
    pr.set(maal.key, liste);
  }
  return { pr, rest };
}

/** Kort forklaring på, hvorfor et forslag kun er et "Muligt match" og ikke samles automatisk. */
export function forslagGrund(grund: string | null | undefined, lokationZip?: string | null): string | null {
  switch (grund) {
    case "postnr":
      return `andet postnummer${lokationZip ? ` (${lokationZip})` : ""}`;
    case "afstand":
      return "samme vej, over 30 husnumre fra";
    case "offentlig":
      return "offentlig kunde, andet husnummer";
    case "status":
      return "afdelingen er ikke aktiv kunde";
    case "fravalgt":
      return "tidligere fravalgt som samme sted";
    default:
      return null;
  }
}
