/**
 * Signaler = grunde til at ringe. De kommer fra CVR (beregnet her i koden) eller fra nyheder (agent 1B).
 * Styrken beregnes ALTID her og gemmes aldrig: en model må levere type, dato og kilde, men aldrig styrken.
 *
 * Stærkt ("handl nu"): flytning, nyt domicil, ombygning, ny afdeling eller sammenlægning med indflytning inden for
 *         de næste 9 måneder (indstilling). For en periode gælder periodens start; kun et årstal regnes som 1. juli.
 * Senere: samme som stærkt, men længere ude.
 * Middel: kommende ændring af stedet uden kendt tidspunkt, stærk vækst, ny ansvarlig, opkøb/fusion, eller
 *         flyttet/åbnet inden for de seneste 2 måneder.
 * Intet:  flyttet for mere end 2 måneder siden, størrelse alene, jubilæum, pris, regnskab, støj og for gamle kilder.
 * A = ét stærkt eller to FORSKELLIGE slags middel. B = ét middel.
 */

export type SignalKilde = "nyhed" | "cvr";
export type Signal = {
  id: string;
  company_id?: string | null;
  cvr: string | null;
  p_nummer: string | null;
  navn?: string | null;
  type: string;
  /** Hvornår det sker eller skete. Kan være ukendt. */
  haendelse_dato: string | null;
  /** true = ikke sket endnu, false = sket, null = ukendt. En dato går altid forud. */
  planlagt: boolean | null;
  kilde: SignalKilde;
  kilde_url: string | null;
  kilde_dato: string | null;
  tekst: string;
  data?: Record<string, unknown> | null;
  vurdering: "god" | "stoej";
  oprettet_at: string;
  /** Kun fund om nuværende kunder: "besked" = sælgeren har fået besked, "fjernet" = fjernet fra Kunder på vej. */
  behandling?: string | null;
};
/** Fundet er fjernet eller frafaldet (fx allerede sket, dublet): det må aldrig indgå i et emne eller afleveres. */
export const erFjernet = (s: Pick<Signal, "behandling" | "data">): boolean => s.behandling === "fjernet" || !!s.data?.["frafald"];
/** "senere" = en kommende ændring af stedet, som ligger mere end 12 måneder ude: gemmes under "Kommer senere". */
export type Styrke = "staerk" | "middel" | "intet" | "senere";
export type Klasse = "A" | "B";
export type EmneKlasse = Klasse | "senere";

/** Alt, der handler om stedet, er én slags: en flytning fra en nyhed og samme flytning fra CVR tæller én gang. */
export const STED_TYPER = ["flytning", "nyt_domicil", "ombygning", "ny_afdeling", "sammenlaegning"];
const BYGGERI = ["nyt_domicil", "ombygning"];
const MIDDEL_TYPER = ["ny_ansvarlig", "opkoeb"];
export const VAEKST_PCT = 30;
export const VAEKST_ANTAL = 10;

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export function maanederFoer(idag: string, n: number): string {
  const d = new Date(`${idag}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return ymd(d);
}

export function maanederEfter(idag: string, n: number): string {
  return maanederFoer(idag, -n);
}

/** Stærk vækst: mindst 30 % OG mindst 10 flere ansatte. */
export function erVaekst(fra: number | null | undefined, til: number | null | undefined): boolean {
  if (fra == null || til == null || !(fra > 0)) return false;
  return til - fra >= VAEKST_ANTAL && til * 100 >= fra * (100 + VAEKST_PCT);
}

export const signalGruppe = (type: string): string => (STED_TYPER.includes(type) ? "sted" : type);

/** Kilden har ingen dato; styrkeloftet gælder ikke sikre, kontrollerede stedsfund med kendt fremtidigt tidspunkt. */
export const udenKildedato = (s: Pick<Signal, "kilde_dato">): boolean => !s.kilde_dato;

/**
 * En periode, når kilden ikke nævner en præcis dato: "2027" (hele året), "2027-03" (måneden), "2028-K1" (kvartalet),
 * "2027-H1" (halvåret), "2027-MEDIO" (midt på året), "2027-ULTIMO" (slutningen af året: december), "2027-SOMMER" (juni–august) eller "2027-VINTER" (december–februar).
 * Alt andet er ikke en periode.
 */
export function periodeGraenser(v: unknown): { start: string; slut: string } | null {
  const m = typeof v === "string" ? v.trim().match(/^(20\d{2})(?:-(0[1-9]|1[0-2])|-[Kk]([1-4])|-[Hh]([12])|-(MEDIO|medio|ULTIMO|ultimo)|-(SOMMER|sommer|VINTER|vinter))?$/) : null;
  if (!m) return null;
  const aar = Number(m[1]);
  // "VINTER" = december til og med februar året efter; "SOMMER" = juni til og med august.
  if (m[6]?.toUpperCase() === "VINTER") return { start: ymd(new Date(Date.UTC(aar, 11, 1))), slut: ymd(new Date(Date.UTC(aar + 1, 2, 0))) };
  // "MEDIO" = midt på året: 2. til 3. kvartal. "ULTIMO" = slutningen af året: 1.–31. december.
  const [fra, til] = m[2] ? [Number(m[2]), Number(m[2])] : m[3] ? [Number(m[3]) * 3 - 2, Number(m[3]) * 3] : m[4] ? [Number(m[4]) * 6 - 5, Number(m[4]) * 6] : m[5] ? (m[5].toUpperCase() === "ULTIMO" ? [12, 12] : [4, 9]) : m[6] ? [6, 8] : [1, 12];
  return { start: ymd(new Date(Date.UTC(aar, fra - 1, 1))), slut: ymd(new Date(Date.UTC(aar, til, 0))) };
}
export const periodeSlut = (v: unknown): string | null => periodeGraenser(v)?.slut ?? null;
export const periodeStart = (v: unknown): string | null => periodeGraenser(v)?.start ?? null;

/** Ord for en del af året → perioden: primo/begyndelsen = K1, foråret = K2, medio = K2–K3, efteråret/årsskiftet = K4, ultimo/slutningen/udgangen af året = december. */
const AARSDELE: [RegExp, string][] = [
  // De mest præcise udtryk først: "begyndelsen af sommeren" er juni, ikke 1. kvartal.
  [/\b(tidlig sommer|tidligt på sommeren|begyndelsen af sommeren|starten af sommeren|forsommeren)\b/, "06"],
  [/\b(omkring jul|til jul|inden jul|før jul|julen|juletid)\b/, "12"],
  [/\b(sommeren|sommer)\b/, "SOMMER"],
  [/\b(primo|begyndelsen af|starten af|først på året|tidligt i)\b/, "K1"], [/\b(foråret|forår)\b/, "K2"], [/\b(medio|midten af)\b/, "MEDIO"],
  [/\b(ultimo|slutningen af|slut|udgangen af|sidst på året)\b/, "ULTIMO"], [/\b(efteråret|efterår|årsskiftet)\b/, "K4"],
  [/\b(første|1\.) halv(år|del)/, "H1"], [/\b(andet|anden|2\.) halv(år|del)/, "H2"],
  [/\b(første|1\.) kvartal/, "K1"], [/\b(andet|2\.) kvartal/, "K2"], [/\b(tredje|3\.) kvartal/, "K3"], [/\b(fjerde|4\.) kvartal/, "K4"],
];
/**
 * Er perioden kun et årstal, men sætningen fra kilden siger hvilken del af året ("i slutningen af 2027"), bruges den del.
 * Ordet skal stå lige før netop det årstal; ellers er perioden uændret. Et gemt 4. kvartal, hvor sætningen selv siger
 * slutningen/ultimo/udgangen af netop det år, regnes som slutningen af året (december) – de gemte data rettes ikke.
 */
const ULTIMO_FOER = /(?<![a-zæøå])(?:ultimo|slutningen af|udgangen af|sidst på|slut)\s+(?:året\s+)?$/;
export function forfinPeriode(periode: unknown, tekst: unknown): string | null {
  const p = typeof periode === "string" && periodeGraenser(periode) ? periode.trim().toUpperCase() : null;
  if (!p || typeof tekst !== "string") return p;
  const t = tekst.toLowerCase();
  if (/^\d{4}-K4$/.test(p)) {
    const aar = p.slice(0, 4);
    for (let j = t.indexOf(aar); j >= 0; j = t.indexOf(aar, j + 1)) if (ULTIMO_FOER.test(t.slice(Math.max(0, j - 30), j))) return `${aar}-ULTIMO`;
    return p;
  }
  if (p.length !== 4) return p;
  const i = t.indexOf(p);
  if (i < 0) return p;
  const foer = t.slice(Math.max(0, i - 40), i);
  for (const [r, del] of AARSDELE) if (r.test(foer)) return `${p}-${del}`;
  return p;
}
type Tid = Pick<Signal, "haendelse_dato" | "data"> & Partial<Pick<Signal, "tekst">>;
/** Perioden, som koden regner med: den oplyste, forfinet med sætningen fra kilden, når perioden kun er et årstal. */
export const signalPeriode = (s: Tid): string | null => forfinPeriode(s.data?.["periode"], s.tekst);
/** Hvornår det sker ifølge kilden: den præcise dato, ellers slutningen af den oplyste periode (er det sket endnu?). */
const oplystDato = (s: Tid): string | null => s.haendelse_dato ?? periodeSlut(signalPeriode(s));
/** … og tidspunktet, der afgør, om der skal handles nu: periodens start – men kun et årstal regnes som 1. juli. */
export const oplystStart = (s: Tid): string | null => {
  if (s.haendelse_dato) return s.haendelse_dato;
  const p = signalPeriode(s);
  return p && p.length === 4 ? `${p}-07-01` : periodeStart(p);
};

const MD = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
/** Det forventede tidspunkt i almindelige ord: "1. marts 2027", "marts 2027", "4. kvartal 2027", "1. halvår 2027" eller "2027". */
export function tidspunktTekst(s: Tid): string | null {
  if (s.haendelse_dato) return `${Number(s.haendelse_dato.slice(8, 10))}. ${MD[Number(s.haendelse_dato.slice(5, 7)) - 1] ?? ""} ${s.haendelse_dato.slice(0, 4)}`;
  const p = signalPeriode(s) ?? "";
  if (!periodeGraenser(p)) return null;
  const aar = p.slice(0, 4);
  if (p.length === 4) return aar;
  if (p.endsWith("MEDIO")) return `midt i ${aar}`;
  if (p.endsWith("ULTIMO")) return `slutningen af ${aar}`;
  if (p.endsWith("SOMMER")) return `sommeren ${aar}`;
  if (p.endsWith("VINTER")) return `vinteren ${aar}/${String(Number(aar) + 1).slice(2)}`;
  if (p[5] === "K") return `${p[6]}. kvartal ${aar}`;
  if (p[5] === "H") return `${p[6]}. halvår ${aar}`;
  return `${MD[Number(p.slice(5, 7)) - 1] ?? ""} ${aar}`;
}

/**
 * Oversætter tidspunktet, som kilden skriver det, til en dato eller en periode – i ren kode. Årstider, højtider og løse
 * udtryk regnes fra kildens dato, når året ikke står der: "tidlig sommer 2027" = juni 2027, "omkring jul 2027" =
 * december 2027, "ultimo 2027"/"slutningen af 2027" = slutningen af 2027 (december), "til jul næste år" = december året efter kildens dato.
 * Forår = 2. kvartal og efterår = 4. kvartal (tidligt/sent giver måneden). Kan udtrykket ikke læses, er svaret null.
 */
export function tolkTidspunkt(udtryk: unknown, basis: string): { dato: string } | { periode: string } | null {
  if (typeof udtryk !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(basis)) return null;
  const t = udtryk.toLowerCase().replace(/\s+/g, " ").trim();
  if (t.length < 3) return null;
  const ord = (liste: string) => new RegExp(`(?<![a-zæøå0-9])(?:${liste})(?![a-zæøå0-9])`);
  const to = (n: number) => String(n).padStart(2, "0");
  const gyldig = (y: number, md: number, d: number): string | null => {
    const x = new Date(Date.UTC(y, md - 1, d));
    return md >= 1 && md <= 12 && d >= 1 && x.getUTCMonth() === md - 1 ? `${y}-${to(md)}-${to(d)}` : null;
  };
  // 1) En præcis dato.
  let m = t.match(new RegExp(`(?<!\\d)(\\d{1,2})\\.? (${MD.join("|")}) (20\\d{2})(?!\\d)`));
  if (m) { const d = gyldig(Number(m[3]), MD.indexOf(m[2] ?? "") + 1, Number(m[1])); if (d) return { dato: d }; }
  m = t.match(/(?<!\d)(\d{1,2})[./](\d{1,2})[./-](20\d{2})(?!\d)/);
  if (m) { const d = gyldig(Number(m[3]), Number(m[2]), Number(m[1])); if (d) return { dato: d }; }
  m = t.match(/(?<!\d)(20\d{2})-(\d{2})-(\d{2})(?!\d)/);
  if (m) { const d = gyldig(Number(m[1]), Number(m[2]), Number(m[3])); if (d) return { dato: d }; }
  // 2) Året: det oplyste ("2027", "2027/28"), "næste år" – ellers den førstkommende gang efter kildens dato.
  const aarM = t.match(/(?<!\d)(20\d{2})(?:\s?[/–-]\s?(?:20)?(\d{2}))?(?!\d)/);
  const basisAar = Number(basis.slice(0, 4));
  const basisMd = Number(basis.slice(5, 7));
  const oplyst = aarM ? Number(aarM[1]) : null;
  const delt = !!aarM?.[2] && Number(aarM[2]) === (Number(aarM[1]) + 1) % 100;
  const naeste = ord("næste år|næste års|året efter").test(t);
  const aarFor = (til: number): number => oplyst ?? (naeste ? basisAar + 1 : til >= basisMd ? basisAar : basisAar + 1);
  const tidlig = ord("tidlig|tidligt|tidlige|begyndelsen af|starten af|i starten af|først på|primo").test(t) || t.includes("forsommer");
  const sen = ord("sen|sent|sene|slutningen af|i slutningen af|sidst på|ultimo|udgangen af").test(t) || t.includes("sensommer");
  const p = (periode: string) => ({ periode });
  // 3) Måned, højtid, kvartal og halvår.
  m = t.match(ord(MD.join("|")));
  if (m) { const n = MD.indexOf(m[0]) + 1; return p(`${aarFor(n)}-${to(n)}`); }
  if (ord("jul|julen|juletid|juleferien").test(t)) return p(`${aarFor(12)}-12`);
  if (ord("årsskiftet|årsskifte|nytår").test(t)) return p(`${oplyst ?? (naeste ? basisAar + 1 : basisAar)}-12`);
  const NR: Record<string, number> = { "første": 1, "1.": 1, "andet": 2, "anden": 2, "2.": 2, "tredje": 3, "3.": 3, "fjerde": 4, "4.": 4 };
  m = t.match(/(første|1\.|andet|2\.|tredje|3\.|fjerde|4\.) kvartal|(?<![a-zæøå0-9])[qk]([1-4])(?![0-9])/);
  if (m) { const n = m[2] ? Number(m[2]) : (NR[m[1] ?? ""] ?? 1); return p(`${aarFor(n * 3)}-K${n}`); }
  m = t.match(/(første|1\.|andet|anden|2\.) halv(?:år|del)|(?<![a-zæøå0-9])h([12])(?![0-9])/);
  if (m) { const n = m[2] ? Number(m[2]) : (NR[m[1] ?? ""] ?? 1); return p(`${aarFor(n * 6)}-H${n}`); }
  // 4) Årstider. Tidligt og sent på årstiden giver måneden.
  if (t.includes("sommer")) { const y = aarFor(8); return p(tidlig ? `${y}-06` : sen ? `${y}-08` : `${y}-SOMMER`); }
  if (t.includes("forår")) { const y = aarFor(6); return p(tidlig ? `${y}-03` : sen ? `${y}-05` : `${y}-K2`); }
  if (t.includes("efterår")) { const y = aarFor(12); return p(tidlig ? `${y}-09` : sen ? `${y}-11` : `${y}-K4`); }
  if (t.includes("vinter")) return p(oplyst && !delt ? `${oplyst}-K1` : `${oplyst ?? aarFor(12)}-VINTER`);
  // 5) En del af året eller kun året.
  const aar = oplyst ?? (naeste ? basisAar + 1 : ord("i år|året|årets|senere i år").test(t) ? basisAar : null);
  if (aar == null) return null;
  if (ord("medio|midten af|midt i|midt på").test(t)) return p(`${aar}-MEDIO`);
  if (tidlig) return p(`${aar}-K1`);
  // Slutningen af året er december – ikke hele 4. kvartal, som ville give sælgeren emnet to måneder for tidligt.
  if (ord("slutningen af|sidst på|ultimo|udgangen af|slut").test(t)) return p(`${aar}-ULTIMO`);
  if (sen) return p(`${aar}-K4`);
  return p(String(aar));
}

/** Hvor mange måneder før indflytningen der skal handles (standard; kan rettes i indstillingerne). */
export const HANDL_MAANEDER = 9;
export const SENERE_MAANEDER = HANDL_MAANEDER;
/** Dagen, signalet blev fundet. */
const fundetDato = (s: Pick<Signal, "oprettet_at">, idag: string): string => {
  const d = (s.oprettet_at ?? "").slice(0, 10);
  return d && d < idag ? d : idag;
};
/**
 * Lå hændelsen mere end 12 måneder ude, da signalet blev fundet ("Kommer senere")? Så måles kildens alder fra den dag,
 * signalet blev fundet – det kasseres ikke, fordi kilden bliver ældre, mens der ventes.
 */
type MedTid = Pick<Signal, "type" | "haendelse_dato" | "data" | "oprettet_at"> & Partial<Pick<Signal, "tekst">>;
export function varSenere(s: MedTid, idag: string, mdr = HANDL_MAANEDER): boolean {
  const start = oplystStart(s);
  return STED_TYPER.includes(s.type) && !!start && start > maanederEfter(fundetDato(s, idag), mdr);
}
const alderFra = (s: MedTid, idag: string, mdr = HANDL_MAANEDER): string => (varSenere(s, idag, mdr) ? fundetDato(s, idag) : idag);
/** Et signal, der har ligget under "Kommer senere" og nu er inden for 12 måneder: planen kan være ændret i mellemtiden. */
export function tjekPlan(s: MedTid, idag: string, mdr = HANDL_MAANEDER): boolean {
  const start = oplystStart(s);
  const slut = oplystDato(s);
  // Har koden siden bekræftet planen med en ny søgning, er mærket ikke nødvendigt.
  if (typeof s.data?.["plan_bekraeftet"] === "string") return false;
  return varSenere(s, idag, mdr) && !!start && start <= maanederEfter(idag, mdr) && !!slut && slut > idag;
}
export const TJEK_PLAN_TEKST = "Tjek, at planen stadig holder";

type KildeTid = Pick<Signal, "type" | "kilde_dato" | "haendelse_dato" | "data"> & Partial<Pick<Signal, "oprettet_at" | "tekst">>;
/** Kontrollen ophæver kun aldersloftet ved kendt fremtidigt tidspunkt og højst 24 måneder gammel/udateret kilde. */
const sikkerFremtid = (s: KildeTid, idag: string): boolean => {
  const kontrol = s.data?.["kontrol"] as { at?: unknown; sikker?: unknown } | null | undefined;
  const slut = oplystDato(s);
  return typeof kontrol?.at === "string" && kontrol.sikker === true && STED_TYPER.includes(s.type) && !!slut && slut > idag && (!s.kilde_dato || s.kilde_dato >= maanederFoer(idag, 24));
};

/**
 * "Ældre kilde, tjek status": kilden er ældre end grænsen, men byggeriet oplyses færdigt i fremtiden (dato eller
 * periode fra kilden – aldrig blot "planlagt"). Sikre, kontrollerede stedsfund med kendt tidspunkt får også mærket ved
 * udateret kilde, men mærket begrænser ikke deres styrke, når kilden er højst 24 måneder gammel.
 */
export function aeldreKilde(s: KildeTid, idag: string): boolean {
  if (sikkerFremtid(s, idag)) return !s.kilde_dato || s.kilde_dato < maanederFoer(idag, 12);
  const d = oplystDato(s);
  const fra = s.oprettet_at ? alderFra({ ...s, oprettet_at: s.oprettet_at }, idag) : idag;
  return BYGGERI.includes(s.type) && !!s.kilde_dato && s.kilde_dato < maanederFoer(fra, 12) && !!d && d > idag;
}
export const AELDRE_KILDE_TEKST = "Ældre kilde, tjek status";

const STED_STOP = new Set(["på", "i", "ved", "og", "den", "det", "nye", "ny", "nyt", "havn", "by", "kommune", "danmark"]);
/** Ordene i et stednavn uden tal, småord og bydelsbogstaver: "Københavns Nordhavn" → københavn, nordhavn. */
export function stedOrd(v: unknown): string[] {
  return String(v ?? "").toLowerCase().replace(/aa/g, "å").split(/[^a-zæøåäöüé]+/).map((o) => o.replace(/s$/, "")).filter((o) => o.length >= 4 && !STED_STOP.has(o));
}
/**
 * To hændelser om stedet er forskellige, når begge har en konkret gadeadresse (vej og nummer), og de er forskellige –
 * eller når de nye steder tydeligt er forskellige kommuner. "Brøndby" og "Brøndby Sportsby" er samme sted, og det er
 * "Nordhavn, København" og "Københavns Nordhavn" også. Kender kun den ene det nye sted, er det samme hændelse.
 */
export function forskelligNyAdresse(a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined): boolean {
  const gade = (d: Record<string, unknown> | null | undefined) => {
    const m = String(d?.["ny_adresse"] ?? "").toLowerCase().replace(/\s+/g, " ").match(/([a-zæøåäöüé .'-]{3,}?)\s+(\d{1,3})\s?([a-z])?(?=$|[\s,])/);
    return m && !/^\d{4}$/.test(m[2] ?? "") ? `${(m[1] ?? "").replace(/[.'-]/g, "").trim()} ${m[2]}${m[3] ?? ""}` : null;
  };
  const [ga, gb] = [gade(a), gade(b)];
  if (ga && gb) return ga !== gb;
  const ord = (d: Record<string, unknown> | null | undefined) => [...new Set([...stedOrd(d?.["ny_by"]), ...stedOrd(String(d?.["ny_adresse"] ?? "").replace(/\d+/g, " "))])];
  const [oa, ob] = [ord(a), ord(b)];
  if (oa.length && ob.length) return !oa.some((x) => ob.some((y) => x === y || x.startsWith(y) || y.startsWith(x)));
  // Uden stednavne: postnumre i hver sin del af landet er tydeligt forskellige steder.
  const pz = (d: Record<string, unknown> | null | undefined) => (typeof d?.["ny_postnr"] === "string" && /^\d{4}$/.test(d["ny_postnr"] as string) ? (d["ny_postnr"] as string) : null);
  const [pa, pb] = [pz(a), pz(b)];
  return !!pa && !!pb && pa.slice(0, 2) !== pb.slice(0, 2);
}

export function signalStyrke(s: Signal, idag: string, mdr = HANDL_MAANEDER): Styrke {
  if (s.vurdering === "stoej") return "intet";
  const sted = STED_TYPER.includes(s.type);
  if (sikkerFremtid(s, idag)) {
    const start = oplystStart(s);
    return start && start > maanederEfter(idag, mdr) ? "senere" : "staerk";
  }
  if (aeldreKilde(s, idag)) return "middel";
  // En dato (eller en periode fra kilden) afgør det altid; uden den tæller kun det, der tydeligt er planlagt.
  const d = oplystDato(s);
  const kommende = sted && (d ? d > idag : s.planlagt === true);
  // Kilden må højst være 6 måneder gammel – 12 ved byggeri med et oplyst tidspunkt, der ikke er nået. Kendes tidspunktet
  // slet ikke, gælder de 6 måneder altid. Uden dato på kilden kan alderen ikke kontrolleres: signalet tæller da højst som middel.
  const maks = kommende && !!d && BYGGERI.includes(s.type) ? 12 : 6;
  if (s.kilde_dato && s.kilde_dato < maanederFoer(alderFra(s, idag, mdr), maks)) return "intet";
  const loft = (st: Styrke): Styrke => (udenKildedato(s) && st === "staerk" ? "middel" : st);
  if (sted) {
    if (kommende) {
      // Handl nu: indflytning inden for de næste 9 måneder (indstilling). Længere ude: senere. Kendes tidspunktet ikke
      // (fx kun byggestart), holdes der øje: det tæller som middel, til tidspunktet kendes.
      const start = oplystStart(s);
      if (!start) return "middel";
      if (start > maanederEfter(idag, mdr)) return "senere";
      return loft("staerk");
    }
    return s.haendelse_dato && s.haendelse_dato >= maanederFoer(idag, 2) ? "middel" : "intet";
  }
  if (s.type === "vaekst") {
    const d = s.data ?? {};
    return erVaekst(Number(d["fra"]), Number(d["til"])) ? "middel" : "intet";
  }
  return MIDDEL_TYPER.includes(s.type) ? "middel" : "intet";
}

/** Klassen for et emne ud fra dets signaler, og de signaler der tæller (stærkeste og nyeste først). */
export function emneKlasse(signaler: Signal[], idag: string, mdr = HANDL_MAANEDER): { klasse: EmneKlasse | null; taeller: Signal[]; staerk: boolean } {
  const alle = signaler.map((s) => ({ s, styrke: signalStyrke(s, idag, mdr) }));
  const med = alle.filter((x) => x.styrke !== "intet" && x.styrke !== "senere");
  // Intet tæller i dag, men noget kommer senere: emnet står under "Kommer senere", til der er 12 måneder til.
  const senere = alle.filter((x) => x.styrke === "senere").map((x) => x.s);
  if (!med.length && senere.length) return { klasse: "senere", taeller: senere, staerk: false };
  med.sort((a, b) => Number(b.styrke === "staerk") - Number(a.styrke === "staerk") || Number(udenKildedato(a.s)) - Number(udenKildedato(b.s)) || b.s.oprettet_at.localeCompare(a.s.oprettet_at));
  const taeller = med.map((x) => x.s);
  if (med.some((x) => x.styrke === "staerk")) return { klasse: "A", taeller, staerk: true };
  // To forskellige slags giver kun A, når begge har en dateret kilde: et fund med "dato ukendt" kan højst give B,
  // og det samme gælder en ældre kilde, hvis status skal tjekkes.
  const daterede = new Set(med.filter((x) => !udenKildedato(x.s) && !aeldreKilde(x.s, idag)).map((x) => signalGruppe(x.s.type)));
  return { klasse: daterede.size >= 2 ? "A" : med.length ? "B" : null, taeller, staerk: false };
}

export type SignalEmne = {
  /** P-nummer, når signalet kender adressen; ellers må den findes ud fra CVR-nummeret. */
  p: string | null;
  cvr: string;
  klasse: EmneKlasse;
  /** Mindst ét stærkt signal. Kræves for tidligere kunder: to middelsignaler er ikke nok for dem. */
  staerk: boolean;
  signaler: Signal[];
  /** Hvornår emnet senest fik et signal, der tæller. */
  nyeste: string;
};

/**
 * Samler signaler til emner. Et emne er adressen (P-nummeret). Signaler, der kun kender CVR-nummeret, lægges på
 * virksomhedens adresser med signal – eller danner ét emne for CVR-nummeret, når ingen adresse har et signal.
 * Signaler uden både CVR- og P-nummer er ikke fundet endnu og giver intet emne.
 */
export function samlEmner(signaler: Signal[], idag: string, mdr = HANDL_MAANEDER): SignalEmne[] {
  const prP = new Map<string, Signal[]>();
  const prCvr = new Map<string, Signal[]>();
  for (const s of signaler) {
    // Fjernede og frafaldne fund (fx "allerede sket") indgår aldrig i et emne; et andet gyldigt fund bærer emnet alene.
    if (!s.cvr || erFjernet(s)) continue;
    const m = s.p_nummer ? prP : prCvr;
    const n = s.p_nummer ?? s.cvr;
    m.set(n, [...(m.get(n) ?? []), s]);
  }
  const grupper: { p: string | null; cvr: string; liste: Signal[] }[] = [];
  const cvrMedP = new Set<string>();
  for (const [p, liste] of prP) {
    const cvr = liste[0]?.cvr ?? "";
    cvrMedP.add(cvr);
    grupper.push({ p, cvr, liste: [...liste, ...(prCvr.get(cvr) ?? [])] });
  }
  for (const [cvr, liste] of prCvr) if (!cvrMedP.has(cvr)) grupper.push({ p: null, cvr, liste });
  const ud: SignalEmne[] = [];
  for (const g of grupper) {
    const { klasse, taeller, staerk } = emneKlasse(g.liste, idag, mdr);
    if (!klasse) continue;
    ud.push({ p: g.p, cvr: g.cvr, klasse, staerk, signaler: taeller, nyeste: taeller.map((s) => s.oprettet_at).sort().at(-1) ?? "" });
  }
  return ud.sort((a, b) => b.nyeste.localeCompare(a.nyeste));
}

/**
 * Grunden i én almindelig sætning med alt, der er kendt om virksomheden: "Vokset fra 40 til 62 ansatte på et år og
 * flytter til Kolding i maj 2027." Væksten nævnes først; samme slags nævnes kun én gang.
 */
export function grundTekst(taeller: Signal[]): string {
  const foerste = taeller[0];
  if (!foerste) return "";
  const rens = (t: string) => t.trim().replace(/[.\s]+$/, "");
  const dele: Signal[] = [];
  for (const s of taeller) {
    if (dele.some((d) => signalGruppe(d.type) === signalGruppe(s.type) && !forskelligNyAdresse(s.data, d.data))) continue;
    dele.push(s);
  }
  dele.sort((x, y) => Number(y.type === "vaekst") - Number(x.type === "vaekst"));
  return `${dele.map((s, n) => (n === 0 ? rens(s.tekst) : rens(s.tekst).replace(/^./, (c) => c.toLowerCase()))).join(" og ")}.`;
}

/* ---------- Signaler fra CVR (ingen model) ---------- */

export type CvrKandidat = {
  p: string;
  cvr: string;
  navn: string | null;
  by: string | null;
  synced_at: string | null;
  startdato: string | null;
  flyttet: string | null;
  /** Kun præcise tal; et interval bliver aldrig til et tal. */
  ansatte: number | null;
  foer: number | null;
  serie: string | null;
  periode: string | null;
  foer_periode: string | null;
  /** Virksomhedens samlede tal på tværs af dens aktive adresser. */
  cvr_enheder: number;
  cvr_nu: number | null;
  cvr_foer: number | null;
  /** true = alle virksomhedens adresser har både et nyt og et gammelt præcist tal. */
  cvr_kendt: boolean;
  /** Virksomhedens samlede tal på de adresser, hvor både det nye og det gamle tal kendes. */
  par_nu?: number | null;
  par_foer?: number | null;
};
export type NytSignal = Omit<Signal, "id" | "oprettet_at" | "vurdering"> & { noegle: string };

const MAANEDER = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
export const danskDag = (d: string): string => `${Number(d.slice(8, 10))}. ${MAANEDER[Number(d.slice(5, 7)) - 1] ?? ""} ${d.slice(0, 4)}`;
const cvrLink = (p: string) => `https://datacvr.virk.dk/enhed/produktionsenhed/${p}`;

/**
 * Signaler alene ud fra CVR: flyttet eller åbnet inden for de seneste 2 måneder, og stærk vækst på samme serie.
 * En vækst tæller ikke, når den blot skyldes, at ansatte er flyttet fra en anden af virksomhedens egne adresser:
 * kendes alle adressers tal, skal hele virksomheden også være vokset med mindst 10. Kendes de ikke, mærkes signalet.
 */
export function cvrSignaler(k: CvrKandidat, idag: string): NytSignal[] {
  const ud: NytSignal[] = [];
  const graense = maanederFoer(idag, 2);
  const nylig = (d: string | null): d is string => !!d && d >= graense && d <= idag;
  const faelles = { company_id: null, cvr: k.cvr, p_nummer: k.p, navn: k.navn, planlagt: false, kilde: "cvr" as const, kilde_url: cvrLink(k.p) };
  const sted = k.by ? ` i ${k.by}` : "";
  if (nylig(k.flyttet)) {
    ud.push({ ...faelles, type: "flytning", haendelse_dato: k.flyttet, kilde_dato: k.flyttet, tekst: `Flyttet til ny adresse${sted} den ${danskDag(k.flyttet)}`, data: {}, noegle: `cvr|${k.p}|flytning|${k.flyttet}` });
  } else if (nylig(k.startdato)) {
    const hvad = k.cvr_enheder > 1 ? "Ny afdeling" : "Ny adresse";
    ud.push({ ...faelles, type: "ny_afdeling", haendelse_dato: k.startdato, kilde_dato: k.startdato, tekst: `${hvad}${sted} registreret den ${danskDag(k.startdato)}`, data: {}, noegle: `cvr|${k.p}|ny_afdeling|${k.startdato}` });
  }
  if (k.serie && erVaekst(k.foer, k.ansatte)) {
    const flere = k.cvr_enheder > 1;
    const internFlytning = flere && k.cvr_kendt && (k.cvr_nu ?? 0) - (k.cvr_foer ?? 0) < VAEKST_ANTAL;
    // Falder virksomhedens samlede antal ansatte (på de adresser, hvor begge tal kendes), tæller vækst på én adresse aldrig.
    const falder = k.par_nu != null && k.par_foer != null && Number(k.par_nu) < Number(k.par_foer);
    if (!internFlytning && !falder) {
      const dato = (k.synced_at ?? "").slice(0, 10) || idag;
      ud.push({
        ...faelles, type: "vaekst", haendelse_dato: null, kilde_dato: dato, tekst: `Vokset fra ${k.foer} til ${k.ansatte} ansatte på et år`,
        data: { fra: k.foer, til: k.ansatte, serie: k.serie, periode: k.periode, foer_periode: k.foer_periode, cvr_tjekket: !flere || k.cvr_kendt },
        noegle: `cvr|${k.p}|vaekst|${k.periode ?? dato}`,
      });
    }
  }
  return ud;
}
