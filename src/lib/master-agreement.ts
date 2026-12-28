/**
 * Hovedaftaler og maskinudløb.
 *
 * Er "Kontakt ikke kunden ved maskinudløb" (agreements.maskiner_folger_hovedaftale)
 * sat på kundens afgørende aftale, holdes kundens maskiner ALTID ude af
 * udløbslister og udløbsadvarsler – uanset aftalens slutdato.
 */
export type MasterAgreementSuppression = {
  agreementId: string;
  agreementName: string;
  validTo: string | null;
};

export type SuppressionMap = Record<string, MasterAgreementSuppression>;

export type AftaleRegel = {
  id: string;
  name: string;
  kp1_code: string | null;
  kp2_code: string | null;
  valid_to: string | null;
  maskiner_folger_hovedaftale: boolean;
  /**
   * false = rækken er oprettet automatisk (fx ved upload af aftaledokument), og administratoren har ikke taget
   * stilling til hakket. Rækken afgør da IKKE reglen; kunderne følger deres øvrige aftale. Mangler feltet, er den afgjort.
   */
  maskinudloeb_afgjort?: boolean | null;
};

/** Den indledende talkode i et kundeprisgruppe-felt, fx "70 [FUS]" → "70". */
export function kpKode(v: string | null | undefined): string | null {
  return String(v ?? "").match(/^\s*(\d+)/)?.[1] ?? null;
}

const ren = (v: string | null | undefined) => {
  const s = String(v ?? "").trim();
  return s.length ? s : null;
};

/**
 * Den aftale, der afgør reglen for en kunde. Den mest specifikke vinder:
 * en aftale med kundens KP2-kode går forud for en aftale på KP1-koden –
 * også når KP2-aftalen IKKE har hakket. Har en aftale begge koder, skal
 * begge passe. Samme regel findes i SQL-funktionen aftale_lejemaskiner.
 */
export function afgoerendeAftale<T extends AftaleRegel>(
  aftaler: T[],
  segment1: string | null | undefined,
  segment2: string | null | undefined,
): T | null {
  const k1 = kpKode(segment1);
  const k2 = kpKode(segment2);
  let bedst: T | null = null;
  let bedstRang = 0;
  for (const a of aftaler) {
    if (a.maskinudloeb_afgjort === false) continue;
    const a1 = ren(a.kp1_code);
    const a2 = ren(a.kp2_code);
    let rang = 0;
    if (a2) {
      if (a2 === k2 && (!a1 || a1 === k1)) rang = a1 ? 3 : 2;
    } else if (a1 && a1 === k1) {
      rang = 1;
    }
    if (!rang) continue;
    if (rang > bedstRang || (rang === bedstRang && bedst && a.id < bedst.id)) {
      bedst = a;
      bedstRang = rang;
    }
  }
  return bedst;
}

/**
 * Det hak, en automatisk oprettet (ikke afgjort) række gemmer. Ny kode springer rækken over, så hakket er uden
 * betydning dér; men ældre kode, der endnu ikke kender "ikke afgjort", læser hakket. Det sættes derfor, så ældre kode
 * får præcis samme udløbslister som før rækken blev oprettet. `uaendret` er false, når det ikke kan lade sig gøre
 * (kun nogle af prisgruppens kunder ligger under en aftale med hakket).
 */
export function sikkertHak(
  ny: { kp1_code: string | null; kp2_code: string | null },
  aftaler: AftaleRegel[],
  grupper: { k1: string | null; k2: string | null; konti: number }[],
): { hak: boolean; uaendret: boolean } {
  // Ældre kode ser alle rækker som afgjorte.
  const gamle = aftaler.map((a) => ({ ...a, maskinudloeb_afgjort: true }));
  const uaendretMed = (hak: boolean) => {
    const efter = [...gamle, { id: "\uffff", name: "", valid_to: null, ...ny, maskiner_folger_hovedaftale: hak, maskinudloeb_afgjort: true }];
    return grupper.every((g) => !g.konti || !!undertrykkelseForKunde(gamle, g.k1, g.k2) === !!undertrykkelseForKunde(efter, g.k1, g.k2));
  };
  if (uaendretMed(false)) return { hak: false, uaendret: true };
  if (uaendretMed(true)) return { hak: true, uaendret: true };
  return { hak: false, uaendret: false };
}

/** Undertrykkelsen for en kunde – null når kundens maskiner skal advares normalt. */
export function undertrykkelseForKunde(
  aftaler: AftaleRegel[],
  segment1: string | null | undefined,
  segment2: string | null | undefined,
): MasterAgreementSuppression | null {
  const a = afgoerendeAftale(aftaler, segment1, segment2);
  if (!a || !a.maskiner_folger_hovedaftale) return null;
  return { agreementId: a.id, agreementName: a.name, validTo: a.valid_to ?? null };
}

/**
 * True når kundens maskiner skal holdes ude af udløbslister og -advarsler.
 * Aftalens slutdato spiller ingen rolle: tom, i fremtiden eller overskredet.
 */
export function isMachineWarningSuppressed(
  sup: MasterAgreementSuppression | null | undefined,
): boolean {
  return !!sup;
}

/** Neutral tekst ved maskinens bindingsdato. */
export function masterAgreementTekst(sup: MasterAgreementSuppression): string {
  return `Kører videre under ${sup.agreementName}`;
}

export function masterAgreementTooltip(sup: MasterAgreementSuppression): string {
  if (!sup.validTo) {
    return `${masterAgreementTekst(sup)}. Aftalen har ingen slutdato.`;
  }
  const dato = new Date(sup.validTo).toLocaleDateString("da-DK", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${masterAgreementTekst(sup)}, som løber til d. ${dato}.`;
}

/** Vindue for aftalelinjen på forsiden: overskredet eller inden for 180 dage. */
export const AFTALELINJE_DAGE = 180;

export function aftaleLinjeVises(
  a: Pick<AftaleRegel, "valid_to" | "maskiner_folger_hovedaftale">,
  todayIso: string,
): boolean {
  if (!a.maskiner_folger_hovedaftale || !a.valid_to) return false;
  const d = new Date(`${todayIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + AFTALELINJE_DAGE);
  return a.valid_to <= d.toISOString().slice(0, 10);
}

/** Hvem ser aftalelinjen: den ansvarlige og admin; uden ansvarlig kun admin. */
export function aftaleLinjeSynlig(
  ansvarligId: string | null | undefined,
  viewerId: string,
  viewerErAdmin: boolean,
): boolean {
  return viewerErAdmin || (!!ansvarligId && ansvarligId === viewerId);
}
