/**
 * Rene udledninger fra CVR's svar for én produktionsenhed (P-enhed). Bruges af synkroniseringen
 * (cvr-penhed-sync.server.ts) og testes uden netværk.
 *
 * - Antal ansatte ca. 12 måneder før hentes fra SAMME serie som det nyeste tal (måned mod måned, kvartal mod kvartal,
 *   år mod år). Har CVR kun et interval, gemmes intervallet – aldrig et opdigtet præcist tal.
 * - En adresseperiode tæller kun som flytning, når vej, husnummer eller postnummer er ændret i forhold til den forrige.
 */

type Periode = { periode?: { gyldigFra?: string | null; gyldigTil?: string | null } | null };
export type CvrAdresse = Periode & { vejnavn?: string | null; husnummerFra?: number | string | null; postnummer?: number | string | null };
type Maaling = { aar?: number | null; maaned?: number | null; kvartal?: number | null; antalAnsatte?: number | null; intervalKodeAntalAnsatte?: string | null };
export type CvrPenhedKilde = {
  livsforloeb?: Periode[] | null;
  beliggenhedsadresse?: CvrAdresse[] | null;
  aarsbeskaeftigelse?: Maaling[] | null;
  kvartalsbeskaeftigelse?: Maaling[] | null;
  maanedsbeskaeftigelse?: Maaling[] | null;
  erstMaanedsbeskaeftigelse?: Maaling[] | null;
};

export type AnsatteSerie = "maaned" | "kvartal" | "aar";

/** "ANTAL_10_19" -> {label "10-19", lo 10, hi 19}; åbne intervaller -> "1000+" */
export function parseIntervalKode(kode: string | null | undefined) {
  if (!kode) return null;
  const m = String(kode).match(/(\d+)\D+(\d+)/);
  if (!m) {
    const one = String(kode).match(/(\d+)/);
    if (!one) return null;
    const lo = parseInt(one[1] ?? "", 10);
    return { label: `${lo}+`, lo, hi: null as number | null };
  }
  const lo = parseInt(m[1] ?? "", 10);
  const hi = parseInt(m[2] ?? "", 10);
  if (hi >= 99999) return { label: `${lo}+`, lo, hi: null as number | null };
  return { label: lo === hi ? String(lo) : `${lo}-${hi}`, lo, hi };
}

const dato = (v: string | null | undefined): string | null => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** P-enhedens startdato: den tidligste start i livsforløbet. */
export function startdato(livsforloeb: Periode[] | null | undefined): string | null {
  const fra = (livsforloeb ?? []).map((l) => dato(l?.periode?.gyldigFra)).filter((d): d is string => !!d).sort();
  return fra[0] ?? null;
}

const adrNoegle = (a: CvrAdresse): string =>
  [String(a.vejnavn ?? "").trim().toLowerCase().replace(/\s+/g, " "), String(a.husnummerFra ?? "").trim(), String(a.postnummer ?? "").trim()].join("|");

/**
 * Dato for seneste reelle flytning, eller null. CVR opretter ofte en ny periode for samme adresse
 * (fx ved en teknisk opdatering); den tæller ikke. Bogstav, etage og dør er heller ikke en flytning.
 */
export function senesteFlytning(adresser: CvrAdresse[] | null | undefined): string | null {
  const liste = (adresser ?? [])
    .filter((a) => dato(a?.periode?.gyldigFra))
    .sort((a, b) => String(a.periode?.gyldigFra).localeCompare(String(b.periode?.gyldigFra)));
  let seneste: string | null = null;
  for (let i = 1; i < liste.length; i++) {
    const nu = liste[i];
    const foer = liste[i - 1];
    if (nu && foer && adrNoegle(nu) !== adrNoegle(foer)) seneste = dato(nu.periode?.gyldigFra);
  }
  return seneste;
}

type Kand = { key: string; periode: string; serie: AnsatteSerie; e: Maaling };
const to = (n: number | null | undefined) => String(n ?? 0).padStart(2, "0");

function kandidater(p: CvrPenhedKilde): Kand[] {
  const ud: Kand[] = [];
  for (const e of [...(p.maanedsbeskaeftigelse ?? []), ...(p.erstMaanedsbeskaeftigelse ?? [])])
    ud.push({ key: `${e.aar}-${to(e.maaned)}`, periode: `${e.aar}-${to(e.maaned)}`, serie: "maaned", e });
  for (const e of p.kvartalsbeskaeftigelse ?? []) ud.push({ key: `${e.aar}-${to((e.kvartal ?? 1) * 3)}`, periode: `${e.aar}-K${e.kvartal}`, serie: "kvartal", e });
  for (const e of p.aarsbeskaeftigelse ?? []) ud.push({ key: `${e.aar}-12`, periode: String(e.aar), serie: "aar", e });
  return ud;
}

export type Beskaeftigelse = {
  ansatte_interval: string | null;
  ansatte_praecis: number | null;
  ansatte_estimat: number | null;
  beskaeftigelse_periode: string | null;
  ansatte_serie: AnsatteSerie | null;
  ansatte_foer: number | null;
  ansatte_foer_interval: string | null;
  ansatte_foer_periode: string | null;
};

const TOM: Beskaeftigelse = {
  ansatte_interval: null, ansatte_praecis: null, ansatte_estimat: null, beskaeftigelse_periode: null,
  ansatte_serie: null, ansatte_foer: null, ansatte_foer_interval: null, ansatte_foer_periode: null,
};

/** Det nyeste tal (uændret regel) samt tallet ca. 12 måneder før fra samme serie. */
export function beskaeftigelse(p: CvrPenhedKilde | null | undefined): Beskaeftigelse {
  const alle = kandidater(p ?? {});
  if (!alle.length) return { ...TOM };
  alle.sort((a, b) => b.key.localeCompare(a.key));
  const nyeste = alle[0];
  if (!nyeste) return { ...TOM };
  const { e, periode, serie } = nyeste;
  const praecis = e.antalAnsatte != null ? Math.round(Number(e.antalAnsatte)) : null;
  const iv = parseIntervalKode(e.intervalKodeAntalAnsatte);
  let estimat: number | null = praecis;
  if (estimat == null && iv) estimat = iv.hi == null ? iv.lo : Math.round((iv.lo + iv.hi) / 2);

  // Samme serie, ét år tidligere. For måneder accepteres nabomåneden, hvis præcis samme måned mangler.
  const samme = alle.filter((k) => k.serie === serie);
  const aar = Number(e.aar) - 1;
  const find = (test: (m: Maaling) => boolean) => samme.find((k) => Number(k.e.aar) === aar && test(k.e));
  let foer: Kand | undefined;
  if (serie === "maaned") {
    const md = Number(e.maaned);
    foer = find((m) => Number(m.maaned) === md) ?? find((m) => Number(m.maaned) === md - 1) ?? find((m) => Number(m.maaned) === md + 1);
  } else if (serie === "kvartal") foer = find((m) => Number(m.kvartal) === Number(e.kvartal));
  else foer = find(() => true);
  const foerIv = foer ? parseIntervalKode(foer.e.intervalKodeAntalAnsatte) : null;

  return {
    ansatte_interval: iv?.label ?? null,
    ansatte_praecis: praecis,
    ansatte_estimat: estimat,
    beskaeftigelse_periode: periode,
    ansatte_serie: serie,
    ansatte_foer: foer && foer.e.antalAnsatte != null ? Math.round(Number(foer.e.antalAnsatte)) : null,
    ansatte_foer_interval: foerIv?.label ?? null,
    ansatte_foer_periode: foer?.periode ?? null,
  };
}
