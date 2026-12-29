import { erArbejdsdag } from "./arbejdsdage";
import { tidspunktStart } from "./godkend-visning";
import type { KundePaaVej } from "./kunder";
import type { OplagtEmne } from "./oplagte";

/**
 * Afleveringen: hvad SalesBot selv giver videre til sælgerne. Ren kode uden database.
 * Emner og tidligere kunder lægges på distriktets liste "Oplagte emner – <distrikt>" hos distriktets sælger.
 * Nuværende kunder får aldrig en plads på en kontaktliste: den ansvarlige (KAM, ellers kontoens sælger) får en besked
 * og en opfølgning på kundekortet. Uden en aktiv modtager venter posten og vises for administrator.
 * Er kontakten "Aflever direkte til sælgerne" slukket, gemmes beslutningen kun som "Ville have sendt …".
 */

export type AfleverPost = {
  noegle: string; slags: "emne" | "kunde"; navn: string; cvr: string | null; p: string | null; company_id: string | null;
  signal_ids: string[]; signal_id: string | null; modtager: string | null; modtager_navn: string | null; distrikt_navn: string | null;
  grund: string; tidspunkt: string | null;
  /** Hvorfor posten ikke kan afleveres endnu – ellers null. */
  venter: string | null;
  /** Emner: det, godkendelsen i databasen skal bruge. */
  emne?: Record<string, unknown>;
  /** Kunder: beskeden og opfølgningsdatoen. */
  tekst?: string; dato?: string;
};

/** Datoen n danske arbejdsdage efter i dag. */
export function arbejdsdagFrem(idag: string, n: number): string {
  const d = new Date(`${idag}T00:00:00Z`);
  for (let rest = n; rest > 0; ) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (erArbejdsdag(d.toISOString().slice(0, 10))) rest--;
  }
  return d.toISOString().slice(0, 10);
}
/** Opfølgningen på kundekortet ligger 3 arbejdsdage frem. */
export const KUNDE_OPFOELGNING_DAGE = 3;

export function lavAfleverPlan(i: { a: OplagtEmne[]; kunder: KundePaaVej[]; idag: string }): AfleverPost[] {
  const ud: AfleverPost[] = [];
  for (const e of i.a) {
    const venter = e.reklame === "ja" ? "Virksomheden er reklamebeskyttet – en administrator skal tage stilling"
      : !e.saelger_id || !e.saelger_aktiv ? `Distriktet ${e.distrikt_navn ?? ""} har ingen aktiv sælger`.replace(/\s+/g, " ")
      : !e.distrikt_id ? "Adressen hører ikke til et distrikt" : null;
    ud.push({
      noegle: `emne|${e.p}|${[...e.signal_ids].sort()[0] ?? ""}`, slags: "emne", navn: e.navn, cvr: e.cvr, p: e.p, company_id: null,
      signal_ids: e.signal_ids, signal_id: null, modtager: venter ? null : e.saelger_id, modtager_navn: e.saelger_navn, distrikt_navn: e.distrikt_navn,
      grund: e.grund, tidspunkt: e.forventet, venter,
      emne: { p: e.p, modtager: e.saelger_id, klasse: "A", grund: e.grund, kilde_url: e.kilde_url, kilde_dato: e.kilde_dato, distrikt_id: e.distrikt_id, distrikt_navn: e.distrikt_navn, tidligere_kunde: e.tidligere_kunde },
    });
  }
  for (const k of i.kunder) {
    const konto = k.konti.find((x) => x.id === k.foreslaaet) ?? null;
    const a = konto?.ansvarlig ?? null;
    ud.push({
      noegle: `kunde|${k.signal_id}`, slags: "kunde", navn: k.navn, cvr: null, p: null, company_id: konto?.id ?? null,
      signal_ids: [k.signal_id], signal_id: k.signal_id, modtager: a?.aktiv ? a.id : null, modtager_navn: a?.navn ?? null, distrikt_navn: null,
      grund: k.tekst, tidspunkt: k.tidspunkt, venter: !konto ? "Kundekortet blev ikke fundet" : !a?.aktiv ? "Kunden har ingen aktiv ansvarlig sælger" : null,
      tekst: k.besked, dato: arbejdsdagFrem(i.idag, KUNDE_OPFOELGNING_DAGE),
    });
  }
  // Det, der sker først, afleveres først; ukendt tidspunkt sidst. Loftet pr. døgn rammer derfor de seneste.
  const start = (p: AfleverPost) => tidspunktStart(p.tidspunkt) ?? "9999";
  return ud.sort((x, y) => start(x).localeCompare(start(y)) || x.navn.localeCompare(y.navn, "da"));
}

export type AfleverLinje = {
  id: string; slags: "emne" | "kunde"; tilstand: "ville" | "venter" | "afleveret" | "sprunget"; navn: string; modtager_navn: string | null;
  grund: string | null; forklaring: string | null; tidspunkt: string | null; company_id: string | null; opdateret_at: string;
};
/** Linjen på Godkend emner: "Ville have sendt: EG til Ole Reher, fordi …". */
export function afleverTekst(l: Pick<AfleverLinje, "tilstand" | "navn" | "modtager_navn" | "grund" | "forklaring">): string {
  const fordi = l.grund ? `, fordi: ${l.grund.replace(/[.\s]+$/, "")}` : "";
  const hvem = l.modtager_navn ? ` til ${l.modtager_navn}` : "";
  if (l.tilstand === "ville") return l.forklaring ? `Ville have ventet med ${l.navn}: ${l.forklaring}.` : `Ville have sendt: ${l.navn}${hvem}${fordi}.`;
  if (l.tilstand === "venter") return `Venter: ${l.navn}. ${l.forklaring ?? "Mangler en aktiv modtager"}.`;
  if (l.tilstand === "sprunget") return `Ikke afleveret: ${l.navn}. ${l.forklaring ?? ""}`.trim();
  return `Afleveret: ${l.navn}${hvem}${fordi}.`;
}
