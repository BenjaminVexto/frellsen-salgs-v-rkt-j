import type { CompanyRow, EquipmentSummary, LocationLite } from "./types";

/**
 * Søgegrundlaget for virksomhedslisten: ét kolonnevist udtræk fra SQL-funktionen virksomhed_soegegrundlag
 * (én liste pr. felt, alle i samme rækkefølge). Her pakkes det ud til de samme rækker og afdelinger,
 * som de gamle enkeltkald gav. Ren kode uden netværk, så udpakningen kan testes.
 */

/** Konto-felterne i udtrækket. Samme felter, som listen og søgningen altid har hentet. */
export const KONTO_FELTER = [
  "id", "name", "visma_enhed", "cvr", "address", "city", "zip", "municipality", "customer_type", "sources",
  "customer_segment_1", "customer_segment_2", "afdeling_nr", "last_purchase_date", "last_sales_date",
  "last_consumable_sales_date", "has_active_equipment", "employees", "is_public", "binding_status",
  "customer_segment_3", "customer_category", "afloest_af_company_id", "assigned_to", "visma_id",
  "visma_delivery_id", "koeber_paa_konto", "phone",
] as const;
type KontoFelt = (typeof KONTO_FELTER)[number];

/** En række i listen: kontoens felter, som de kommer fra databasen. */
export type KontoRaekke = CompanyRow & { assigned_to?: string | null; koeber_paa_konto?: string | null; phone?: string | null };

/** `true` i en afdelings felt betyder "magen til virksomhedens eget felt" (sendes ikke to gange). */
type Arvet<T> = T | true | null;

export type SoegegrundlagUdtraek = {
  k: Record<KontoFelt, unknown[] | null>;
  l: {
    /** Afdelingens virksomhed som plads i k-listerne. */
    ix: number[] | null;
    city: Arvet<string>[] | null;
    address: Arvet<string>[] | null;
    zip: Arvet<string>[] | null;
    nr: Arvet<string>[] | null;
    saelger: Arvet<string>[] | null;
    /** Koblede P-enheder: [afdelingens plads, P-numre, P-enhedsnavne]. */
    pn: [number, string[] | null, string[] | null][] | null;
  };
};

export type SoegegrundlagSvar = { v: string; u?: boolean; g?: SoegegrundlagUdtraek };

export type Soegegrundlag = {
  /** Fingeraftryk af udtrækket; sendes med ved opfriskning, så uændrede data ikke hentes igen. */
  version: string;
  rows: KontoRaekke[];
  locationMap: Map<string, LocationLite[]>;
};

const arv = <T,>(v: Arvet<T> | undefined, eget: T | null | undefined): T | null => (v === true ? eget ?? null : v ?? null);

export function pakUdSoegegrundlag(version: string, g: SoegegrundlagUdtraek): Soegegrundlag {
  const antal = g.k.id?.length ?? 0;
  const rows: KontoRaekke[] = new Array(antal);
  for (let i = 0; i < antal; i++) {
    const r: Record<string, unknown> = {};
    for (const f of KONTO_FELTER) r[f] = g.k[f]?.[i] ?? null;
    // Leveringsnummeret er som regel det samme som kundenummeret og sendes så kun én gang.
    if (r["visma_delivery_id"] === true) r["visma_delivery_id"] = r["visma_id"];
    rows[i] = r as KontoRaekke;
  }
  const locationMap = new Map<string, LocationLite[]>();
  const l = g.l;
  const afdelinger: LocationLite[] = new Array(l.ix?.length ?? 0);
  for (let i = 0; i < afdelinger.length; i++) {
    const konto = rows[l.ix?.[i] ?? -1];
    if (!konto) continue;
    const lok: LocationLite = {
      city: arv(l.city?.[i], konto.city),
      address: arv(l.address?.[i], konto.address),
      zip: arv(l.zip?.[i], konto.zip),
      visma_delivery_no: arv(l.nr?.[i], konto.visma_delivery_id),
      saelger_user_id: arv(l.saelger?.[i], konto.assigned_to),
    };
    afdelinger[i] = lok;
    const liste = locationMap.get(konto.id);
    if (liste) liste.push(lok);
    else locationMap.set(konto.id, [lok]);
  }
  for (const [plads, p, n] of l.pn ?? []) {
    const lok = afdelinger[plads];
    if (!lok) continue;
    if (p?.length) lok.p_numre = p;
    if (n?.length) lok.penhed_navne = n;
  }
  return { version, rows, locationMap };
}

/** Maskinoversigten pr. virksomhed fra SQL-funktionen virksomhed_udstyr_oversigt: [id, frit lån, service, leje, maskintyper]. */
export type UdstyrUdtraek = [string, boolean, boolean, boolean, string[] | null][];

export function pakUdUdstyr(u: UdstyrUdtraek): Map<string, EquipmentSummary> {
  const m = new Map<string, EquipmentSummary>();
  for (const [id, laan, service, leje, typer] of u) {
    m.set(id, { hasAny: true, hasFreeLoan: laan, hasService: service, hasLeased: leje, machineTypes: typer ?? [] });
  }
  return m;
}

/** Maskinfiltrene er de eneste, der bruger maskinoversigten; den hentes først, når et af dem er i brug. */
export const brugerMaskinfilter = (f: { machines: string[]; machineTypeQuery: string }): boolean =>
  f.machines.length > 0 || f.machineTypeQuery.trim() !== "";
