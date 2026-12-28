/**
 * Frist på godkendte emner, talt i danske arbejdsdage (mandag-fredag uden helligdage).
 * Helligdage: nytårsdag, skærtorsdag, langfredag, påskedag, 2. påskedag, Kristi himmelfartsdag, pinsedag,
 * 2. pinsedag, juledag og 2. juledag. Store bededag er afskaffet. Grundlovsdag og juleaften er ikke helligdage.
 */

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const plus = (dato: string, dage: number): string => {
  const d = new Date(`${dato}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dage);
  return ymd(d);
};

/** Påskedag (Gauss/Meeus for den gregorianske kalender). */
export function paaskedag(aar: number): string {
  const a = aar % 19, b = Math.floor(aar / 100), c = aar % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const maaned = Math.floor((h + l - 7 * m + 114) / 31), dag = ((h + l - 7 * m + 114) % 31) + 1;
  return `${aar}-${String(maaned).padStart(2, "0")}-${String(dag).padStart(2, "0")}`;
}

export function helligdage(aar: number): Set<string> {
  const p = paaskedag(aar);
  return new Set([`${aar}-01-01`, plus(p, -3), plus(p, -2), p, plus(p, 1), plus(p, 39), plus(p, 49), plus(p, 50), `${aar}-12-25`, `${aar}-12-26`]);
}

export function erArbejdsdag(dato: string): boolean {
  const ugedag = new Date(`${dato}T00:00:00Z`).getUTCDay();
  return ugedag !== 0 && ugedag !== 6 && !helligdage(Number(dato.slice(0, 4))).has(dato);
}

/** Antal arbejdsdage efter `fra` til og med `til`. Selve godkendelsesdagen tæller ikke. */
export function arbejdsdageEfter(fra: string, til: string): number {
  let n = 0;
  for (let d = plus(fra, 1); d <= til; d = plus(d, 1)) if (erArbejdsdag(d)) n++;
  return n;
}

export const VARSEL_DAGE = 5;
export const FRIST_DAGE = 10;

export type AabentEmne = {
  id: string;
  navn: string;
  company_id: string | null;
  /** Godkendelsesdagen i Danmark, ÅÅÅÅ-MM-DD. */
  godkendt: string;
  fra_ringeliste: boolean;
  varslet: boolean;
  overskredet: boolean;
  modtager: string | null;
  /** Fra databasen: aaben = ingen kontakt endnu. */
  tilstand: "aaben" | "kontaktet" | "fjernet";
};

/** Hvad skal der ske i dag? Kun emner uden kontakt; hvert trin sker én gang. */
export function fristPlan(emner: AabentEmne[], idag: string): { varsl: string[]; udloebet: string[] } {
  const varsl: string[] = [];
  const udloebet: string[] = [];
  for (const e of emner) {
    if (e.tilstand !== "aaben" || e.overskredet) continue;
    const dage = arbejdsdageEfter(e.godkendt, idag);
    if (dage >= FRIST_DAGE) udloebet.push(e.id);
    else if (dage >= VARSEL_DAGE && !e.varslet) varsl.push(e.id);
  }
  return { varsl, udloebet };
}

const liste = (navne: string[]): string => (navne.length <= 5 ? navne.join(", ") : `${navne.slice(0, 5).join(", ")} og ${navne.length - 5} flere`);
const emner = (n: number): string => (n === 1 ? "1 emne" : `${n} emner`);

/** Dagens ene besked til administratoren, eller null når der intet er sket. Ingen interne ord. */
export function fristBesked(r: { varslet: { navn: string; modtager: string | null }[]; retur: { navn: string }[]; overskredet: { navn: string; modtager: string | null }[] }): string | null {
  const medHvem = (x: { navn: string; modtager: string | null }) => (x.modtager ? `${x.navn} (${x.modtager})` : x.navn);
  const dele: string[] = [];
  if (r.varslet.length) dele.push(`${emner(r.varslet.length)} er ikke kontaktet efter ${VARSEL_DAGE} arbejdsdage: ${liste(r.varslet.map(medHvem))}.`);
  if (r.retur.length) dele.push(`${emner(r.retur.length)} er gået tilbage til ringelisten efter ${FRIST_DAGE} arbejdsdage uden kontakt: ${liste(r.retur.map((x) => x.navn))}.`);
  if (r.overskredet.length) dele.push(`${emner(r.overskredet.length)} har overskredet fristen på ${FRIST_DAGE} arbejdsdage: ${liste(r.overskredet.map(medHvem))}.`);
  return dele.length ? `Oplagte emner: ${dele.join(" ")}` : null;
}
