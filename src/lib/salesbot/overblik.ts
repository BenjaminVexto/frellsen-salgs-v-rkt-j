import { AFLEVER_SLAGS_TEKST, afleverStatus, type AfleverLinje, type AfleverPost } from "./aflevering";
import { tidspunktStart, type Uklar } from "./godkend-visning";
import type { KundePaaVej } from "./kunder";
import { KUNDE_MAERKE, tidligereKundeTekst, type OplagtEmne } from "./oplagte";
import { TJEK_PLAN_TEKST } from "./signaler";

/**
 * Siden "Overblik" (kun til at se): hvad er afleveret, til hvem og hvornår – eller, når kontakten er slukket, hvad der
 * ville være sendt –, hvad kommer senere, hvad holdes der øje med, og hvad er lagt til side med en årsag. Ingen regler
 * afgøres her: listerne, planen og afleveringerne kommer færdige fra serveren.
 */

export type Fjern = { p: string } | { signal_id: string } | { uklar_id: string };
export type OverblikPost = {
  noegle: string; slags: string; navn: string; grund: string; tidspunkt: string | null;
  /** "Ville være sendt til Anders Mohr", "Afleveret til … 4. januar" eller årsagen til, at posten er lagt til side. */
  status: string;
  sted: string | null; company_id: string | null; kilde_url: string | null; maerker: string[];
  /** Det, nødbremsen "Fjern" virker på – null, når posten ikke kan fjernes (fx allerede afleveret). */
  fjern: Fjern | null;
};
export type PlanLinje = Pick<AfleverPost, "noegle" | "slags" | "navn" | "grund" | "tidspunkt" | "modtager_navn" | "venter" | "p" | "signal_id" | "company_id" | "distrikt_navn">;
export type Overblik = { sendt: OverblikPost[]; senere: OverblikPost[]; hold: OverblikPost[]; tilSide: OverblikPost[] };

const efterTid = <T extends { navn: string }>(l: T[], tid: (x: T) => string | null): T[] =>
  [...l].sort((x, y) => (tidspunktStart(tid(x)) ?? "9999").localeCompare(tidspunktStart(tid(y)) ?? "9999") || x.navn.localeCompare(y.navn, "da"));
const KONTROL_STATUS = { mangler: "Venter på kontrol mod kilden – tjekkes næste nat", usikker: "Lagt til side: kontrollen mod kilden var ikke sikker" } as const;

export function bygOverblik(i: {
  direkte: boolean; a: OplagtEmne[]; b: OplagtEmne[]; senere: OplagtEmne[]; kunder: KundePaaVej[]; uklare: Uklar[]; plan: PlanLinje[]; afleveringer: (AfleverLinje & { noegle?: string })[];
}): Overblik {
  const emne = (e: OplagtEmne, status: string): OverblikPost => ({
    noegle: `e:${e.p}`, slags: e.maerker.includes(KUNDE_MAERKE) ? "Kunde" : "Emne", navn: e.navn, grund: e.grund, tidspunkt: e.forventet, status,
    sted: [e.by, e.distrikt_navn].filter(Boolean).join(", ") || null, company_id: null, kilde_url: e.kilde_url,
    maerker: [
      ...(e.tidligere_kunde ? [tidligereKundeTekst(e.seneste_koeb)] : []), ...(e.reklame === "ja" ? ["Reklamebeskyttet"] : []), ...(e.ringeliste ? [`Hos bureauet: ${e.ringeliste}`] : []),
      ...(e.maerker.includes(TJEK_PLAN_TEKST) ? [TJEK_PLAN_TEKST] : []), ...(e.kilde_dato ? [] : ["Kilden har ingen dato"]),
    ],
    fjern: { p: e.p },
  });
  const prP = new Map(i.a.map((e) => [e.p, e]));
  const prSignal = new Map(i.kunder.map((k) => [k.signal_id, k]));
  const afleveret = new Set(i.afleveringer.filter((l) => l.tilstand === "afleveret").map((l) => l.noegle ?? ""));
  const fraPlan = (p: PlanLinje): OverblikPost => {
    const e = p.p ? prP.get(p.p) : undefined;
    const hvem = p.modtager_navn ?? "sælgeren";
    return {
      noegle: `p:${p.noegle}`, slags: AFLEVER_SLAGS_TEKST[p.slags], navn: p.navn, grund: p.grund, tidspunkt: p.tidspunkt,
      status: p.venter ? `Lagt til side: ${p.venter}. Prøves igen hver nat.` : i.direkte ? `Sendes til ${hvem} ved næste kørsel` : `Ville være sendt til ${hvem}`,
      sted: p.distrikt_navn ?? null, company_id: p.company_id, kilde_url: e?.kilde_url ?? (p.signal_id ? prSignal.get(p.signal_id)?.kilde_url : null) ?? null,
      maerker: e?.reklame === "ja" ? ["Reklamebeskyttet"] : [],
      fjern: p.slags === "emne" && p.p ? { p: p.p } : p.slags === "kunde" && p.signal_id ? { signal_id: p.signal_id } : null,
    };
  };
  const fraLinje = (l: AfleverLinje): OverblikPost => ({
    noegle: `l:${l.id}`, slags: AFLEVER_SLAGS_TEKST[l.slags], navn: l.navn, grund: l.grund ?? "", tidspunkt: l.tidspunkt,
    status: l.tilstand === "sprunget" ? `Ikke afleveret: ${(l.forklaring ?? "ukendt årsag").replace(/[.\s]+$/, "")}.` : afleverStatus(l),
    sted: null, company_id: l.company_id, kilde_url: null, maerker: [], fjern: null,
  });
  const aabne = i.plan.filter((p) => !afleveret.has(p.noegle));
  const nyeste = (l: AfleverLinje[]) => [...l].sort((x, y) => y.opdateret_at.localeCompare(x.opdateret_at));
  return {
    sendt: [...efterTid(aabne.filter((p) => !p.venter), (p) => p.tidspunkt).map(fraPlan), ...nyeste(i.afleveringer.filter((l) => l.tilstand === "afleveret")).map(fraLinje)],
    senere: efterTid(i.senere, (e) => e.forventet).map((e) => emne(e, "Bliver selv til en opgave, når tiden er inde")),
    hold: [...i.b].sort((x, y) => y.nyeste.localeCompare(x.nyeste) || x.navn.localeCompare(y.navn, "da")).map((e) => emne(e, "Holdes der øje med")),
    tilSide: [
      ...efterTid(aabne.filter((p) => !!p.venter), (p) => p.tidspunkt).map(fraPlan),
      ...nyeste(i.afleveringer.filter((l) => l.tilstand === "sprunget")).map(fraLinje),
      ...i.a.filter((e) => e.kontrol !== "ok").map((e) => emne(e, KONTROL_STATUS[e.kontrol as "mangler" | "usikker"])),
      ...i.kunder.filter((k) => k.kontrol !== "ok").map((k): OverblikPost => ({
        noegle: `k:${k.signal_id}`, slags: "Kunde", navn: k.navn, grund: k.tekst, tidspunkt: k.tidspunkt, status: KONTROL_STATUS[k.kontrol as "mangler" | "usikker"],
        sted: null, company_id: k.foreslaaet, kilde_url: k.kilde_url, maerker: k.maerker, fjern: { signal_id: k.signal_id },
      })),
      ...i.uklare.map((u): OverblikPost => ({
        noegle: `u:${u.id}`, slags: "Fund uden virksomhed", navn: u.navn, grund: u.tekst, tidspunkt: null,
        status: `Lagt til side: virksomheden kunne ikke findes efter tre nætter${u.proevet?.length ? ` (${u.proevet.at(-1)})` : ""}.`,
        sted: u.by, company_id: null, kilde_url: u.kilde_url, maerker: [], fjern: { uklar_id: u.id },
      })),
    ],
  };
}

export type OverblikFane = "senere" | "hold-oeje" | "til-side";
/** Adressens valg. Gamle links virker: ?fane=naesten åbner Hold øje; alt andet åbner den første fane. */
export function laesOverblikSoeg(s: Record<string, unknown>): { fane?: OverblikFane } {
  const f = s["fane"];
  const fane: OverblikFane | undefined = f === "senere" ? "senere" : f === "hold-oeje" || f === "naesten" ? "hold-oeje" : f === "til-side" ? "til-side" : undefined;
  return fane ? { fane } : {};
}
