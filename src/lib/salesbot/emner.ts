/**
 * SalesBot agent 1A – FILTERET. Det svarer kun på, HVEM der er relevant; hvem der er klar til at købe, afgøres af
 * signalerne (signaler.ts, agent 1B). Ren kode: ingen modelkald, ingen websøgning, 0 USD, kontakter ingen.
 * Et emne er ADRESSEN (P-enheden), ikke firmaet.
 *
 * Databasen (SQL emne_filter) siger for hver adresse, om den falder fra, fordi virksomheden er kunde, har sagt nej,
 * er i dialog, er ophørt eller offentlig. Her afgøres resten ét sted, så det kan testes: afviste emner,
 * brancheregler, antal ansatte og distrikt.
 */

export type Kandidat = {
  p: string;
  cvr: string;
  navn: string;
  vnavn?: string | null;
  adresse: string | null;
  postnr: string | null;
  by: string | null;
  /** null = ukendt (fx en ny afdeling). */
  ansatte: number | null;
  /** false = tallet er midten af CVR's interval og må ikke vises som et præcist tal. */
  praecis: boolean;
  interval: string | null;
  branche: string | null;
  vbranche: string | null;
  reklame_p: boolean | null;
  reklame_v: boolean | null;
  distrikt_id: string | null;
  distrikt_navn?: string | null;
  /** Distriktets sælger, ellers den der dækker distriktet (samme regel som resten af CRM'et). */
  saelger: string | null;
  saelger_navn?: string | null;
  saelger_aktiv?: boolean;
  ringeliste: string | null;
  deler_adresse: string | null;
  parent_kunde: string | null;
  /** Databasens årsag til, at adressen ikke er relevant – eller null. */
  frafald?: string | null;
  /** Virksomheden er tidligere kunde (og ikke kunde på nogen konto med samme CVR-nummer). */
  tidligere?: boolean;
  /** Seneste køb på den tidligere kundes konti, ÅÅÅÅ-MM-DD. */
  seneste_koeb?: string | null;
  /** Den årsag, der gælder uanset signal, når virksomheden er tidligere kunde (ønsker ikke kontakt, sagt nej, i dialog …). */
  frafald_ellers?: string | null;
};

/**
 * Årsagen, der gælder uanset hvor stærk grunden er. En tidligere kunde falder ikke fra alene af den grund: det afgøres
 * af signalet (relevans). Kender databasen ikke feltet 'tidligere', gælder dens årsag uændret.
 */
export const fastFrafald = (k: Pick<Kandidat, "frafald" | "tidligere" | "frafald_ellers">): string | null =>
  k.frafald === "tidligere_kunde" && k.tidligere === true ? (k.frafald_ellers ?? null) : (k.frafald ?? null);

export type Brancheregel = { id: string; type: "kode" | "ord"; vaerdi: string; handling: "fravaelg" | "marker" | "uden_vaekst"; maerke: string | null; aktiv: boolean };
export type AfvisAarsag = "ikke_relevant" | "ikke_nu" | "kunde_konkurrent" | "stoej";
export type Afvisning = { p: string; cvr: string; aarsag: AfvisAarsag | null; at: string | null };
export type Reklame = "ja" | "nej" | "ikke_tjekket";

export const AARSAG_TEKST: Record<AfvisAarsag, string> = {
  ikke_relevant: "Ikke relevant",
  ikke_nu: "Ikke nu",
  kunde_konkurrent: "Er kunde/konkurrent",
  stoej: "Forkert eller støj",
};
export const AARSAG_FORKLARING: Record<AfvisAarsag, string> = {
  ikke_relevant: "Adressen vises aldrig igen.",
  ikke_nu: "Adressen vises tidligst om 3 måneder.",
  kunde_konkurrent: "Virksomheden vises aldrig igen.",
  stoej: "Grunden er forkert. Adressen kan komme igen med en ny grund.",
};
export const REKLAME_TEKST: Record<Reklame, string> = { ja: "Ja", nej: "Nej", ikke_tjekket: "Ikke tjekket" };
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
  afvist: "fjernet tidligere",
  under_25: "under 25 ansatte",
  ukendt_ansatte: "ukendt antal ansatte",
  uden_distrikt: "uden distrikt",
  ikke_fundet: "adressen findes ikke i CVR-data",
};
/** Fast rækkefølge i linjen øverst på siden. */
export const FRAFALD_ORDEN = ["kunde", "tidligere_kunde", "ikke_kontakt", "sagt_nej", "i_dialog", "ophoert", "offentlig", "branche", "afvist", "under_25", "ukendt_ansatte", "uden_distrikt", "ikke_fundet"];

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/** Dato i dag i Danmark som ÅÅÅÅ-MM-DD. */
export function danskDato(nu: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit" }).format(nu);
}

function maanederFoer(idag: string, n: number): string {
  const d = new Date(`${idag}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return ymd(d);
}

/**
 * Er adressen tidligere fjernet? "Ikke nu" gælder i 3 måneder; "Ikke relevant" for altid; "Er kunde/konkurrent" for altid
 * og for hele CVR-nummeret. "Forkert eller støj" spærrer ikke adressen – det er grunden, der var forkert.
 */
export function erAfvist(k: Pick<Kandidat, "p" | "cvr">, afvisninger: Afvisning[], idag: string): boolean {
  const graense = maanederFoer(idag, 3);
  return afvisninger.some((a) => {
    if (a.aarsag === "stoej") return false;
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

/**
 * Vækst fra CVR tæller ikke som grund for de brancher, der er markeret (butikker, byggeri, transport, rengøring, vagt),
 * og heller ikke for regler med handlingen "Vækst tæller ikke" (fx redning og ambulance). Virksomhederne må stadig
 * komme med på en nyhed.
 */
export const vaekstTaellerIkke = (k: Pick<Kandidat, "branche" | "vbranche" | "navn" | "vnavn">, regler: Brancheregel[]): boolean =>
  regelTraeffer(k, regler).some((r) => r.handling === "marker" || r.handling === "uden_vaekst");

export function reklame(k: Pick<Kandidat, "reklame_p" | "reklame_v">): Reklame {
  if (k.reklame_p === true || k.reklame_v === true) return "ja";
  if (k.reklame_p === false && k.reklame_v === false) return "nej";
  return "ikke_tjekket";
}

/** Et interval må aldrig vises som et præcist tal, og et ukendt antal vises som "ukendt". */
export function ansatteTekst(k: Pick<Kandidat, "ansatte" | "praecis" | "interval">): string {
  if (k.ansatte == null) return "ukendt antal ansatte";
  if (k.praecis) return `${k.ansatte} ansatte`;
  return k.interval ? `${k.interval} ansatte (interval)` : `ca. ${k.ansatte} ansatte`;
}

export function advarsler(k: Pick<Kandidat, "deler_adresse" | "parent_kunde">): string[] {
  const ud: string[] = [];
  if (k.deler_adresse) ud.push(`Deler adresse med kunden ${k.deler_adresse}`);
  if (k.parent_kunde) ud.push(`Moderselskabet er kunde: ${k.parent_kunde}`);
  return ud;
}

export type Relevans = { relevant: true; maerker: string[] } | { relevant: false; aarsag: string };

/**
 * FILTERET: er adressen relevant – ellers hvorfor ikke? Bruges af alt, der vil foreslå en adresse (signaler fra CVR og nyheder).
 * Et ukendt antal ansatte (fx en ny afdeling) afvises ikke, når der er et signal.
 * En tidligere kunde er kun relevant med et stærkt signal (o.staerkt); nuværende kunder, "ønsker ikke kontakt" og
 * spærrede er altid ude.
 */
export function relevans(
  k: Kandidat, regler: Brancheregel[], afvisninger: Afvisning[],
  /** kildeAnsatte = antal medarbejdere, som kilden selv oplyser (kun når det står dér). */
  o: { idag: string; harSignal: boolean; staerkt?: boolean; kildeAnsatte?: number | null },
): Relevans {
  const fast = fastFrafald(k);
  if (fast) return { relevant: false, aarsag: fast };
  // Tidligere kunde: kun med et stærkt signal. Middelsignaler – også to – og vækst fra CVR er aldrig nok.
  if (k.frafald === "tidligere_kunde" && o.staerkt !== true) return { relevant: false, aarsag: "tidligere_kunde" };
  if (erAfvist(k, afvisninger, o.idag)) return { relevant: false, aarsag: "afvist" };
  const traef = regelTraeffer(k, regler);
  if (traef.some((r) => r.handling === "fravaelg")) return { relevant: false, aarsag: "branche" };
  // Oplyser kilden antal medarbejdere, bruges det tal. Ellers må "under 25" i CVR ikke kassere et stærkt signal:
  // CVR tæller fx ikke partnere, og tallet kan gælde en anden adresse.
  if (o.kildeAnsatte != null) {
    if (o.kildeAnsatte < MIN_ANSATTE) return { relevant: false, aarsag: "under_25" };
  } else if (k.ansatte == null) {
    if (!o.harSignal) return { relevant: false, aarsag: "ukendt_ansatte" };
  } else if (k.ansatte < MIN_ANSATTE && o.staerkt !== true) return { relevant: false, aarsag: "under_25" };
  if (!k.distrikt_id) return { relevant: false, aarsag: "uden_distrikt" };
  return { relevant: true, maerker: [...new Set(traef.filter((r) => r.handling === "marker").map((r) => (r.maerke ?? "").trim()).filter(Boolean))] };
}

/** Linjen øverst på siden: "Faldt fra i filteret: 12 nuværende kunder · …". */
export function frafaldTekst(frafald: Record<string, number>): string {
  const tal = (n: number) => n.toLocaleString("da-DK");
  const dele = FRAFALD_ORDEN.filter((a) => (frafald[a] ?? 0) > 0).map((a) => `${tal(frafald[a] ?? 0)} ${FRAFALD_TEKST[a] ?? a}`);
  for (const [a, n] of Object.entries(frafald)) if (n > 0 && !FRAFALD_ORDEN.includes(a)) dele.push(`${tal(n)} ${a}`);
  return dele.length ? `Faldt fra i filteret: ${dele.join(" · ")}.` : "Ingen faldt fra i filteret.";
}

/** Én række fra databasens oplagte_emner_godkend. */
export type GodkendRaekke = { p_nummer: string; navn: string; godkendt: boolean; grund: string | null; company_id: string | null; oprettet: boolean; sat_paa_pause: number };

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

/** Kun administrator. Bureauet (telemarketing) og sælgere afvises – bruges af alle serverfunktioner for Oplagte emner. */
export async function kraevEmneAdgang(db: { erAdmin(): Promise<boolean>; erTelemarketing(): Promise<boolean> }): Promise<void> {
  if (await db.erTelemarketing()) throw new Error("Ingen adgang");
  if (!(await db.erAdmin())) throw new Error("Ingen adgang");
}
