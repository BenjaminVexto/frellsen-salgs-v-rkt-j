/**
 * "Ugens fem" på forsiden: rene regler uden databaseadgang.
 *
 * Hver sælger har op til fem åbne kunder med udløbet binding eller udløb inden for 90 dage,
 * højeste omsætning først. Udvalget gemmes, så det ikke skifter i løbet af ugen.
 * Handler kun om nuværende kunder med maskinbinding – aldrig om nye emner eller kontaktlister.
 */
import { dageTil, type ForlaengelseKunde, type ForlaengelseMaskine, type ForlaengelsePeriode, type ForlaengelseStatus } from "./aftale-forlaengelse";
import { deriveKundetype } from "./customer-segment-mapping";

export const UGENS_ANTAL = 5;
export const KARENS_TALT_DAGE = 30;
export const KARENS_BOOKET_DAGE = 7;
const UGENS_PERIODER: ForlaengelsePeriode[] = ["udloebet", "0-90"];

/* ───────── Dato og uge i Europe/Copenhagen ───────── */

/** Dagens dato (ÅÅÅÅ-MM-DD) i Europe/Copenhagen. */
export function koebenhavnDato(nu: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit" }).format(nu);
}

const utc = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function plusDage(datoIso: string, dage: number): string {
  const d = utc(datoIso);
  d.setUTCDate(d.getUTCDate() + dage);
  return iso(d);
}

/** Mandagen i datoens uge. */
export function ugeStart(datoIso: string): string {
  const d = utc(datoIso);
  return plusDage(datoIso, -((d.getUTCDay() + 6) % 7));
}

/** ISO-ugenummer (uge 53 i 2026 efterfølges af uge 1 i 2027). */
export function ugeNummer(datoIso: string): number {
  const torsdag = utc(plusDage(ugeStart(datoIso), 3));
  const foersteJan = Date.UTC(torsdag.getUTCFullYear(), 0, 1);
  return Math.floor((torsdag.getTime() - foersteJan) / 86_400_000 / 7) + 1;
}

const UGEDAGE = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
export const ugedag = (datoIso: string): string => UGEDAGE[utc(datoIso).getUTCDay()] ?? "";

/* ───────── Udvælgelse ───────── */

export type UfRaekke = {
  id: string;
  companyId: string;
  ugeStart: string;
  runde: number;
  position: number;
  /** Dato (Europe/Copenhagen) kunden blev klaret; null = åben. */
  klaretDato: string | null;
  klaretType: "talt" | "booket" | null;
  opfoelgningDato: string | null;
};

export type UfPlan = {
  slet: string[];
  flyt: { id: string; uge_start: string; runde: number; position: number }[];
  indsaet: { company_id: string; uge_start: string; runde: number; position: number }[];
};

export const tomPlan = (p: UfPlan): boolean => !p.slet.length && !p.flyt.length && !p.indsaet.length;

/**
 * Offentlige udbudskunder (KPG3 40) – samme definition som kundetype() i databasen via deriveKundetype.
 * KPG3 45 "Offentlige aftale kunder" er ikke udbud.
 */
export function udbudskunder(konti: { id: string; customer_segment_3: string | null }[]): Set<string> {
  return new Set(konti.filter((c) => deriveKundetype(c.customer_segment_3) === "offentlig").map((c) => c.id));
}

/**
 * Kunder, der kan komme i Ugens fem: tidligste binding er udløbet eller udløber inden for 90 dage,
 * og kunden er ikke offentlig udbudskunde. Køen bygges kun herfra, så udbudskunder hverken vælges,
 * vises i "Næste i køen" eller bliver stående som åben kop.
 */
export function ugensKandidater(kunder: ForlaengelseKunde[], udbud: ReadonlySet<string> = new Set()): ForlaengelseKunde[] {
  return kunder.filter((k) => UGENS_PERIODER.includes(k.periode) && !udbud.has(k.companyId));
}

/** Kundens maskiner, som Ugens fem handler om (udløbet eller inden for 90 dage). */
export function ugensMaskiner(k: Pick<ForlaengelseKunde, "maskiner">): ForlaengelseMaskine[] {
  return k.maskiner.filter((m) => UGENS_PERIODER.includes(m.periode));
}

/** Én maskine, som en handling sætter status på – med den status, den havde før (til "Fortryd"). */
export type KlarMaskine = { serienr: string; location_id: string; binding_ophor: string; status_foer: ForlaengelseStatus | null };

/**
 * De maskiner, en handling sætter status på. "Talt" sætter resultatet på alle kundens maskiner i Ugens fem;
 * "booket" sætter kun Kontaktet, hvor der ingen status er, og overskriver aldrig en eksisterende.
 */
export function maskinerTilKlar(maskiner: Pick<ForlaengelseMaskine, "serienr" | "locationId" | "binding" | "status">[], type: "talt" | "booket"): KlarMaskine[] {
  return maskiner
    .filter((m) => type === "talt" || !m.status)
    .map((m) => ({ serienr: m.serienr, location_id: m.locationId, binding_ophor: m.binding, status_foer: m.status }));
}

/**
 * Aktive sælgere i teamoversigten. Sælgernummer 199 er den interne konto,
 * samme kendetegn som salgskortet bruger; navn og loginhistorik afgør intet.
 */
export function teamSaelgere<T extends { id: string; is_active: boolean; salesperson_no: string | null }>(profiler: T[]): T[] {
  return profiler.filter((p) => p.is_active && p.salesperson_no?.trim() !== "199");
}

/**
 * Første dag kunden igen må komme i køen efter at være klaret:
 * 30 dage efter "talt", 7 dage efter opfølgningsdatoen ved "booket".
 */
export function tilbageIKoe(r: Pick<UfRaekke, "klaretDato" | "klaretType" | "opfoelgningDato">): string | null {
  if (!r.klaretDato) return null;
  if (r.klaretType === "booket") return plusDage(r.opfoelgningDato ?? r.klaretDato, KARENS_BOOKET_DAGE);
  return plusDage(r.klaretDato, KARENS_TALT_DAGE);
}

export type UfUdvalg = {
  plan: UfPlan;
  uge: string;
  runde: number;
  /** Den aktuelle rundes kopper efter planen (nye rækker har id "ny:<companyId>"). */
  kopper: UfRaekke[];
  /** Kunder i køen efter kopperne, i rækkefølge. */
  koe: string[];
};

/**
 * Lægger planen for sælgerens kopper.
 * - koe: sælgerens kunder, der opfylder reglerne lige nu, højeste omsætning først.
 * - Åbne rækker, hvis kunde ikke længere står i koe, erstattes af den næste.
 * - Første visning i en ny uge: åbne kunder bliver stående, og der fyldes op til fem.
 * - nyRunde virker kun, når alle kopper i den aktuelle runde er klaret.
 */
export function planlaegUgensFem(v: { raekker: UfRaekke[]; koe: string[]; today: string; nyRunde?: boolean }): UfUdvalg {
  const uge = ugeStart(v.today);
  const gyldige = new Set(v.koe);
  const plan: UfPlan = { slet: [], flyt: [], indsaet: [] };

  const aabne = v.raekker.filter((r) => !r.klaretDato);
  const blivende = aabne.filter((r) => gyldige.has(r.companyId));
  for (const r of aabne) if (!gyldige.has(r.companyId)) plan.slet.push(r.id);

  const ugens = v.raekker.filter((r) => r.ugeStart === uge && !plan.slet.includes(r.id));
  let runde = ugens.reduce((m, r) => Math.max(m, r.runde), 1);
  let iRunde = ugens.filter((r) => r.runde === runde);

  // Åbne kunder fra tidligere uger (eller tidligere runder) bliver stående i den aktuelle runde.
  const optaget = () => new Set(iRunde.map((r) => r.position));
  const ledig = () => {
    const o = optaget();
    for (let p = 1; p <= UGENS_ANTAL; p++) if (!o.has(p)) return p;
    return null;
  };
  const efterslaeb = blivende
    .filter((r) => r.ugeStart !== uge || r.runde !== runde)
    .sort((a, b) => a.ugeStart.localeCompare(b.ugeStart) || a.runde - b.runde || a.position - b.position);
  for (const r of efterslaeb) {
    const p = ledig();
    if (p == null) break;
    plan.flyt.push({ id: r.id, uge_start: uge, runde, position: p });
    iRunde.push({ ...r, ugeStart: uge, runde, position: p });
  }

  if (v.nyRunde && iRunde.length > 0 && iRunde.every((r) => r.klaretDato)) {
    runde += 1;
    iRunde = [];
  }

  // Kunder, der ikke må vælges: allerede i ugens kopper, eller klaret for nylig.
  const spaerret = new Set<string>([...ugens, ...iRunde].map((r) => r.companyId));
  for (const r of v.raekker) {
    const tilbage = tilbageIKoe(r);
    if (tilbage && v.today < tilbage) spaerret.add(r.companyId);
  }
  const rest = v.koe.filter((c) => !spaerret.has(c));
  while (rest.length) {
    const p = ledig();
    if (p == null) break;
    const companyId = rest.shift()!;
    plan.indsaet.push({ company_id: companyId, uge_start: uge, runde, position: p });
    iRunde.push({ id: `ny:${companyId}`, companyId, ugeStart: uge, runde, position: p, klaretDato: null, klaretType: null, opfoelgningDato: null });
  }

  return { plan, uge, runde, kopper: [...iRunde].sort((a, b) => a.position - b.position), koe: rest };
}

/* ───────── Tekster (faste skabeloner, kun fakta fra data) ───────── */

const TAL = ["nul", "én", "to", "tre", "fire", "fem"];
const talord = (n: number) => TAL[n] ?? String(n);
const stort = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "2,0 mio. kr." fra 1 mio.; ellers "877.000 kr." (afrundet til hele tusinder). */
export function beloebTekst(kr: number): string {
  if (kr >= 1_000_000) return `${(kr / 1_000_000).toLocaleString("da-DK", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mio. kr.`;
  const afrundet = kr >= 1000 ? Math.round(kr / 1000) * 1000 : Math.round(kr);
  return `${afrundet.toLocaleString("da-DK")} kr.`;
}

export function hilsen(fornavn: string | null, today: string): string {
  return `Goddag${fornavn ? `, ${fornavn}` : ""}. Det er ${ugedag(today)} i uge ${ugeNummer(today)}.`;
}

export type KopTekstData = { omsaetning: number; tidligste: string; klaret: boolean };

/** Forsidens store overskrift. Antal og beløb beregnes og passer også ved 1-4 kunder. */
export function overskrift(v: { runde: number; kopper: KopTekstData[]; today: string; flereIKoe: boolean }): string {
  const n = v.kopper.length;
  if (n === 0) return "Alle dine aftaler er på plads.";
  if (v.kopper.every((k) => k.klaret)) {
    return `Ugens ${talord(n)} er klaret. ${v.flereIKoe ? "Tag en kop kaffe, eller tag fem til." : "Tag en kop kaffe."}`;
  }
  const beloeb = beloebTekst(v.kopper.reduce((s, k) => s + k.omsaetning, 0));
  if (v.runde > 1) {
    return n === 1
      ? `Den næste kunde køber for ${beloeb} om året. Tag den, mens du er i gang.`
      : `De næste ${talord(n)} køber for ${beloeb} om året. Tag dem, mens du er i gang.`;
  }
  const alleUdloebet = v.kopper.every((k) => dageTil(k.tidligste, v.today) < 0);
  const hvem = n === 1 ? "Én kunde køber" : `${stort(talord(n))} kunder køber`;
  const ring = n === 1 ? "Ring til kunden i denne uge." : "Ring til dem i denne uge.";
  return alleUdloebet
    ? `${hvem} for ${beloeb} om året uden binding. ${ring}`
    : `${hvem} for ${beloeb} om året, og aftalen skal forlænges. ${ring}`;
}

/** Udløb i ord: "udløb for 4 måneder siden" / "udløber om 45 dage". */
export function udloebIOrd(bindingIso: string, today: string): string {
  const dage = dageTil(bindingIso, today);
  if (dage === 0) return "udløber i dag";
  if (dage > 0) return `udløber om ${dage} ${dage === 1 ? "dag" : "dage"}`;
  const siden = -dage;
  if (siden < 30) return `udløb for ${siden} ${siden === 1 ? "dag" : "dage"} siden`;
  const mdr = Math.max(1, Math.floor(siden / 30.4));
  if (mdr < 24) return `udløb for ${mdr} ${mdr === 1 ? "måned" : "måneder"} siden`;
  return `udløb for ${Math.floor(mdr / 12)} år siden`;
}

type TekstKunde = { omsaetning: number; tidligste: string; maskiner: { type: "leje" | "service" | null }[] };

function maskinerTekst(maskiner: TekstKunde["maskiner"]): string {
  const n = maskiner.length;
  const leje = maskiner.filter((m) => m.type === "leje").length;
  const service = maskiner.filter((m) => m.type === "service").length;
  if (leje === n) return n === 1 ? "én lejemaskine" : `${n} lejemaskiner`;
  if (service === n) return n === 1 ? "én maskine med serviceaftale" : `${n} maskiner med serviceaftale`;
  if (leje + service === n) return `${n} maskiner (${leje} leje, ${service} med serviceaftale)`;
  return n === 1 ? "én maskine med binding" : `${n} maskiner med binding`;
}

/** Én-to sætninger om, hvorfor kunden er med. */
export function hvorforTekst(k: TekstKunde, today: string): string {
  const n = k.maskiner.length;
  const foerste = k.omsaetning > 0 ? `Køber for ${beloebTekst(k.omsaetning)} om året og har ${maskinerTekst(k.maskiner)}.` : `Har ${maskinerTekst(k.maskiner)}.`;
  return `${foerste} ${n === 1 ? "Bindingen" : "Den første binding"} ${udloebIOrd(k.tidligste, today)}.`;
}

/** "Spørg om: …" – afhænger af leje eller serviceaftale og antal maskiner. */
export function spoergOmTekst(k: Pick<TekstKunde, "maskiner">): string {
  const n = k.maskiner.length;
  if (k.maskiner.some((m) => m.type === "leje")) {
    return n > 1 ? `én samlet aftale for alle ${n} maskiner` : "en ny lejeperiode på maskinen";
  }
  if (k.maskiner.some((m) => m.type === "service")) {
    return n > 1 ? "en ny serviceperiode, og om maskinerne skal skiftes ud" : "en ny serviceperiode, og om maskinen skal skiftes ud";
  }
  return n > 1 ? `en ny aftale for alle ${n} maskiner` : "en ny aftale på maskinen";
}

/** Kort kundenavn til koppen: uden selskabsform og højst 24 tegn. */
export function kortNavn(navn: string): string {
  const uden = navn
    .replace(/\s*[,/]?\s*\b(a\/s|aps|a\.m\.b\.a\.?|amba|i\/s|p\/s|k\/s|ivs|smba|s\.m\.b\.a\.?|fmba)\b\.?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const n = uden || navn.trim();
  return n.length > 24 ? `${n.slice(0, 23).trimEnd()}…` : n;
}

export function klaretTekst(type: "talt" | "booket" | null): string {
  return type === "talt" ? "Talt med" : type === "booket" ? "Booket" : "Ikke klaret";
}

/* ───────── Svar fra serveren ───────── */

export type UgensKop = {
  id: string;
  companyId: string;
  navn: string;
  kort: string;
  by: string | null;
  omsaetning: number;
  klaret: "talt" | "booket" | null;
  kanFortrydes: boolean;
  hvorfor: string | null;
  spoerg: string | null;
};

export type UgensFemSvar = {
  today: string;
  ugeNr: number;
  runde: number;
  overskrift: string;
  kopper: UgensKop[];
  klaretIUge: number;
  flereIKoe: boolean;
  naeste: { companyId: string; navn: string; by: string | null; maskiner: number; udloeb: string; udloebet: boolean; omsaetning: number }[];
  listeAntal: number;
  perioder: Record<ForlaengelsePeriode, number>;
  /** true, når kopperne er et beregnet eksempel, som ikke er gemt ("Se som"). */
  eksempel: boolean;
};

export type TeamSaelger = {
  id: string;
  navn: string;
  kopper: boolean[];
  klaretIUge: number;
  aabne: number;
  kunder: { id: string; companyId: string; navn: string; by: string | null; klaret: "talt" | "booket" | null; resultat: string | null; note: string | null; opfoelgning: string | null }[];
};


/* ───────── Kortets tilstand ───────── */

type KopTilstand = Pick<UgensKop, "id" | "klaret">;

/**
 * Hvilken kop der er valgt, og om feltet "Alle kopper er fyldt" vises.
 * Uden eget valg vælges den første åbne kop. Feltet vises altid, når alle er klaret – også mens en fyldt kop
 * er valgt for at fortryde – så "Giv mig fem nye" aldrig forsvinder.
 */
export function kortTilstand<T extends KopTilstand>(kopper: T[], valgtId: string | null): { valgt: T | null; alleKlaret: boolean } {
  const alleKlaret = kopper.length > 0 && kopper.every((k) => k.klaret);
  const valgt = kopper.find((k) => k.id === valgtId) ?? (alleKlaret ? null : (kopper.find((k) => !k.klaret) ?? null));
  return { valgt, alleKlaret };
}

/** En dialog hører til en åben kop: er kunden klaret eller væk (fx fra en anden fane), skal dialogen lukkes. */
export function stadigAaben<T extends KopTilstand>(kopper: T[], kop: T | null): T | null {
  return kop && kopper.some((k) => k.id === kop.id && !k.klaret) ? kop : null;
}
