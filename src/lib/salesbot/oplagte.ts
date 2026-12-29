import { advarsler, ansatteTekst, fastFrafald, reklame, relevans, type Afvisning, type AfvisAarsag, type Brancheregel, type Kandidat, type Reklame } from "./emner";
import { aeldreKilde, AELDRE_KILDE_TEKST, danskDag, grundTekst, samlEmner, type Klasse, type Signal } from "./signaler";

/**
 * Den løbende liste "Oplagte emner": signaler (hvem er klar) gennem filteret (hvem er relevant).
 * Ingen lofter, ingen trin, ingen "næste i rækken" – alle nye A-emner vises, nyeste først; B-emner står under "Næsten".
 */

export type Beslutning = { p: string; cvr: string; status: "godkendt" | "afvist"; aarsag: AfvisAarsag | null; at: string };

export type OplagtEmne = {
  p: string;
  cvr: string;
  navn: string;
  adresse: string | null;
  postnr: string | null;
  by: string | null;
  distrikt_id: string;
  distrikt_navn: string | null;
  /** Distriktets sælger – men kun når vedkommende er aktiv. Ellers skal administratoren vælge en modtager. */
  saelger_id: string | null;
  saelger_navn: string | null;
  saelger_aktiv: boolean;
  ansatte_tekst: string;
  klasse: Klasse;
  /** Grunden til at ringe, i én almindelig sætning. */
  grund: string;
  kilde_url: string | null;
  kilde_dato: string | null;
  nyeste: string;
  maerker: string[];
  advarsler: string[];
  reklame: Reklame;
  /** Navnet på bureauets ringeliste, når emnet står dér. */
  ringeliste: string | null;
  signal_ids: string[];
  /** Tidligere kunde: står kun på listen, fordi grunden er stærk. Vises tydeligt med datoen for seneste køb. */
  tidligere_kunde: boolean;
  seneste_koeb: string | null;
};

/** Mærket på en tidligere kunde, ens på adminsiden og hos sælgeren. */
export const tidligereKundeTekst = (senesteKoeb: string | null | undefined): string =>
  senesteKoeb && /^\d{4}-\d{2}-\d{2}/.test(senesteKoeb) ? `Tidligere kunde · seneste køb ${danskDag(senesteKoeb)}` : "Tidligere kunde · seneste køb ukendt";

export type OplagteListe = { a: OplagtEmne[]; b: OplagtEmne[]; frafald: Record<string, number> };

/** Et distrikts sælger – bruges, når et signal kender den NYE adresse, og distriktet derfor følger den. */
export type DistriktInfo = { navn: string | null; saelger: string | null; saelger_navn: string | null; saelger_aktiv: boolean };

/** Distriktet følger den nye adresse, hvis et signal kender den (sat af koden ved koblingen), ellers den nuværende. */
export function nytDistrikt(signaler: Signal[]): string | null {
  for (const s of signaler) if (typeof s.data?.["distrikt_id"] === "string" && s.data["distrikt_id"]) return s.data["distrikt_id"] as string;
  return null;
}

export function bygOplagte(i: { signaler: Signal[]; penheder: Kandidat[]; regler: Brancheregel[]; beslutninger: Beslutning[]; idag: string; distrikter?: Record<string, DistriktInfo> }): OplagteListe {
  const prP = new Map(i.penheder.map((k) => [k.p, k]));
  const prCvr = new Map<string, Kandidat[]>();
  for (const k of i.penheder) prCvr.set(k.cvr, [...(prCvr.get(k.cvr) ?? []), k]);
  const afvisninger: Afvisning[] = i.beslutninger.filter((b) => b.status === "afvist").map((b) => ({ p: b.p, cvr: b.cvr, aarsag: b.aarsag, at: b.at }));
  const frafald: Record<string, number> = {};
  const tael = (a: string) => { frafald[a] = (frafald[a] ?? 0) + 1; };
  const ud: OplagteListe = { a: [], b: [], frafald };
  const brugt = new Set<string>();

  for (const e of samlEmner(i.signaler, i.idag)) {
    // Kender signalet kun CVR-nummeret, bruges virksomhedens største adresse, der ikke falder fra i databasen.
    const k0 = e.p
      ? prP.get(e.p)
      : [...(prCvr.get(e.cvr) ?? [])].sort((x, y) => Number(!!fastFrafald(x)) - Number(!!fastFrafald(y)) || (y.ansatte ?? -1) - (x.ansatte ?? -1) || x.p.localeCompare(y.p))[0];
    if (!k0) { tael("ikke_fundet"); continue; }
    const nyt = nytDistrikt(e.signaler);
    const d = nyt && nyt !== k0.distrikt_id ? i.distrikter?.[nyt] : undefined;
    const k: Kandidat = d ? { ...k0, distrikt_id: nyt, distrikt_navn: d.navn, saelger: d.saelger, saelger_navn: d.saelger_navn, saelger_aktiv: d.saelger_aktiv } : k0;
    if (brugt.has(k.p)) continue;
    // Allerede godkendt eller fjernet som støj: vises først igen, når der er kommet et nyt signal siden.
    const seneste = i.beslutninger.filter((b) => b.p === k.p && (b.status === "godkendt" || b.aarsag === "stoej")).map((b) => b.at).sort().at(-1);
    if (seneste && !(e.nyeste > seneste)) continue;
    const r = relevans(k, i.regler, afvisninger, { idag: i.idag, harSignal: true, staerkt: e.staerk });
    if (!r.relevant) { tael(r.aarsag); continue; }
    brugt.add(k.p);
    const aeldre = e.signaler.length > 0 && e.signaler.every((s) => aeldreKilde(s, i.idag));
    const foerste = e.signaler[0];
    const aktiv = !!k.saelger && k.saelger_aktiv === true;
    const emne: OplagtEmne = {
      p: k.p, cvr: k.cvr, navn: k.navn, adresse: k.adresse, postnr: k.postnr, by: k.by,
      distrikt_id: k.distrikt_id ?? "", distrikt_navn: k.distrikt_navn ?? null,
      saelger_id: aktiv ? k.saelger : null, saelger_navn: k.saelger_navn ?? null, saelger_aktiv: aktiv,
      ansatte_tekst: ansatteTekst(k), klasse: e.klasse, grund: `${grundTekst(e.signaler)}${aeldre ? ` ${AELDRE_KILDE_TEKST}.` : ""}`,
      kilde_url: foerste?.kilde_url ?? null, kilde_dato: foerste?.kilde_dato ?? null, nyeste: e.nyeste,
      maerker: [...r.maerker, ...(e.signaler.some((s) => s.type === "vaekst" && s.data?.["cvr_tjekket"] === false) ? ["Vækst ikke tjekket mod virksomhedens øvrige adresser"] : [])],
      advarsler: advarsler(k), reklame: reklame(k), ringeliste: k.ringeliste, signal_ids: e.signaler.map((s) => s.id),
      tidligere_kunde: k.tidligere === true, seneste_koeb: k.tidligere === true ? (k.seneste_koeb ?? null) : null,
    };
    (e.klasse === "A" ? ud.a : ud.b).push(emne);
  }
  return ud;
}

/**
 * Hvem får emnet? Den valgte modtager, ellers distriktets sælger – men aldrig en deaktiveret bruger.
 * Er sælgeren deaktiveret, eller har distriktet ingen, SKAL der vælges en aktiv modtager.
 */
export function modtagerFor(e: Pick<OplagtEmne, "saelger_id" | "saelger_aktiv">, valgt: string | null | undefined, aktive: ReadonlySet<string>): { id: string } | { fejl: string } {
  if (valgt) return aktive.has(valgt) ? { id: valgt } : { fejl: "den valgte modtager er ikke en aktiv bruger" };
  if (e.saelger_id && e.saelger_aktiv && aktive.has(e.saelger_id)) return { id: e.saelger_id };
  return { fejl: "distriktet har ingen aktiv sælger – vælg en modtager" };
}
