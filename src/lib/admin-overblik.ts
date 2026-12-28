/**
 * Admin-overblik: rene regler uden databaseadgang.
 * Aktivitetstyper → kolonner, sager der kræver handling, hvem der står i aktivitetstabellen, og driftslinjer.
 */
import { dageTil } from "./aftale-forlaengelse";
import { koebenhavnDato, teamSaelgere } from "./ugens-fem";

/* ───────── Aktivitet pr. sælger ───────── */

export type AktivitetKolonne = "besoeg" | "opkald" | "mail" | "tilbud";
export const AKTIVITET_KOLONNER: { noegle: AktivitetKolonne; titel: string }[] = [
  { noegle: "besoeg", titel: "Besøg" },
  { noegle: "opkald", titel: "Opkald" },
  { noegle: "mail", titel: "Mail" },
  { noegle: "tilbud", titel: "Tilbud" },
];

/**
 * Eneste tilknytning fra activities.activity_type til en kolonne. null = tæller ikke
 * (interne noter, andet, aftalte opfølgninger). Alle værdier i enum'en skal stå her – det tjekker testen.
 */
export const AKTIVITET_KOLONNE: Record<string, AktivitetKolonne | null> = {
  besøg: "besoeg",
  møde: "besoeg",
  teams_møde: "besoeg",
  opkald: "opkald",
  telefonopkald: "opkald",
  ikke_truffet: "opkald",
  email: "mail",
  tilbud_sendt: "tilbud",
  intern_note: null,
  andet: null,
  opfølgning_aftalt: null,
  opfølgning: null,
  linkedin: null,
};

export const aktivitetKolonne = (type: string): AktivitetKolonne | null => AKTIVITET_KOLONNE[type] ?? null;

/** De aktivitetstyper, der tæller i en kolonne. */
export const TALTE_AKTIVITETSTYPER: string[] = Object.keys(AKTIVITET_KOLONNE).filter((t) => AKTIVITET_KOLONNE[t] != null);

export type AktivitetTal = Record<AktivitetKolonne, number>;
export const tomtTal = (): AktivitetTal => ({ besoeg: 0, opkald: 0, mail: 0, tilbud: 0 });

/** Tæller aktiviteter pr. bruger og kolonne. */
export function taelAktiviteter(raekker: { created_by: string | null; activity_type: string }[]): Map<string, AktivitetTal> {
  const ud = new Map<string, AktivitetTal>();
  for (const r of raekker) {
    const kol = aktivitetKolonne(r.activity_type);
    if (!kol || !r.created_by) continue;
    const t = ud.get(r.created_by) ?? tomtTal();
    t[kol] += 1;
    ud.set(r.created_by, t);
  }
  return ud;
}

export type SaelgerProfil = { id: string; full_name: string | null; is_active: boolean; salesperson_no: string | null };
export type SaelgerBrug = {
  /** true/false når login kan læses; null når det ikke kan – så afgør de øvrige kriterier. */
  harLoggetInd: boolean | null;
  harAktivitet: boolean;
  harEmner: boolean;
  harSager: boolean;
};

/**
 * Sælgere i aktivitetstabellen: aktive med rollen sælger, uden den interne konto (samme kendetegn som
 * teamoversigten i Ugens fem), og kun dem der har logget ind eller har aktivitet, tildelte emner eller åbne sager.
 * Alfabetisk – aldrig en rangliste.
 */
export function aktivitetSaelgere<T extends SaelgerProfil>(saelgere: T[], brug: (id: string) => SaelgerBrug): T[] {
  return teamSaelgere(saelgere)
    .filter((p) => {
      const b = brug(p.id);
      return b.harLoggetInd === true || b.harAktivitet || b.harEmner || b.harSager;
    })
    .sort((a, b) => (a.full_name ?? "").localeCompare(b.full_name ?? "", "da"));
}

/* ───────── Kræver handling ───────── */

export type AabenSag = {
  id: string;
  companyId: string;
  virksomhed: string;
  saelgerId: string | null;
  status: string;
  moedeAt: string | null;
  moedeUdfald: string | null;
  opfoelgning: string | null;
  oprettet: string;
};

export type HandlingNoegle = "moede_uden_udfald" | "moede_uden_dato" | "tilbud_uden_opfoelgning";
export type HandlingSag = {
  id: string;
  companyId: string;
  virksomhed: string;
  saelger: string;
  /** ÅÅÅÅ-MM-DD (Europe/Copenhagen). */
  dato: string;
  /** Hvad datoen er: mødedato, opfølgningsdato eller oprettelsesdato. */
  datoType: "møde" | "opfølgning" | "oprettet";
  dage: number;
};
export type HandlingGruppe = {
  noegle: HandlingNoegle;
  titel: string;
  antal: number;
  aeldste: string | null;
  fordeling: { saelger: string; antal: number }[];
  sager: HandlingSag[];
};

const UDEN_SAELGER = "Uden aktiv sælger";

/** Sælgerens navn – eller "Uden aktiv sælger (<navn>)", når sælgeren er deaktiveret eller mangler. */
export function saelgerEtiket(saelgerId: string | null, profiler: Map<string, { full_name: string | null; is_active: boolean }>): string {
  const p = saelgerId ? profiler.get(saelgerId) : undefined;
  if (!p) return `${UDEN_SAELGER} (ingen sælger)`;
  const navn = p.full_name?.trim() || "uden navn";
  return p.is_active ? navn : `${UDEN_SAELGER} (${navn})`;
}

const dag = (iso: string) => (iso.length > 10 ? koebenhavnDato(new Date(iso)) : iso);

/** Møde booket, mødet er holdt (tidspunktet er passeret), og der er ikke registreret et udfald. */
export function erMoedeUdenUdfald(s: Pick<AabenSag, "status" | "moedeAt" | "moedeUdfald">, nu: Date): boolean {
  return s.status === "moede_booket" && !!s.moedeAt && !s.moedeUdfald && new Date(s.moedeAt).getTime() < nu.getTime();
}

export function erMoedeUdenDato(s: Pick<AabenSag, "status" | "moedeAt">): boolean {
  return s.status === "moede_booket" && !s.moedeAt;
}

/** Tilbud sendt uden opfølgningsdato, eller med en opfølgningsdato før i dag. */
export function erTilbudUdenOpfoelgning(s: Pick<AabenSag, "status" | "opfoelgning">, today: string): boolean {
  return s.status === "tilbud_sendt" && (!s.opfoelgning || s.opfoelgning.slice(0, 10) < today);
}

/**
 * De tre lister øverst på Admin-overblik, ældste først. Uafhængigt af datofilteret.
 * "Møder uden dato" er kun med, når der er nogen.
 */
export function kraeverHandling(
  sager: AabenSag[],
  profiler: Map<string, { full_name: string | null; is_active: boolean }>,
  nu: Date,
): HandlingGruppe[] {
  const today = koebenhavnDato(nu);
  const byg = (noegle: HandlingNoegle, titel: string, valgte: AabenSag[], dato: (s: AabenSag) => Pick<HandlingSag, "dato" | "datoType">): HandlingGruppe => {
    const linjer = valgte
      .map((s): HandlingSag => {
        const d = dato(s);
        return { id: s.id, companyId: s.companyId, virksomhed: s.virksomhed, saelger: saelgerEtiket(s.saelgerId, profiler), ...d, dage: Math.max(0, -dageTil(d.dato, today)) };
      })
      .sort((a, b) => a.dato.localeCompare(b.dato) || a.virksomhed.localeCompare(b.virksomhed, "da"));
    const pr = new Map<string, number>();
    for (const l of linjer) pr.set(l.saelger, (pr.get(l.saelger) ?? 0) + 1);
    const fordeling = [...pr.entries()]
      .map(([saelger, antal]) => ({ saelger, antal }))
      // Alfabetisk; sager uden aktiv sælger står sidst.
      .sort((a, b) => Number(a.saelger.startsWith(UDEN_SAELGER)) - Number(b.saelger.startsWith(UDEN_SAELGER)) || a.saelger.localeCompare(b.saelger, "da"));
    return { noegle, titel, antal: linjer.length, aeldste: linjer[0]?.dato ?? null, fordeling, sager: linjer };
  };

  const grupper: HandlingGruppe[] = [
    byg("moede_uden_udfald", "Møder uden udfald", sager.filter((s) => erMoedeUdenUdfald(s, nu)), (s) => ({ dato: dag(s.moedeAt ?? s.oprettet), datoType: "møde" })),
  ];
  const udenDato = byg("moede_uden_dato", "Møder uden dato", sager.filter(erMoedeUdenDato), (s) => ({ dato: dag(s.oprettet), datoType: "oprettet" }));
  if (udenDato.antal > 0) grupper.push(udenDato);
  grupper.push(
    byg("tilbud_uden_opfoelgning", "Tilbud uden opfølgning", sager.filter((s) => erTilbudUdenOpfoelgning(s, today)), (s) =>
      s.opfoelgning ? { dato: s.opfoelgning.slice(0, 10), datoType: "opfølgning" } : { dato: dag(s.oprettet), datoType: "oprettet" },
    ),
  );
  return grupper;
}

/* ───────── Fra møde til kunde ───────── */

export type TragtTal = { moede_booket: number; tilbud_sendt: number; vundet: number; tabt: number };
export const TRAGT: { noegle: keyof TragtTal; titel: string }[] = [
  { noegle: "moede_booket", titel: "Møder booket" },
  { noegle: "tilbud_sendt", titel: "Tilbud sendt" },
  { noegle: "vundet", titel: "Vundet" },
  { noegle: "tabt", titel: "Tabt" },
];

/* ───────── Drift ───────── */

export type DriftTal = {
  /** null = kontrollen kunne ikke laves og udelades. */
  penhedFejl: number | null;
  cvrFejl: number | null;
  fakturaFejlet: string | null | undefined;
  salesbotFejl: number | null;
  direktoerFejl?: number | null;
};
export type DriftLinje = { noegle: string; tekst: string; til: "/admin/koblingsforslag" | "/admin/importhistorik" | "/admin/salesbot" | "/admin/import" | null };

const flertal = (n: number, en: string, flere: string) => `${n} ${n === 1 ? en : flere}`;

/** Én linje pr. problem. Er alt i orden, er listen tom, og sektionen vises ikke. */
export function driftLinjer(t: DriftTal): DriftLinje[] {
  const ud: DriftLinje[] = [];
  if (t.penhedFejl) ud.push({ noegle: "penhed", tekst: `${flertal(t.penhedFejl, "P-enhedsjob er", "P-enhedsjob er")} fejlet de seneste 7 dage.`, til: "/admin/koblingsforslag" });
  if (t.cvrFejl) ud.push({ noegle: "cvr", tekst: `${flertal(t.cvrFejl, "CVR-berigelse er", "CVR-berigelser er")} fejlet de seneste 7 dage.`, til: null });
  if (t.fakturaFejlet) ud.push({ noegle: "faktura", tekst: `Den seneste fakturaimport (${t.fakturaFejlet}) fejlede.`, til: "/admin/importhistorik" });
  if (t.salesbotFejl) ud.push({ noegle: "salesbot", tekst: `${flertal(t.salesbotFejl, "SalesBot-job er", "SalesBot-job er")} fejlet de seneste 7 dage.`, til: "/admin/salesbot" });
  if (t.direktoerFejl) ud.push({ noegle: "direktoer", tekst: `${flertal(t.direktoerFejl, "job med kontaktperson fra CVR er", "job med kontaktperson fra CVR er")} fejlet de seneste 7 dage.`, til: "/admin/import" });
  return ud;
}

/* ───────── Datofilter ───────── */

export type PeriodeValg = "uge" | "maaned" | "30d" | "custom";

/** Fra (inkl.) og til (ekskl.) som datoer i Europe/Copenhagen. */
export function periodeFor(valg: PeriodeValg, today: string, fra?: string, til?: string): { fra: string; til: string } {
  const plus = (iso: string, dage: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dage);
    return d.toISOString().slice(0, 10);
  };
  const imorgen = plus(today, 1);
  if (valg === "uge") return { fra: plus(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)), til: imorgen };
  if (valg === "maaned") return { fra: `${today.slice(0, 8)}01`, til: imorgen };
  if (valg === "30d") return { fra: plus(today, -30), til: imorgen };
  const gyldig = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  return { fra: gyldig(fra) ?? today, til: plus(gyldig(til) ?? today, 1) };
}

/** Tidspunktet (UTC), hvor datoen begynder i Europe/Copenhagen – også ved sommer- og vintertid. */
export function koebenhavnMidnat(dato: string): string {
  const utc = Date.parse(`${dato}T00:00:00Z`);
  for (const timer of [1, 2]) {
    const t = utc - timer * 3_600_000;
    if (koebenhavnDato(new Date(t)) === dato && koebenhavnDato(new Date(t - 1)) !== dato) return new Date(t).toISOString();
  }
  return new Date(utc).toISOString();
}
