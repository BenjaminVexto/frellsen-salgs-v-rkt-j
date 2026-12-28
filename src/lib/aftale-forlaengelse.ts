/**
 * "Aftaler der skal forlænges" på forsiden: rene regler uden databaseadgang.
 *
 * - Periode pr. maskine ud fra binding_ophor: udløbet, 0-90 dage, 91-180 dage.
 * - Sælger afgøres på LOKATIONEN (locations.saelger_user_id), og kun når den
 *   er tom, bruges companies.assigned_to.
 * - En status gælder kun den bindingsdato, den blev sat på.
 * - Maskiner under en hovedaftale med "Kontakt ikke kunden ved maskinudløb"
 *   vises aldrig (reglen i master-agreement.ts).
 */
import { undertrykkelseForKunde, type AftaleRegel } from "./master-agreement";

export type ForlaengelsePeriode = "udloebet" | "0-90" | "91-180";
export const FORLAENGELSE_PERIODER: ForlaengelsePeriode[] = ["udloebet", "0-90", "91-180"];

/** Startfiltre fra et link (?perioder=0-90,91-180); ukendte værdier ignoreres. */
export function startPerioder(perioder: string | undefined): ForlaengelsePeriode[] {
  return (perioder ?? "").split(",").filter((p): p is ForlaengelsePeriode => (FORLAENGELSE_PERIODER as string[]).includes(p));
}
export const FORLAENGELSE_PERIODE_LABEL: Record<ForlaengelsePeriode, string> = {
  udloebet: "Udløbet",
  "0-90": "0-90 dage",
  "91-180": "3-6 måneder",
};
export const FORLAENGELSE_DAGE = 180;

export type ForlaengelseStatus = "i_gang" | "kontaktet" | "afventer_kunde" | "fornyet" | "tabt";

/** Rå række fra SQL-funktionen forlaengelse_maskiner. */
export type RaaMaskine = {
  serienr: string;
  binding_ophor: string;
  machine_type: string | null;
  agreement_type: string | null;
  location_id: string;
  lok_adresse: string | null;
  lok_zip: string | null;
  lok_by: string | null;
  lok_saelger: string | null;
  afdeling_nr: number | null;
  company_id: string;
  company_navn: string;
  company_by: string | null;
  company_saelger: string | null;
  segment_1: string | null;
  segment_2: string | null;
  status: string | null;
  status_binding: string | null;
  /** location_equipment_units.udstyr_type (leje_binding, kunde_ejet …); flettes på af serveren. */
  udstyr_type?: string | null;
};

export type MaskinType = "leje" | "service";

/** Leje (også udlån) eller kundeejet maskine med serviceaftale. */
export function maskinTypeFra(udstyrType: string | null | undefined): MaskinType | null {
  if (!udstyrType) return null;
  return udstyrType === "kunde_ejet" ? "service" : "leje";
}

/** "Leje", "Service" eller "Leje og service" for en kundes maskiner. */
export function typeTekst(maskiner: { type: MaskinType | null }[]): string | null {
  const leje = maskiner.some((m) => m.type === "leje");
  const service = maskiner.some((m) => m.type === "service");
  if (leje && service) return "Leje og service";
  return leje ? "Leje" : service ? "Service" : null;
}

export type ForlaengelseMaskine = {
  serienr: string;
  binding: string;
  periode: ForlaengelsePeriode;
  maskintype: string | null;
  aftaletype: string | null;
  type: MaskinType | null;
  locationId: string;
  adresse: string | null;
  companyId: string;
  companyNavn: string;
  status: ForlaengelseStatus | null;
};

export type ForlaengelseKunde = {
  companyId: string;
  navn: string;
  by: string | null;
  tidligste: string;
  periode: ForlaengelsePeriode;
  /** Fælles status for kundens viste maskiner; "blandet" ved forskellige. */
  status: ForlaengelseStatus | "blandet" | null;
  omsaetning: number;
  maskiner: ForlaengelseMaskine[];
};

export type ForlaengelseResultat = {
  kunder: ForlaengelseKunde[];
  /** Markeret "Fornyet" – venter på ny bindingsdato fra Visma. */
  afventer: ForlaengelseMaskine[];
  /** Markeret "Tabt" – skjult fra listen. */
  tabte: ForlaengelseMaskine[];
};

const DAG_MS = 86_400_000;
const tilUtc = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

/** Hele dage fra i dag til datoen; negativ når datoen er overskredet. */
export function dageTil(datoIso: string, todayIso: string): number {
  return Math.round((tilUtc(datoIso) - tilUtc(todayIso)) / DAG_MS);
}

/** Perioden for en bindingsdato; null når den ligger mere end 180 dage ude. */
export function periodeFor(bindingIso: string, todayIso: string): ForlaengelsePeriode | null {
  const dage = dageTil(bindingIso, todayIso);
  if (dage < 0) return "udloebet";
  if (dage <= 90) return "0-90";
  if (dage <= FORLAENGELSE_DAGE) return "91-180";
  return null;
}

/** "Udløbet 4 mdr." / "Om 45 dage". */
export function udloebTekst(bindingIso: string, todayIso: string): string {
  const dage = dageTil(bindingIso, todayIso);
  if (dage === 0) return "Udløber i dag";
  if (dage > 0) return `Om ${dage} ${dage === 1 ? "dag" : "dage"}`;
  const siden = -dage;
  if (siden < 30) return `Udløbet ${siden} ${siden === 1 ? "dag" : "dage"}`;
  const mdr = Math.floor(siden / 30.4);
  if (mdr < 24) return `Udløbet ${Math.max(1, mdr)} mdr.`;
  return `Udløbet ${Math.floor(mdr / 12)} år`;
}

/** Sælgeren afgøres på lokationen; kun en tom lokation falder tilbage til kontoen. */
export function saelgerForLokation(
  lokSaelger: string | null | undefined,
  companySaelger: string | null | undefined,
): string | null {
  return lokSaelger || companySaelger || null;
}

const STATUSSER: ForlaengelseStatus[] = ["i_gang", "kontaktet", "afventer_kunde", "fornyet", "tabt"];

/**
 * Statussen gælder kun den bindingsdato, den blev sat på. Har maskinen fået
 * en ny dato, ignoreres den. En status uden gemt dato gælder den nuværende.
 */
export function gaeldendeStatus(
  status: string | null | undefined,
  statusBinding: string | null | undefined,
  maskinBinding: string,
): ForlaengelseStatus | null {
  if (!status || !STATUSSER.includes(status as ForlaengelseStatus)) return null;
  if (statusBinding && statusBinding.slice(0, 10) !== maskinBinding.slice(0, 10)) return null;
  return status as ForlaengelseStatus;
}

/** Fælles status for flere maskiner: ens → den, forskellige → "blandet". */
export function samletStatus(
  statusser: (ForlaengelseStatus | null)[],
): ForlaengelseStatus | "blandet" | null {
  if (!statusser.length) return null;
  const foerste = statusser[0] ?? null;
  return statusser.every((s) => s === foerste) ? foerste : "blandet";
}

export type ForlaengelseValg = {
  today: string;
  aftaler: AftaleRegel[];
  /** Kun maskiner på denne sælgers lokationer; null = alle (admin/support). */
  saelgerId: string | null;
  /** Valgt afdeling; null = alle. */
  afdelingNr: number | null;
  /** De afdelinger, brugeren har adgang til; null = ingen begrænsning. */
  tilladteAfdelinger: number[] | null;
};

/** Må denne bruger se maskinen? Bruges både til listen og til statusændringer. */
export function maaSeMaskine(
  r: Pick<RaaMaskine, "lok_saelger" | "company_saelger" | "afdeling_nr">,
  v: Pick<ForlaengelseValg, "saelgerId" | "afdelingNr" | "tilladteAfdelinger">,
): boolean {
  if (v.saelgerId && saelgerForLokation(r.lok_saelger, r.company_saelger) !== v.saelgerId) {
    return false;
  }
  if (v.afdelingNr != null && r.afdeling_nr !== v.afdelingNr) return false;
  if (v.tilladteAfdelinger && (r.afdeling_nr == null || !v.tilladteAfdelinger.includes(r.afdeling_nr))) {
    return false;
  }
  return true;
}

export function bygForlaengelse(raa: RaaMaskine[], valg: ForlaengelseValg): ForlaengelseResultat {
  const afventer: ForlaengelseMaskine[] = [];
  const tabte: ForlaengelseMaskine[] = [];
  const prKunde = new Map<string, { raa: RaaMaskine; maskiner: ForlaengelseMaskine[] }>();
  const set = new Set<string>();

  for (const r of raa) {
    if (set.has(r.serienr)) continue;
    const binding = String(r.binding_ophor).slice(0, 10);
    const periode = periodeFor(binding, valg.today);
    if (!periode) continue;
    if (!maaSeMaskine(r, valg)) continue;
    if (undertrykkelseForKunde(valg.aftaler, r.segment_1, r.segment_2)) continue;
    set.add(r.serienr);

    const m: ForlaengelseMaskine = {
      serienr: r.serienr,
      binding,
      periode,
      maskintype: r.machine_type,
      aftaletype: r.agreement_type,
      type: maskinTypeFra(r.udstyr_type),
      locationId: r.location_id,
      adresse:
        [r.lok_adresse, [r.lok_zip, r.lok_by].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(", ") || null,
      companyId: r.company_id,
      companyNavn: r.company_navn,
      status: gaeldendeStatus(r.status, r.status_binding, binding),
    };
    if (m.status === "fornyet") {
      afventer.push(m);
      continue;
    }
    if (m.status === "tabt") {
      tabte.push(m);
      continue;
    }
    const k = prKunde.get(r.company_id);
    if (k) k.maskiner.push(m);
    else prKunde.set(r.company_id, { raa: r, maskiner: [m] });
  }

  const kunder: ForlaengelseKunde[] = [];
  for (const { raa: r, maskiner } of prKunde.values()) {
    maskiner.sort((a, b) => a.binding.localeCompare(b.binding) || a.serienr.localeCompare(b.serienr));
    const foerste = maskiner[0];
    if (!foerste) continue;
    kunder.push({
      companyId: r.company_id,
      navn: r.company_navn,
      by: r.company_by ?? r.lok_by ?? null,
      tidligste: foerste.binding,
      // En kunde med maskiner i flere perioder tælles i den tidligste.
      periode: foerste.periode,
      status: samletStatus(maskiner.map((m) => m.status)),
      omsaetning: 0,
      maskiner,
    });
  }
  const efterKunde = (a: ForlaengelseMaskine, b: ForlaengelseMaskine) =>
    a.companyNavn.localeCompare(b.companyNavn, "da") || a.binding.localeCompare(b.binding);
  afventer.sort(efterKunde);
  tabte.sort(efterKunde);
  return { kunder: sorterKunder(kunder), afventer, tabte };
}

/** Højeste omsætning først; ved lighed tidligste udløb, derefter navn. */
export function sorterKunder(kunder: ForlaengelseKunde[]): ForlaengelseKunde[] {
  return [...kunder].sort(
    (a, b) =>
      b.omsaetning - a.omsaetning ||
      a.tidligste.localeCompare(b.tidligste) ||
      a.navn.localeCompare(b.navn, "da"),
  );
}

export function antalPrPeriode(kunder: ForlaengelseKunde[]): Record<ForlaengelsePeriode, number> {
  const n: Record<ForlaengelsePeriode, number> = { udloebet: 0, "0-90": 0, "91-180": 0 };
  for (const k of kunder) n[k.periode] += 1;
  return n;
}
