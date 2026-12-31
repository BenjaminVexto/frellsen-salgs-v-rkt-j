import type { OplagtEmne } from "./oplagte";
import type { KundePaaVej } from "./kunder";
import type { KoerselLog } from "./soegning";
import { TJEK_PLAN_TEKST } from "./signaler";
import { danskDato } from "./emner";

/**
 * Siden "Godkend emner": kun visning. Her samles de tre slags, administratoren skal tage stilling til, i én liste,
 * og her ligger sortering, filtre og de korte tekster. Ingen regler, styrke eller godkendelse afgøres her.
 */

export type Uklar = {
  id: string; navn: string; by: string | null; tekst: string; kilde_url: string | null; kilde_dato: string | null; oprettet_at: string;
  forslag: { cvr: string; navn: string; by: string | null }[];
  /** Det, botten selv har prøvet, før fundet gik til administrator. */
  proevet?: string[];
};
export type Slags = "oplagt" | "kunde" | "afklares" | "senere" | "hold";
type Faelles = { noegle: string; navn: string; grund: string; tidspunkt: string | null; start: string | null; nyeste: string };
export type Kort =
  | (Faelles & { slags: "oplagt" | "senere" | "hold"; emne: OplagtEmne })
  | (Faelles & { slags: "kunde"; kunde: KundePaaVej })
  | (Faelles & { slags: "afklares"; uklar: Uklar });

export const SLAGS_TEKST: Record<Slags, string> = { oplagt: "Oplagt emne", kunde: "Kunde på vej", afklares: "Hvem er det?", senere: "Kommer senere", hold: "Hold øje" };

const MD = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
const to = (n: number) => String(n).padStart(2, "0");

/** Begyndelsen af det oplyste tidspunkt ("12. februar 2027", "februar 2027", "1. kvartal 2027", "2. halvår 2027", "2027") – kun til sortering. */
export function tidspunktStart(tekst: string | null | undefined): string | null {
  const t = (tekst ?? "").trim().toLowerCase();
  let m = t.match(/^(\d{1,2})\. ([a-zæøå]+) (20\d{2})$/);
  if (m && MD.includes(m[2] ?? "")) return `${m[3]}-${to(MD.indexOf(m[2] ?? "") + 1)}-${to(Number(m[1]))}`;
  m = t.match(/^([a-zæøå]+) (20\d{2})$/);
  if (m && MD.includes(m[1] ?? "")) return `${m[2]}-${to(MD.indexOf(m[1] ?? "") + 1)}-01`;
  m = t.match(/^([1-4])\. kvartal (20\d{2})$/);
  if (m) return `${m[2]}-${to(Number(m[1]) * 3 - 2)}-01`;
  m = t.match(/^([12])\. halvår (20\d{2})$/);
  if (m) return `${m[2]}-${to(Number(m[1]) * 6 - 5)}-01`;
  m = t.match(/^sommeren (20\d{2})$/);
  if (m) return `${m[1]}-06-01`;
  m = t.match(/^vinteren (20\d{2})\/\d{2}$/);
  if (m) return `${m[1]}-12-01`;
  m = t.match(/^slutningen af (20\d{2})$/);
  if (m) return `${m[1]}-12-01`;
  m = t.match(/^midt i (20\d{2})$/);
  if (m) return `${m[1]}-04-01`;
  m = t.match(/^(20\d{2})$/);
  return m ? `${m[1]}-01-01` : null;
}

/** Tidspunktet øverst til højre på kortet: "Februar 2027", "1. halvår 2027" eller "Ukendt tidspunkt". */
export function tidspunktOverskrift(tekst: string | null | undefined): string {
  const t = (tekst ?? "").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "Ukendt tidspunkt";
}

const emneKort = (slags: "oplagt" | "senere" | "hold", e: OplagtEmne): Kort =>
  ({ slags, noegle: `e:${e.p}`, navn: e.navn, grund: e.grund, tidspunkt: e.forventet, start: tidspunktStart(e.forventet), nyeste: e.nyeste, emne: e });

/** Det, der sker først, øverst; ukendt tidspunkt sidst. Ved lighed det nyeste fund først, så navnet. */
export function sorterEfterTidspunkt(kort: Kort[]): Kort[] {
  return [...kort].sort((a, b) =>
    Number(a.start === null) - Number(b.start === null) || (a.start ?? "").localeCompare(b.start ?? "") || b.nyeste.localeCompare(a.nyeste) || a.navn.localeCompare(b.navn, "da"));
}

/** "Klar til dig": oplagte emner, kunder på vej og fund, der skal afklares, i én liste. */
export function klarKort(i: { a: OplagtEmne[]; kunder: KundePaaVej[]; uklare: Uklar[] }): Kort[] {
  return sorterEfterTidspunkt([
    ...i.a.map((e) => emneKort("oplagt", e)),
    ...i.kunder.map((k): Kort => ({ slags: "kunde", noegle: `k:${k.signal_id}`, navn: k.navn, grund: k.tekst, tidspunkt: k.tidspunkt, start: tidspunktStart(k.tidspunkt), nyeste: k.fundet_at.slice(0, 10), kunde: k })),
    ...i.uklare.map((u): Kort => ({ slags: "afklares", noegle: `u:${u.id}`, navn: u.navn, grund: u.tekst, tidspunkt: null, start: null, nyeste: u.oprettet_at.slice(0, 10), uklar: u })),
  ]);
}
export const senereKort = (senere: OplagtEmne[]): Kort[] => sorterEfterTidspunkt(senere.map((e) => emneKort("senere", e)));
/** "Hold øje": nyeste først. */
export const holdKort = (b: OplagtEmne[]): Kort[] => b.map((e) => emneKort("hold", e)).sort((x, y) => y.nyeste.localeCompare(x.nyeste) || x.navn.localeCompare(y.navn, "da"));
export const HOLD_SIDE = 25;

export type Vis = "oplagte" | "kunder" | "afklares";
const VIS_SLAGS: Record<Vis, Slags> = { oplagte: "oplagt", kunder: "kunde", afklares: "afklares" };
export const VIS_TEKST: Record<Vis, string> = { oplagte: "Oplagte", kunder: "Kunder", afklares: "Skal afklares" };
/** De slags, listen indeholder; filteret vises kun, når der er mere end én. */
export function slagsIListen(kort: Kort[]): Vis[] {
  return (Object.keys(VIS_SLAGS) as Vis[]).filter((v) => kort.some((k) => k.slags === VIS_SLAGS[v]));
}
/**
 * Filter på slags og distrikt. Kunder på vej og fund, der skal afklares, har intet distrikt og vises derfor kun under
 * "Alle distrikter"; `skjult` fortæller, hvor mange distriktsfilteret gemmer af dem.
 */
export function filtrerKort(kort: Kort[], vis: Vis | null, distrikt: string | null): { vist: Kort[]; skjult: number } {
  const slags = vis ? kort.filter((k) => k.slags === VIS_SLAGS[vis]) : kort;
  if (!distrikt) return { vist: slags, skjult: 0 };
  const vist = slags.filter((k) => "emne" in k && k.emne.distrikt_id === distrikt);
  return { vist, skjult: slags.filter((k) => !("emne" in k)).length };
}

export type Fane = "senere" | "hold-oeje";
export type GodkendSoeg = { fane?: Fane; vis?: Vis; distrikt?: string };
/** Adressens valg. Gamle links virker: ?fane=naesten åbner Hold øje, og ?fane=kunder åbner Klar til dig med kun kunderne. */
export function laesGodkendSoeg(s: Record<string, unknown>): GodkendSoeg {
  const f = s["fane"];
  const fane: Fane | undefined = f === "senere" ? "senere" : f === "hold-oeje" || f === "naesten" ? "hold-oeje" : undefined;
  const v = s["vis"];
  const vis: Vis | undefined = fane ? undefined : f === "kunder" ? "kunder" : v === "oplagte" || v === "kunder" || v === "afklares" ? v : undefined;
  const distrikt = typeof s["distrikt"] === "string" && s["distrikt"] ? s["distrikt"] : undefined;
  return { ...(fane ? { fane } : {}), ...(vis ? { vis } : {}), ...(distrikt ? { distrikt } : {}) };
}

const KBH = "Europe/Copenhagen";
/** Linjen under overskriften: "Søgt i nat kl. 05.22", antal fund og hvor mange dele der prøves igen. Null, når der aldrig er søgt. */
export function soegelinje(k: Pick<KoerselLog, "type" | "tidspunkt" | "taelling" | "distrikter"> | null, nu: Date): { tekst: string; fund: number; fejl: string | null } | null {
  if (!k) return null;
  const t = new Date(k.tidspunkt);
  const kl = new Intl.DateTimeFormat("da-DK", { timeZone: KBH, hour: "2-digit", minute: "2-digit" }).format(t);
  const idag = danskDato(t) === danskDato(nu);
  const dag = new Intl.DateTimeFormat("da-DK", { timeZone: KBH, day: "numeric", month: "long" }).format(t);
  const fejl = k.distrikter.filter((d) => d.tilstand === "fejl").length;
  return {
    tekst: idag ? `Søgt ${k.type === "nat" ? "i nat" : "i dag"} kl. ${kl}` : `Søgt ${dag} kl. ${kl}`,
    fund: k.taelling.fund,
    fejl: fejl ? `${fejl} ${fejl === 1 ? "område" : "områder"} prøves igen` : null,
  };
}

/** Der søges natten før hverdage kl. 5: "i nat", når i morgen er en hverdag, ellers "natten til mandag". */
export function naesteSoegningTekst(nu: Date): string {
  const ugedag = new Intl.DateTimeFormat("en-US", { timeZone: KBH, weekday: "short" }).format(nu);
  return ugedag === "Fri" || ugedag === "Sat" ? "natten til mandag kl. 5" : "i nat kl. 5";
}

export const fornavn = (navn: string | null | undefined): string => (navn ?? "").trim().split(/\s+/)[0] ?? "";

/** Det, der altid står synligt på et emnekort, når det gælder. Resten af mærkerne ligger under "Flere oplysninger". */
export function synligeMaerker(e: Pick<OplagtEmne, "reklame" | "ringeliste" | "maerker" | "kilde_dato">): { synlige: string[]; oevrige: string[] } {
  const synlige = [
    ...(e.reklame === "ja" ? ["Reklamebeskyttet"] : []),
    ...(e.ringeliste ? [`Hos bureauet: ${e.ringeliste}`] : []),
    ...(e.maerker.includes(TJEK_PLAN_TEKST) ? [TJEK_PLAN_TEKST] : []),
    ...(e.kilde_dato ? [] : ["Kilden har ingen dato"]),
  ];
  return { synlige, oevrige: e.maerker.filter((m) => m !== TJEK_PLAN_TEKST) };
}
