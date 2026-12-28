import type { CompanyRow, LocationLite } from "./types";
import type { ListeItem } from "@/components/cvr-gruppe";

/**
 * Fritekstsøgning på Virksomheder. Ren logik uden klienter, så filtrering, tællere, rangering,
 * "Afdeling: …"-linjen og massevalg bruger præcis de samme regler og kan afprøves samlet.
 *
 * Felterne normaliseres ÉN gang (indekserKonto), når data er hentet – aldrig ved hvert tastetryk.
 */

/** Små bogstaver, å = aa, æ = ae, ø = oe, accenter væk, og "&" læses som "og". */
export function normTekst(v: string | null | undefined): string {
  return (v ?? "")
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "oe")
    .replace(/å/g, "aa")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " og ");
}

const IKKE_ORD = /[^\p{L}\p{N}]+/u;
/** Selskabsformer, som de skrives med tegn eller som entydige forkortelser. "as" uden skråstreg er et almindeligt ord. */
const SELSKABSFORM = /^(a\/s|a\.s\.?|aps|i\/s|k\/s|p\/s|g\/s|ivs|a\.?m\.?b\.?a\.?|s\.?m\.?b\.?a\.?|f\.?m\.?b\.?a\.?)$/;

/** De rå, mellemrum-adskilte ord i søgeteksten (bruges til talfelter). */
export function soegeord(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
}

/**
 * Alle ord, et felt kan findes på: både den adskilte form ("g", "s", "v" / "luk", "dsv")
 * og den sammenskrevne ("gsv", "lukdsv"), så punktum, skråstreg, bindestreg, komma og apostrof ikke er afgørende.
 */
export function feltOrd(v: string | null | undefined): string[] {
  const ud = new Set<string>();
  const alle: string[] = [];
  for (const stykke of normTekst(v).split(/\s+/u)) {
    const dele = stykke.split(IKKE_ORD).filter(Boolean);
    for (const d of dele) {
      ud.add(d);
      alle.push(d);
    }
    if (dele.length > 1) ud.add(dele.join(""));
  }
  // Enkeltbogstaver efter hinanden ("C F Møller", "B & O") kan også findes sammenskrevet.
  let loeb = "";
  let antal = 0;
  const afslut = () => {
    if (antal > 1) ud.add(loeb);
    loeb = "";
    antal = 0;
  };
  for (const d of alle) {
    if (d.length === 1) {
      loeb += d;
      antal++;
    } else if (d !== "og" || antal === 0) afslut();
  }
  afslut();
  return [...ud];
}

/** Navnet i to sammenlignelige former uden selskabsform og "og": sammenskrevet ("gsv materiel") og adskilt ("g s v materiel"). */
function kanon(v: string | null | undefined): { saml: string; sep: string } {
  const saml: string[] = [];
  const sep: string[] = [];
  for (const stykke of normTekst(v).split(/\s+/u)) {
    if (!stykke || stykke === "og" || SELSKABSFORM.test(stykke)) continue;
    const dele = stykke.split(IKKE_ORD).filter(Boolean);
    if (!dele.length) continue;
    saml.push(dele.join(""));
    sep.push(...dele);
  }
  return { saml: saml.join(" "), sep: sep.join(" ") };
}

export type SoegeOrd = {
  /** Ordet som skrevet (små bogstaver) – til talfelter, der matcher på delstreng. */
  raa: string;
  /** Sammenskrevet form uden tegn: "g.s.v." → "gsv". */
  samlet: string;
  /** Adskilt form: "g.s.v." → ["g", "s", "v"]. */
  dele: string[];
};

export type Soegning = {
  ord: SoegeOrd[];
  /** Alle cifre i hele søgeteksten – til telefon. */
  cifre: string;
  saml: string;
  sep: string;
  /** Et enkelt ord af rene cifre – kan være et præcist kundenr., leveringsnr. eller CVR. */
  tal: string | null;
};

/** Tolker søgeteksten én gang pr. søgning. "og"/"&" og selskabsformer er ikke et krav, når der også er andre ord. */
export function tolkSoegning(query: string): Soegning {
  const raa = query.trim().toLowerCase().replace(/&/g, " & ").split(/\s+/u).filter(Boolean);
  const alle: (SoegeOrd & { fyld: boolean })[] = [];
  for (const r of raa) {
    const dele = normTekst(r === "&" ? "og" : r).split(IKKE_ORD).filter(Boolean);
    if (!dele.length) continue;
    alle.push({ raa: r, samlet: dele.join(""), dele, fyld: r === "&" || r === "og" || SELSKABSFORM.test(r) });
  }
  const rigtige = alle.filter((o) => !o.fyld);
  const ord = (rigtige.length ? rigtige : alle).map(({ raa, samlet, dele }) => ({ raa, samlet, dele }));
  return {
    ord,
    cifre: query.replace(/\D/g, ""),
    saml: ord.map((o) => o.samlet).join(" "),
    sep: ord.flatMap((o) => o.dele).join(" "),
    tal: ord.length === 1 && /^\d+$/.test(ord[0]!.raa) ? ord[0]!.raa : null,
  };
}

const starter = (ord: readonly string[], o: SoegeOrd) =>
  ord.some((x) => x.startsWith(o.samlet)) || (o.dele.length > 1 && o.dele.every((d) => ord.some((x) => x.startsWith(d))));
/** Midt i et ord: kun for navnefelter og kun for ord på mindst 3 tegn. */
const midtI = (ord: readonly string[], o: SoegeOrd) => o.samlet.length >= 3 && ord.some((x) => x.includes(o.samlet));
const iTal = (tal: readonly string[], o: SoegeOrd) => tal.some((t) => t.includes(o.raa));

/** Ordstart i et tekstfelt (adresse, by): aldrig midt i et ord. */
export function tekstMatcherOrd(value: string | null | undefined, word: string): boolean {
  const s = tolkSoegning(word).ord[0];
  return !!s && starter(feltOrd(value), s);
}

/** Navnefelter (kontonavn, CVR-navn, P-enhedsnavn): ordstart, eller midt i et ord for ord på mindst 3 tegn. */
export function navnMatcherOrd(value: string | null | undefined, word: string): boolean {
  const s = tolkSoegning(word).ord[0];
  if (!s) return false;
  const ord = feltOrd(value);
  return starter(ord, s) || midtI(ord, s);
}

const lille = (v: string | null | undefined) => (v ?? "").toLowerCase();

export type LokIndeks = { navn: string[]; adr: string[]; tal: string[] };
export function indekserLokation(l: LocationLite): LokIndeks {
  return {
    navn: (l.penhed_navne ?? []).flatMap(feltOrd),
    adr: [...feltOrd(l.address), ...feltOrd(l.city)],
    tal: [l.zip, l.visma_delivery_no, ...(l.p_numre ?? [])].map(lille).filter(Boolean),
  };
}
const lokMatcherOrd = (l: LokIndeks, o: SoegeOrd) => starter(l.navn, o) || midtI(l.navn, o) || starter(l.adr, o) || iTal(l.tal, o);

export type KontoIndeks = {
  navn: string[];
  navnKanon: { saml: string; sep: string }[];
  adr: string[];
  by: string[];
  tal: string[];
  /** Kundenr., leveringsnr. og CVR – til præcist talmatch. */
  numre: string[];
  telefon: string;
  lok: LokIndeks[];
};

type KontoFelter = Pick<CompanyRow, "name" | "cvr" | "address" | "city" | "zip" | "visma_id" | "visma_delivery_id"> & { phone?: string | null };

/** Normaliserer en kontos søgbare felter én gang. */
export function indekserKonto(r: KontoFelter, locations: LocationLite[], cvrNavn: string | null | undefined): KontoIndeks {
  const navne = [r.name, cvrNavn].filter((n): n is string => !!n && !!n.trim());
  const by = feltOrd(r.city);
  return {
    navn: navne.flatMap(feltOrd),
    navnKanon: navne.map(kanon),
    adr: [...feltOrd(r.address), ...by],
    by,
    tal: [r.zip, r.cvr, r.visma_id, r.visma_delivery_id].map(lille).filter(Boolean),
    numre: [r.visma_id, r.visma_delivery_id, (r.cvr ?? "").replace(/\D/g, ""), ...locations.map((l) => l.visma_delivery_no)]
      .map((v) => (v ?? "").trim())
      .filter(Boolean),
    telefon: (r.phone ?? "").replace(/\D/g, ""),
    lok: locations.map(indekserLokation),
  };
}

/**
 * Rang for et match – lavere er bedre – eller null, når kontoen ikke matcher:
 * 1 præcist navn eller præcist kundenr./leveringsnr./CVR, 2 navnet starter med søgeteksten,
 * 3 alle ord ved ordstart i navnet, 4 match midt i ord i navnet, 5 match via adresse, by, tal, telefon eller afdeling.
 */
export function matchKonto(ix: KontoIndeks, s: Soegning): 1 | 2 | 3 | 4 | 5 | null {
  if (!s.ord.length) return 5;
  if (s.tal && ix.numre.includes(s.tal)) return 1;
  let rang: 3 | 4 | 5 = 3;
  let alle = true;
  for (const o of s.ord) {
    if (starter(ix.navn, o)) continue;
    if (midtI(ix.navn, o)) {
      if (rang < 4) rang = 4;
      continue;
    }
    if (starter(ix.adr, o) || iTal(ix.tal, o) || ix.lok.some((l) => lokMatcherOrd(l, o))) {
      rang = 5;
      continue;
    }
    alle = false;
    break;
  }
  if (!alle) return s.cifre.length >= 4 && ix.telefon.includes(s.cifre) ? 5 : null;
  if (rang === 3) {
    for (const n of ix.navnKanon) {
      if (n.saml === s.saml || n.sep === s.sep || n.saml === s.sep || n.sep === s.saml) return 1;
    }
    for (const n of ix.navnKanon) {
      if (n.saml.startsWith(s.saml) || n.sep.startsWith(s.sep) || n.saml.startsWith(s.sep) || n.sep.startsWith(s.saml)) return 2;
    }
  }
  return rang;
}

export function lokationMatcherOrd(l: LocationLite, word: string): boolean {
  const s = tolkSoegning(word).ord[0];
  return !!s && lokMatcherOrd(indekserLokation(l), s);
}

/** Matcher lokationen alle ord i søgeteksten? */
export function lokationMatcher(l: LocationLite, rawQuery: string): boolean {
  const s = tolkSoegning(rawQuery);
  const ix = indekserLokation(l);
  return s.ord.length > 0 && s.ord.every((o) => lokMatcherOrd(ix, o));
}

/**
 * Den lokation, der forklarer et hit ("Afdeling: …"): helst én, der matcher alle ord, ellers den, der matcher flest.
 * Returnerer også det P-enhedsnavn, der matchede, efter de samme regler som selve søgningen.
 */
export function lokationHit(locations: LocationLite[], rawQuery: string): { lokation: LocationLite; penhed: string | null } | null {
  const s = tolkSoegning(rawQuery);
  if (!s.ord.length) return null;
  let bedst: LocationLite | null = null;
  let flest = 0;
  for (const l of locations) {
    const ix = indekserLokation(l);
    const antal = s.ord.filter((o) => lokMatcherOrd(ix, o)).length;
    if (antal > flest) {
      flest = antal;
      bedst = l;
      if (antal === s.ord.length) break;
    }
  }
  if (!bedst) return null;
  const penhed = (bedst.penhed_navne ?? []).find((n) => {
    const ord = feltOrd(n);
    return s.ord.some((o) => starter(ord, o) || midtI(ord, o));
  });
  return { lokation: bedst, penhed: penhed ?? null };
}

export function companyMatcher(r: KontoFelter, locations: LocationLite[], cvrName: string | null | undefined, query: string): boolean {
  return matchKonto(indekserKonto(r, locations, cvrName), tolkSoegning(query)) !== null;
}

/** Ved lige gode match: aktive kunder først, derefter servicekunder, sovende, nye emner og tidligere kunder. */
const SOEGE_STATUSRANG: Record<string, number> = { aktiv_kunde: 1, servicekunde: 2, sovende_kunde: 3, nyt_emne: 4, tidligere_kunde: 5 };
export const soegeStatusRang = (t: string | null | undefined) => SOEGE_STATUSRANG[t ?? ""] ?? 9;

/**
 * Sortering under søgning: bedste match først, så status, så alfabetisk.
 * En CVR-gruppe får rang efter sin bedste matchende konto.
 */
export function sorterEfterMatch(items: ListeItem[], rang: ReadonlyMap<string, number>, navn: (it: ListeItem) => string): ListeItem[] {
  const noegle = (it: ListeItem): [number, number] => {
    let bedst: [number, number] = [9, 9];
    for (const k of matchendeKonti(it)) {
      const n: [number, number] = [rang.get(k.id) ?? 9, soegeStatusRang(k.customer_type)];
      if (n[0] < bedst[0] || (n[0] === bedst[0] && n[1] < bedst[1])) bedst = n;
    }
    return bedst;
  };
  return items
    .map((it) => ({ it, n: noegle(it), navn: navn(it) }))
    .sort((a, b) => a.n[0] - b.n[0] || a.n[1] - b.n[1] || a.navn.localeCompare(b.navn, "da"))
    .map((x) => x.it);
}

/** Tilladte stavefejl: ingen for korte ord eller rene tal, 1 for 4–7 tegn, 2 fra 8 tegn. */
export function tilladteFejl(ord: string): number {
  if (/^\d+$/.test(ord) || ord.length < 4) return 0;
  return ord.length >= 8 ? 2 : 1;
}

/** Redigeringsafstand (med ombytning af nabotegn) fra søgeordet til begyndelsen af feltordet. Infinity, når den er over grænsen. */
export function afstandTilOrdstart(soegt: string, ord: string, graense: number): number {
  if (graense === 0) return ord.startsWith(soegt) ? 0 : Infinity;
  if (ord.length < soegt.length - graense) return Infinity;
  const w = ord.slice(0, soegt.length + graense);
  let forForrige: number[] = [];
  let forrige = Array.from({ length: w.length + 1 }, (_, j) => j);
  for (let i = 1; i <= soegt.length; i++) {
    const nu = [i];
    let mindst = i;
    for (let j = 1; j <= w.length; j++) {
      const ens = soegt[i - 1] === w[j - 1];
      let v = Math.min(forrige[j]! + 1, nu[j - 1]! + 1, forrige[j - 1]! + (ens ? 0 : 1));
      if (i > 1 && j > 1 && soegt[i - 1] === w[j - 2] && soegt[i - 2] === w[j - 1]) v = Math.min(v, forForrige[j - 2]! + 1);
      nu.push(v);
      if (v < mindst) mindst = v;
    }
    if (mindst > graense) return Infinity;
    forForrige = forrige;
    forrige = nu;
  }
  let bedst = Infinity;
  for (let j = Math.max(0, soegt.length - graense); j <= w.length; j++) if (forrige[j]! < bedst) bedst = forrige[j]!;
  return bedst <= graense ? bedst : Infinity;
}

export type Forslagskandidat = { id: string; navn: string; status: string; ix: KontoIndeks };

/**
 * "Mente du …": de nærmeste virksomheder ud fra navn (og by, når der er skrevet flere ord).
 * Beregnes kun, når søgningen giver 0–2 hits. Forslagene er aldrig en del af resultatet.
 */
export function stavefejlsforslag<T extends Forslagskandidat>(s: Soegning, kandidater: Iterable<T>, udelad: ReadonlySet<string>, max = 5): T[] {
  if (!s.ord.length || s.ord.every((o) => tilladteFejl(o.samlet) === 0)) return [];
  const fundne: { k: T; afstand: number }[] = [];
  for (const k of kandidater) {
    if (udelad.has(k.id)) continue;
    let sum = 0;
    let iNavn = 0;
    let ok = true;
    for (const o of s.ord) {
      const graense = tilladteFejl(o.samlet);
      let d = Infinity;
      for (const x of k.ix.navn) {
        const a = afstandTilOrdstart(o.samlet, x, graense);
        if (a < d) d = a;
        if (d === 0) break;
      }
      if (d !== Infinity) iNavn++;
      else if (s.ord.length > 1) {
        for (const x of k.ix.by) {
          const a = afstandTilOrdstart(o.samlet, x, graense);
          if (a < d) d = a;
        }
      }
      if (d === Infinity) {
        ok = false;
        break;
      }
      sum += d;
    }
    if (ok && iNavn > 0) fundne.push({ k, afstand: sum });
  }
  fundne.sort((a, b) => a.afstand - b.afstand || soegeStatusRang(a.k.status) - soegeStatusRang(b.k.status) || a.k.navn.localeCompare(b.k.navn, "da"));
  // Flere konti med samme navn foreslås kun én gang (den bedste først), så der bliver plads til fem forskellige virksomheder.
  const set = new Set<string>();
  const ud: T[] = [];
  for (const { k } of fundne) {
    const n = normTekst(k.navn).trim();
    if (set.has(n)) continue;
    set.add(n);
    ud.push(k);
    if (ud.length >= max) break;
  }
  return ud;
}

export function matchendeKonti(it: ListeItem): CompanyRow[] {
  if (it.kind === "en") return [it.row];
  return it.tvungen ? it.konti.filter((k) => it.hits.has(k.id)) : it.konti;
}

export function antalMatchendeKonti(items: ListeItem[]): number {
  return items.reduce((sum, it) => sum + matchendeKonti(it).length, 0);
}
