/**
 * SalesBot agent 1A – vælger ugens emner. Ren kode: ingen modelkald, ingen websøgning, 0 USD, kontakter ingen.
 * Et emne er ADRESSEN (P-enheden), ikke firmaet.
 *
 * Databasen (SQL ugens_emner_grundlag) fjerner dem, der ikke må vælges: kunder på CVR-niveau, ikke_kontakt, sagt nej,
 * i dialog, ophørte, offentlige og dem uden distrikt. Her afgøres resten ét sted, så det kan testes:
 * afviste forslag, brancheregler, rækkefølge, én adresse pr. CVR pr. distrikt og begrundelsen.
 */

export type Nyhed = { tekst: string; dato: string };

export type Kandidat = {
  p: string;
  cvr: string;
  navn: string;
  vnavn?: string | null;
  adresse: string | null;
  postnr: string | null;
  by: string | null;
  ansatte: number;
  /** false = tallet er midten af CVR's interval og må ikke vises som et præcist tal. */
  praecis: boolean;
  interval: string | null;
  periode?: string | null;
  serie: string | null;
  foer: number | null;
  foer_interval?: string | null;
  foer_periode?: string | null;
  startdato: string | null;
  flyttet: string | null;
  branche: string | null;
  vbranche: string | null;
  reklame_p: boolean | null;
  reklame_v: boolean | null;
  distrikt_id: string;
  distrikt_navn?: string | null;
  saelger: string | null;
  ringeliste: string | null;
  deler_adresse: string | null;
  parent_kunde: string | null;
  /**
   * KOBLINGSPUNKT FOR AGENT 1B (nyheder og signaler). 1B findes ikke endnu. Når den gør, sætter den dette felt,
   * og emnet rykker til trin 3 med nyheden som begrundelse – der skal ikke ændres andre steder.
   */
  nyhed?: Nyhed | null;
};

export type Brancheregel = { id: string; type: "kode" | "ord"; vaerdi: string; handling: "fravaelg" | "marker"; maerke: string | null; aktiv: boolean };
export type AfvisAarsag = "ikke_relevant" | "ikke_nu" | "kunde_konkurrent";
export type Afvisning = { p: string; cvr: string; aarsag: AfvisAarsag | null; at: string | null };
export type Reklame = "ja" | "nej" | "ikke_tjekket";

export const AARSAG_TEKST: Record<AfvisAarsag, string> = {
  ikke_relevant: "Ikke relevant",
  ikke_nu: "Ikke nu",
  kunde_konkurrent: "Er kunde/konkurrent",
};
export const AARSAG_FORKLARING: Record<AfvisAarsag, string> = {
  ikke_relevant: "Adressen foreslås aldrig igen.",
  ikke_nu: "Adressen foreslås tidligst om 3 måneder.",
  kunde_konkurrent: "Virksomheden foreslås aldrig igen.",
};
export const REKLAME_TEKST: Record<Reklame, string> = { ja: "Ja", nej: "Nej", ikke_tjekket: "Ikke tjekket" };
export const FORSLAG_PR_DISTRIKT = 10;
export const MIN_ANSATTE = 25;

export const FRAFALD_TEKST: Record<string, string> = {
  kunde: "nuværende kunder",
  tidligere_kunde: "tidligere kunder",
  ikke_kontakt: "ønsker ikke kontakt",
  sagt_nej: "har sagt nej",
  i_dialog: "i dialog eller på egen liste",
  ophoert: "ophørt, konkurs eller under opløsning",
  offentlig: "offentlige",
  branche: "fravalgt branche",
  afvist: "afvist tidligere",
  under_25: "under 25 ansatte",
  ukendt_ansatte: "ukendt antal ansatte",
  uden_distrikt: "uden distrikt eller sælger",
  ikke_i_crm: "ikke i CRM",
};
/** Fast rækkefølge i linjen øverst på siden. */
export const FRAFALD_ORDEN = ["kunde", "tidligere_kunde", "ikke_kontakt", "sagt_nej", "i_dialog", "ophoert", "offentlig", "branche", "afvist", "under_25", "ukendt_ansatte", "uden_distrikt", "ikke_i_crm"];

const MAANEDER = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const maanedAar = (dato: string): string => `${MAANEDER[Number(dato.slice(5, 7)) - 1] ?? ""} ${dato.slice(0, 4)}`;

/** Dato i dag i Danmark som ÅÅÅÅ-MM-DD. */
export function danskDato(nu: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit" }).format(nu);
}

/** Mandagen i den danske uge, som ÅÅÅÅ-MM-DD. */
export function ugeStart(nu: Date): string {
  const d = new Date(`${danskDato(nu)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return ymd(d);
}

function maanederFoer(idag: string, n: number): string {
  const d = new Date(`${idag}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return ymd(d);
}

/** Er adressen tidligere afvist? "Ikke nu" gælder i 3 måneder; de to andre for altid (kunde/konkurrent for hele CVR-nummeret). */
export function erAfvist(k: Pick<Kandidat, "p" | "cvr">, afvisninger: Afvisning[], idag: string): boolean {
  const graense = maanederFoer(idag, 3);
  return afvisninger.some((a) => {
    if (a.aarsag === "kunde_konkurrent") return a.cvr === k.cvr;
    if (a.p !== k.p) return false;
    if (a.aarsag === "ikke_nu") return !!a.at && a.at.slice(0, 10) > graense;
    return true; // ikke_relevant – og afvisninger uden årsag behandles som det sikre valg
  });
}

/** Hvilke regler rammer adressen? Tjekker P-enhedens branche OG virksomhedens hovedbranche samt begge navne. */
export function regelTraeffer(k: Pick<Kandidat, "branche" | "vbranche" | "navn" | "vnavn">, regler: Brancheregel[]): Brancheregel[] {
  const koder = [k.branche, k.vbranche].map((b) => String(b ?? "").replace(/\D/g, "")).filter(Boolean);
  const navne = [k.navn, k.vnavn].map((n) => String(n ?? "").toLowerCase());
  return regler.filter((r) => {
    if (!r.aktiv) return false;
    const v = r.vaerdi.trim().toLowerCase();
    if (!v) return false;
    return r.type === "kode" ? koder.some((b) => b.startsWith(v)) : navne.some((n) => n.includes(v));
  });
}

export function reklame(k: Pick<Kandidat, "reklame_p" | "reklame_v">): Reklame {
  if (k.reklame_p === true || k.reklame_v === true) return "ja";
  if (k.reklame_p === false && k.reklame_v === false) return "nej";
  return "ikke_tjekket";
}

/** Ny adresse eller afdeling inden for 6 måneder. Bruger kun datoer fra CVR – uden dato er der ingen "ny". */
export function nyAdresse(k: Pick<Kandidat, "startdato" | "flyttet">, idag: string): { dato: string; type: "afdeling" | "adresse" } | null {
  const graense = maanederFoer(idag, 6);
  const muligt = (d: string | null): d is string => !!d && d >= graense && d <= idag;
  const start = muligt(k.startdato) ? k.startdato : null;
  const flyt = muligt(k.flyttet) ? k.flyttet : null;
  if (start && (!flyt || start >= flyt)) return { dato: start, type: "afdeling" };
  if (flyt) return { dato: flyt, type: "adresse" };
  return null;
}

/**
 * Vækst: mindst 20 % OG mindst 5 flere ansatte end ca. 12 måneder før. Kun når begge tal er præcise og fra samme serie
 * (synkroniseringen gemmer kun "før" fra samme serie); et interval bliver aldrig til et præcist tal.
 */
export function vaekst(k: Pick<Kandidat, "ansatte" | "praecis" | "foer" | "serie">): { fra: number; til: number } | null {
  if (!k.praecis || !k.serie || k.foer == null || k.foer <= 0) return null;
  const flere = k.ansatte - k.foer;
  if (flere < 5 || k.ansatte < k.foer * 1.2) return null;
  return { fra: k.foer, til: k.ansatte };
}

export function ansatteTekst(k: Pick<Kandidat, "ansatte" | "praecis" | "interval">): string {
  if (k.praecis) return `${k.ansatte} ansatte`;
  return k.interval ? `${k.interval} ansatte (interval)` : `ca. ${k.ansatte} ansatte`;
}

/** Trin i den faste rækkefølge: 1 ny adresse, 2 vækst, 3 nyhed fra agent 1B, 4 flest ansatte. Markerede adresser kommer efter alle umarkerede i distriktet. */
export function trinOgBegrundelse(k: Kandidat, idag: string): { trin: 1 | 2 | 3 | 4; begrundelse: string } {
  const ny = nyAdresse(k, idag);
  if (ny) return { trin: 1, begrundelse: `${ny.type === "afdeling" ? "Ny afdeling" : "Ny adresse"} i ${maanedAar(ny.dato)}, ${ansatteTekst(k)}` };
  const v = vaekst(k);
  if (v) return { trin: 2, begrundelse: `Fra ${v.fra} til ${v.til} ansatte på et år` };
  if (k.nyhed) return { trin: 3, begrundelse: `${k.nyhed.tekst} (${maanedAar(k.nyhed.dato)})` };
  return { trin: 4, begrundelse: `${ansatteTekst(k)} på adressen` };
}

export function advarsler(k: Pick<Kandidat, "deler_adresse" | "parent_kunde">): string[] {
  const ud: string[] = [];
  if (k.deler_adresse) ud.push(`Deler adresse med kunden ${k.deler_adresse}`);
  if (k.parent_kunde) ud.push(`Moderselskabet er kunde: ${k.parent_kunde}`);
  return ud;
}

export type Forslag = {
  p_nummer: string;
  cvr: string;
  navn: string;
  adresse: string | null;
  postnr: string | null;
  by: string | null;
  ansatte: number;
  ansatte_tekst: string;
  branchekode: string | null;
  distrikt_id: string;
  distrikt_navn: string | null;
  saelger_user_id: string | null;
  trin: number;
  begrundelse: string;
  maerker: string[];
  advarsler: string[];
  reklame: Reklame;
  ringeliste: string | null;
  raekke: number;
};

export type Valg = {
  forslag: Forslag[];
  /** Antal adresser, der faldt fra her i koden (lægges sammen med databasens tal). */
  frafald: Record<string, number>;
  /** Hvor mange adresser hver regel rammer – også de regler, der kun markerer. */
  regler: { id: string; antal: number }[];
};

export type ValgOpts = {
  idag: string;
  prDistrikt?: number;
  /** Pladser, der allerede er brugt i ugen (godkendte, og forslag der skal blive stående), pr. distrikt. */
  optaget?: Record<string, number>;
  /** "cvr|distrikt" for adresser, der allerede er godkendt eller foreslået i ugen: højst én pr. CVR pr. distrikt. */
  brugteCvr?: Iterable<string>;
  /** P-numre, der allerede er godkendt eller foreslået i ugen. */
  udelukP?: Iterable<string>;
};

export function vaelgEmner(kandidater: Kandidat[], regler: Brancheregel[], afvisninger: Afvisning[], opts: ValgOpts): Valg {
  const maks = opts.prDistrikt ?? FORSLAG_PR_DISTRIKT;
  const frafald: Record<string, number> = {};
  const taeller = new Map<string, number>();
  const tael = (aarsag: string) => { frafald[aarsag] = (frafald[aarsag] ?? 0) + 1; };
  const udelukP = new Set(opts.udelukP ?? []);
  const brugte = new Set(opts.brugteCvr ?? []);
  const optaget = new Map(Object.entries(opts.optaget ?? {}));

  const mulige: { k: Kandidat; trin: number; begrundelse: string; maerker: string[] }[] = [];
  for (const k of kandidater) {
    if (!(k.ansatte >= MIN_ANSATTE)) { tael(k.ansatte == null ? "ukendt_ansatte" : "under_25"); continue; }
    const traef = regelTraeffer(k, regler);
    for (const r of traef) taeller.set(r.id, (taeller.get(r.id) ?? 0) + 1);
    if (erAfvist(k, afvisninger, opts.idag)) { tael("afvist"); continue; }
    if (traef.some((r) => r.handling === "fravaelg")) { tael("branche"); continue; }
    if (udelukP.has(k.p)) continue;
    const maerker = [...new Set(traef.filter((r) => r.handling === "marker").map((r) => (r.maerke ?? "").trim()).filter(Boolean))];
    mulige.push({ k, ...trinOgBegrundelse(k, opts.idag), maerker });
  }

  // Streng rækkefølge, ingen vægtede point: ALLE umarkerede før de markerede, derefter trin og flest ansatte.
  // Ellers fortrænger fx en butik med ny adresse en virksomhed i vækst. P-nummeret gør rækkefølgen stabil.
  mulige.sort((a, b) =>
    Number(a.maerker.length > 0) - Number(b.maerker.length > 0) ||
    a.trin - b.trin ||
    b.k.ansatte - a.k.ansatte ||
    a.k.p.localeCompare(b.k.p),
  );

  const forslag: Forslag[] = [];
  mulige.forEach(({ k, trin, begrundelse, maerker }, i) => {
    const brugt = optaget.get(k.distrikt_id) ?? 0;
    if (brugt >= maks) return;
    const noegle = `${k.cvr}|${k.distrikt_id}`;
    if (brugte.has(noegle)) return;
    brugte.add(noegle);
    optaget.set(k.distrikt_id, brugt + 1);
    forslag.push({
      p_nummer: k.p, cvr: k.cvr, navn: k.navn, adresse: k.adresse, postnr: k.postnr, by: k.by,
      ansatte: k.ansatte, ansatte_tekst: ansatteTekst(k), branchekode: k.branche ?? k.vbranche,
      distrikt_id: k.distrikt_id, distrikt_navn: k.distrikt_navn ?? null, saelger_user_id: k.saelger,
      trin, begrundelse, maerker, advarsler: advarsler(k), reklame: reklame(k), ringeliste: k.ringeliste, raekke: i,
    });
  });

  return { forslag, frafald, regler: regler.map((r) => ({ id: r.id, antal: taeller.get(r.id) ?? 0 })) };
}

/** Linjen øverst på siden: "12.345 adresser vurderet. Faldt fra: 5.568 nuværende kunder · …". */
export function frafaldTekst(vurderet: number, frafald: Record<string, number>): string {
  const tal = (n: number) => n.toLocaleString("da-DK");
  const dele = FRAFALD_ORDEN.filter((a) => (frafald[a] ?? 0) > 0).map((a) => `${tal(frafald[a] ?? 0)} ${FRAFALD_TEKST[a] ?? a}`);
  for (const [a, n] of Object.entries(frafald)) if (n > 0 && !FRAFALD_ORDEN.includes(a)) dele.push(`${tal(n)} ${a}`);
  return `${tal(vurderet)} adresser vurderet.${dele.length ? ` Faldt fra: ${dele.join(" · ")}.` : ""}`;
}

/** Én række fra databasens ugens_emner_godkend. */
export type GodkendRaekke = { forslag_id: string; navn: string; godkendt: boolean; grund: string | null; company_id: string | null; oprettet: boolean; sat_paa_pause: number };

/** Svaret til siden: hvor mange der kom på listen, og hvem der blev sprunget over – altid med en forklaring. */
export function godkendResultat(rows: GodkendRaekke[]): { godkendt: number; sprunget: { navn: string; grund: string }[]; nye_kort: number; paa_pause: number } {
  const ok = rows.filter((r) => r.godkendt);
  return {
    godkendt: ok.length,
    sprunget: rows.filter((r) => !r.godkendt).map((r) => ({ navn: r.navn, grund: r.grund?.trim() || "kunne ikke lægges på listen" })),
    nye_kort: ok.filter((r) => r.oprettet).length,
    paa_pause: ok.reduce((n, r) => n + (r.sat_paa_pause > 0 ? 1 : 0), 0),
  };
}
