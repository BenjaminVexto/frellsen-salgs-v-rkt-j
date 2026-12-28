/**
 * Den fælles aftaleside: alle aftaler vises ens, uanset om der er gemt noget i CRM'et (en række i agreements) eller ej.
 * Ren logik uden database – kan bruges i browseren og i test.
 */
export const AFTALE_FANER = ["dokument", "virksomheder", "prisliste"] as const;
export type AftaleFane = (typeof AFTALE_FANER)[number];

/** Fanen fra adressen; ukendt eller tom giver "dokument", som er åben fra start. */
export function faneFraUrl(v: unknown): AftaleFane {
  return (AFTALE_FANER as readonly string[]).includes(String(v)) ? (v as AftaleFane) : "dokument";
}

const ren = (v: string | null | undefined) => String(v ?? "").trim() || null;

/** Prislisten findes på ALLE aftaler: KP2-koden, når aftalen har en (også sammen med KP1), ellers KP1-koden. */
export function prislisteKilde(a: { kp1_code: string | null; kp2_code: string | null }): { niveau: "kp1" | "kp2"; kode: string } | null {
  const k2 = ren(a.kp2_code);
  if (k2) return { niveau: "kp2", kode: k2 };
  const k1 = ren(a.kp1_code);
  return k1 ? { niveau: "kp1", kode: k1 } : null;
}

/** En KP1-prisliste viser kun rene KP1-regler: uden kundenummer og uden reel KP2. Bruges af både tabel og optælling. */
export function erRenKp1Regel(r: { fak_kundenr?: string | null; kundeprisgruppe2?: string | null }): boolean {
  const kundenr = String(r.fak_kundenr ?? "").trim();
  const kp2 = String(r.kundeprisgruppe2 ?? "").trim().match(/^(\d+)/)?.[1] ?? null;
  return (!kundenr || kundenr === "0") && (!kp2 || kp2 === "0");
}

/**
 * Offentlig udbudsaftale: flertallet af aftalens virksomheder har kundesegment 3 = 40. Så hedder feltet "Udbud"
 * i stedet for "KAM", som på virksomhedskortet.
 */
export function erUdbudsaftale(konti: number, udbudskonti: number): boolean {
  return konti > 0 && udbudskonti * 2 > konti;
}

/** Hvad et upload skal gøre, når aftalen (endnu) ikke har en række: findes rækken, bruges den; ellers oprettes én. */
export function uploadMaal(a: { id: string | null; kp1_code: string | null; kp2_code: string | null }): { agreement_id: string } | { kp1_code: string | null; kp2_code: string | null } {
  return a.id ? { agreement_id: a.id } : { kp1_code: ren(a.kp1_code), kp2_code: ren(a.kp2_code) };
}
