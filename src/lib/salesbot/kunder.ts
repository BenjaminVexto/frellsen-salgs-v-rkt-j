import { erUdbudskunde } from "@/lib/kam";
import { kontrolTilstand, type KontrolTilstand } from "./kontrol";
import { signalStyrke, STED_TYPER, tidspunktTekst, tjekPlan, TJEK_PLAN_TEKST, type Signal } from "./signaler";

/**
 * "Kunder på vej": stærke fund om NUVÆRENDE kunder (aktiv, sovende, servicekunde – også på en anden konto med samme
 * CVR-nummer). De bliver aldrig et emne, lægges aldrig på en kontaktliste eller hos bureauet, og intet sendes
 * automatisk: en administrator giver sælgeren besked eller fjerner fundet. Kunden kontaktes aldrig herfra.
 */

export type KundeKonto = {
  id: string; cvr: string | null; navn: string; by: string | null; postnr: string | null; kundetype: string;
  segment1: string | null; segment2: string | null; segment3: string | null; seneste_koeb: string | null;
  saelger_id: string | null; saelger_navn: string | null; saelger_aktiv: boolean; ikke_kontakt: boolean;
};
export type Ansvarlig = { id: string; navn: string; aktiv: boolean; rolle: "KAM" | "Sælger" };
export type KundeKontoVist = {
  id: string; navn: string; by: string | null; kundetype: string; seneste_koeb: string | null; udbud: boolean;
  /** KAM, hvis kunden har en; ellers kontoens sælger. Null, når ingen af dem findes. */
  ansvarlig: Ansvarlig | null;
};
export type KundePaaVej = {
  signal_id: string; navn: string; tekst: string; tidspunkt: string | null; kilde_url: string | null; kilde_dato: string | null;
  maerker: string[]; konti: KundeKontoVist[];
  /** Den mest relevante konto: samme by som den gamle adresse, ellers seneste køb. */
  foreslaaet: string;
  /** Forslag til beskeden, på almindeligt dansk uden interne ord. Administratoren kan rette den. */
  besked: string;
  fundet_at: string;
  /** Er fundet kontrolleret mod kilden? Ellers må det ikke afleveres. */
  kontrol: KontrolTilstand;
  /** Sælgeren i det distrikt, hvor det sker (det nye sted, ellers kundens adresse). Får en besked, når KAM har opgaven. */
  lokal: LokalSaelger | null;
};
export type LokalSaelger = { id: string; navn: string; aktiv: boolean; distrikt_navn: string | null };

export const KUNDETYPE_TEKST: Record<string, string> = { aktiv_kunde: "Aktiv kunde", sovende_kunde: "Sovende kunde", servicekunde: "Servicekunde" };
const norm = (v: unknown): string => String(v ?? "").toLowerCase().replace(/\./g, "").replace(/aa/g, "å").replace(/\s+(k|v|ø|n|s|c|m|nv|sv|sø|nø|j)$/i, "").replace(/\s+/g, " ").trim();

/** Den mest relevante konto: samme by som den gamle adresse – ellers den med seneste køb. Ved lighed den første. */
export function vaelgKonto<T extends Pick<KundeKonto, "id" | "by" | "seneste_koeb">>(konti: T[], gammelBy: unknown): T | null {
  const by = norm(gammelBy);
  const nyeste = (l: T[]) => [...l].sort((a, b) => (b.seneste_koeb ?? "").localeCompare(a.seneste_koeb ?? "") || a.id.localeCompare(b.id))[0] ?? null;
  const iByen = by ? konti.filter((k) => norm(k.by) === by) : [];
  return nyeste(iByen.length ? iByen : konti);
}

const AFSLUTNING: Record<string, string> = {
  ombygning: "Kontakt kunden om kaffeløsningen i de nye lokaler.",
  sammenlaegning: "Kontakt kunden om kaffe på den samlede adresse.",
};
/**
 * Beskeden til sælgeren: "EG flytter hovedkontor til Nordhavn i februar 2027. Kontakt kunden om kaffe på den nye adresse."
 * Bygget af fundets egen sætning; ingen interne ord.
 */
export const kortNavn = (navn: string): string => navn.replace(/\s+(a\/s|aps|i\/s|k\/s|p\/s|amba|a\.m\.b\.a\.?)$/i, "").trim() || navn.trim();
export function kundeBesked(navn: string, s: Pick<Signal, "type" | "tekst">): string {
  const kort = kortNavn(navn);
  const t = s.tekst.trim().replace(/[.\s]+$/, "");
  const medNavn = t.toLowerCase().startsWith(kort.toLowerCase()) ? t : `${kort} ${t.replace(/^./, (c) => c.toLowerCase())}`;
  return `${medNavn}. ${AFSLUTNING[s.type] ?? "Kontakt kunden om kaffe på den nye adresse."}`;
}

/** Hører signalet til under Kunder på vej i dag? Kun stærke fund om stedet, mærket som kundefund, som ingen har taget stilling til. */
export function erKundePaaVej(s: Signal, idag: string, mdr?: number): boolean {
  return s.kilde === "nyhed" && s.data?.["kunde"] === true && !s.behandling && STED_TYPER.includes(s.type) && signalStyrke(s, idag, mdr) === "staerk";
}

export function bygKunderPaaVej(i: {
  signaler: Signal[]; konti: KundeKonto[]; idag: string;
  /** KAM for en konto (samme regel som på kundekortet), eller null. */
  kam: (k: KundeKonto) => { id: string; navn: string; aktiv: boolean } | null;
  handlMaaneder?: number;
  /** Sælgeren i distriktet, hvor det sker – eller null. */
  lokal?: (s: Signal) => LokalSaelger | null;
}): KundePaaVej[] {
  const ud: KundePaaVej[] = [];
  for (const s of i.signaler) {
    if (!erKundePaaVej(s, i.idag, i.handlMaaneder)) continue;
    // Kundestatus tjekkes igen ved læsning: kun konti, der stadig er kunder, og som må kontaktes.
    const konti = i.konti.filter((k) => !k.ikke_kontakt && ((s.cvr && k.cvr === s.cvr) || (!!s.company_id && k.id === s.company_id)));
    const valgt = vaelgKonto(konti, s.data?.["by"]);
    if (!valgt) continue;
    const vist = konti.map((k): KundeKontoVist => {
      const kam = i.kam(k);
      const ansvarlig: Ansvarlig | null = kam ? { ...kam, rolle: "KAM" } : k.saelger_id ? { id: k.saelger_id, navn: k.saelger_navn ?? "Uden navn", aktiv: k.saelger_aktiv, rolle: "Sælger" } : null;
      return { id: k.id, navn: k.navn, by: k.by, kundetype: KUNDETYPE_TEKST[k.kundetype] ?? "Kunde", seneste_koeb: k.seneste_koeb, udbud: erUdbudskunde(k.segment3), ansvarlig };
    }).sort((a, b) => Number(b.id === valgt.id) - Number(a.id === valgt.id) || a.navn.localeCompare(b.navn, "da"));
    const navn = s.navn?.trim() || valgt.navn;
    ud.push({
      signal_id: s.id, navn, tekst: s.tekst, tidspunkt: tidspunktTekst(s), kilde_url: s.kilde_url, kilde_dato: s.kilde_dato,
      maerker: [...(vist.some((k) => k.udbud) ? ["Udbud"] : []), ...(tjekPlan(s, i.idag, i.handlMaaneder) ? [TJEK_PLAN_TEKST] : [])],
      konti: vist, foreslaaet: valgt.id, besked: kundeBesked(navn, s), fundet_at: s.oprettet_at,
      kontrol: kontrolTilstand([s]), lokal: i.lokal?.(s) ?? null,
    });
  }
  return ud.sort((a, b) => b.fundet_at.localeCompare(a.fundet_at));
}
