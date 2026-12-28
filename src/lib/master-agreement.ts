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
