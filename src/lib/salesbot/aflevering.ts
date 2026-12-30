import { erArbejdsdag } from "./arbejdsdage";
import { tidspunktStart } from "./godkend-visning";
import { REKLAME_SAELGER_TEKST } from "./kontrol";
import { kortNavn, type KundePaaVej } from "./kunder";
import type { OplagtEmne } from "./oplagte";

/**
 * Afleveringen: hvad SalesBot selv giver videre til sælgerne. Ren kode uden database.
 * - Nyt emne (ikke kunde): sælgeren i det distrikt, hvor virksomheden flytter hen (ellers hvor den ligger), på listen
 *   "Oplagte emner – <distrikt>". Reklamebeskyttede emner afleveres også, med teksten om at bruge netværket.
 * - Kunde uden KAM og offentlige kunder: kontoens sælger får opgaven (besked og opfølgning på kundekortet).
 * - KAM-kunde: KAM får opgaven, og sælgeren i det distrikt, hvor det sker, får en besked uden opgave – medmindre det er
 *   samme person.
 * Et fund, der ikke er kontrolleret mod kilden, afleveres aldrig. Intet havner hos administrator: mangler der en aktiv
 * modtager, venter posten med en kort årsag og prøves igen hver nat. Er kontakten "Aflever direkte til sælgerne"
 * slukket, gemmes beslutningen kun som "Ville være sendt til …".
 */

export type AfleverSlags = "emne" | "kunde" | "besked";
export type AfleverPost = {
  noegle: string; slags: AfleverSlags; navn: string; cvr: string | null; p: string | null; company_id: string | null;
  signal_ids: string[]; signal_id: string | null; modtager: string | null; modtager_navn: string | null; distrikt_navn: string | null;
  grund: string; tidspunkt: string | null;
  /** Hvorfor posten ikke kan afleveres endnu – ellers null. */
  venter: string | null;
  /** Emner: det, godkendelsen i databasen skal bruge. */
  emne?: Record<string, unknown>;
  /** Kunder og beskeder: selve beskeden; kunder også opfølgningsdatoen. */
  tekst?: string; dato?: string;
  /** Beskeder: hvem der har opgaven ("Anders Mohr har opgaven. Tal sammen."). */
  note?: string;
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

/** Beskeden til den lokale sælger: "<kunde>: <hvad der sker og hvornår>. <KAM-navn> har opgaven. Tal sammen." */
export function lokalBesked(navn: string, k: { tekst: string; tidspunkt: string | null }, kam: string): { tekst: string; note: string } {
  const kort = kortNavn(navn);
  const t = k.tekst.trim().replace(/[.\s]+$/, "");
  const hvornaar = k.tidspunkt && !t.toLowerCase().includes(k.tidspunkt.toLowerCase()) ? ` (${k.tidspunkt})` : "";
  const hvad = t.toLowerCase().startsWith(kort.toLowerCase()) ? t : `${kort}: ${t.replace(/^./, (c) => c.toLowerCase())}`;
  const note = `${kam} har opgaven. Tal sammen.`;
  return { tekst: `${hvad}${hvornaar}. ${note}`, note };
}

export function lavAfleverPlan(i: { a: OplagtEmne[]; kunder: KundePaaVej[]; idag: string }): AfleverPost[] {
  const ud: AfleverPost[] = [];
  for (const e of i.a) {
    // Ikke kontrolleret mod kilden – eller kontrollen var ikke sikker: afleveres aldrig.
    if (e.kontrol !== "ok") continue;
    const venter = !e.saelger_id || !e.saelger_aktiv ? `Distriktet ${e.distrikt_navn ?? ""} har ingen aktiv sælger`.replace(/\s+/g, " ")
      : !e.distrikt_id ? "Adressen hører ikke til et distrikt" : null;
    // Reklamebeskyttede emner afleveres til sælgeren med en tydelig tekst; de går aldrig til bureauet.
    const grund = e.reklame === "ja" ? `${e.grund.replace(/\s+$/, "")} ${REKLAME_SAELGER_TEKST}.` : e.grund;
    ud.push({
      noegle: `emne|${e.p}|${[...e.signal_ids].sort()[0] ?? ""}`, slags: "emne", navn: e.navn, cvr: e.cvr, p: e.p, company_id: null,
      signal_ids: e.signal_ids, signal_id: null, modtager: venter ? null : e.saelger_id, modtager_navn: e.saelger_navn, distrikt_navn: e.distrikt_navn,
      grund, tidspunkt: e.forventet, venter,
      emne: { p: e.p, modtager: e.saelger_id, klasse: "A", grund, kilde_url: e.kilde_url, kilde_dato: e.kilde_dato, distrikt_id: e.distrikt_id, distrikt_navn: e.distrikt_navn, tidligere_kunde: e.tidligere_kunde },
    });
  }
  for (const k of i.kunder) {
    if (k.kontrol !== "ok") continue;
    const konto = k.konti.find((x) => x.id === k.foreslaaet) ?? null;
    const a = konto?.ansvarlig ?? null;
    const faelles = { navn: k.navn, cvr: null, p: null, company_id: konto?.id ?? null, signal_ids: [k.signal_id], signal_id: k.signal_id, grund: k.tekst, tidspunkt: k.tidspunkt };
    ud.push({
      ...faelles, noegle: `kunde|${k.signal_id}`, slags: "kunde", modtager: a?.aktiv ? a.id : null, modtager_navn: a?.navn ?? null, distrikt_navn: null,
      venter: !konto ? "Kundekortet blev ikke fundet" : !a?.aktiv ? "Kunden har ingen aktiv ansvarlig sælger" : null,
      tekst: k.besked, dato: arbejdsdagFrem(i.idag, KUNDE_OPFOELGNING_DAGE),
    });
    // KAM har opgaven: sælgeren i det distrikt, hvor det sker, får en besked uden opgave. Samme person får kun opgaven.
    if (konto && a?.aktiv && a.rolle === "KAM" && k.lokal?.aktiv && k.lokal.id !== a.id) {
      ud.push({
        ...faelles, noegle: `besked|${k.signal_id}|${k.lokal.id}`, slags: "besked", modtager: k.lokal.id, modtager_navn: k.lokal.navn, distrikt_navn: k.lokal.distrikt_navn,
        venter: null, ...lokalBesked(k.navn, k, a.navn),
      });
    }
  }
  // Det, der sker først, afleveres først; ukendt tidspunkt sidst. Loftet pr. døgn rammer derfor de seneste.
  const start = (p: AfleverPost) => tidspunktStart(p.tidspunkt) ?? "9999";
  return ud.sort((x, y) => start(x).localeCompare(start(y)) || x.navn.localeCompare(y.navn, "da"));
}

export type AfleverLinje = {
  id: string; slags: AfleverSlags; tilstand: "ville" | "venter" | "afleveret" | "sprunget"; navn: string; modtager_navn: string | null;
  grund: string | null; forklaring: string | null; tidspunkt: string | null; company_id: string | null; opdateret_at: string;
  p_nummer?: string | null; signal_ids?: string[];
};
export const AFLEVER_SLAGS_TEKST: Record<AfleverSlags, string> = { emne: "Oplagt emne", kunde: "Opgave om kunde", besked: "Besked til lokal sælger" };
/** Er posten lagt til side (venter på en aktiv modtager eller kunne ikke afleveres)? */
export const erLagtTilSide = (l: Pick<AfleverLinje, "tilstand" | "forklaring">): boolean => l.tilstand === "venter" || l.tilstand === "sprunget" || (l.tilstand === "ville" && !!l.forklaring);
/** Linjen i Overblik: "Ville være sendt til Anders Mohr", "Afleveret til Mads Lund 4. januar" eller årsagen til, at posten er lagt til side. */
export function afleverStatus(l: Pick<AfleverLinje, "tilstand" | "modtager_navn" | "forklaring" | "opdateret_at">): string {
  const hvem = l.modtager_navn ?? "sælgeren";
  if (erLagtTilSide(l)) return `Lagt til side: ${(l.forklaring ?? "mangler en aktiv modtager").replace(/[.\s]+$/, "")}. Prøves igen hver nat.`;
  if (l.tilstand === "ville") return `Ville være sendt til ${hvem}`;
  return `Afleveret til ${hvem} ${new Date(l.opdateret_at).toLocaleDateString("da-DK", { day: "numeric", month: "long", timeZone: "Europe/Copenhagen" })}`;
}
