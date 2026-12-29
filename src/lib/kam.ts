/**
 * KAM er kun et mærke i CRM'et: den tildelte sælger følger altid Visma og ændres aldrig herfra.
 * Prioritet, når flere passer: KAM sat på virksomheden (CVR, ellers kontoen) → KP2-aftalens KAM → KP1-aftalens KAM.
 * En række med ingen_kam på virksomheden betyder "skal ikke have KAM" – heller ikke via KP2- eller KP1-aftalen.
 * Offentlige kunder (kundesegment 3 = 40 eller 45) får aldrig KAM. KAM på virksomheden sættes også automatisk hver nat
 * af SQL kam_auto_tildel (opdateret_af NULL = automatisk; udfyldt = sat af et menneske og røres aldrig). Ren logik uden database.
 */
import { kpKode } from "./master-agreement";
import { parseSegment3 } from "./customer-segment-mapping";

export type KamNiveau = "kp1" | "kp2" | "cvr" | "konto";
export type KamRaekke = { niveau: KamNiveau; noegle: string; kam_user_id: string | null; ingen_kam?: boolean | null };
export type AftaleKam = { id: string; kp1_code: string | null; kp2_code: string | null; ansvarlig_id?: string | null };
export type KamKonto = { id: string; cvr: string | null; segment1: string | null; segment2: string | null };
export type KamKilde = "virksomhed" | "kp2" | "kp1";

const ren = (v: string | null | undefined) => String(v ?? "").trim() || null;

/** Normaliseret 8-cifret CVR (samme regel som SQL cvr_norm); ellers null. */
export function cvrNorm(cvr: unknown): string | null {
  const x = String(cvr ?? "").toUpperCase().replace(/^\s*DK/, "").replace(/\D/g, "");
  return /^\d{8}$/.test(x) ? x : null;
}

const raekke = (rows: KamRaekke[], niveau: KamNiveau, noegle: string | null) =>
  (noegle && rows.find((r) => r.niveau === niveau && r.noegle === noegle)?.kam_user_id) || null;

/** Aftalerækken for præcis denne prisgruppe (kun den ene kode udfyldt). */
export function gruppensAftale<T extends AftaleKam>(niveau: "kp1" | "kp2", kode: string, aftaler: T[]): T | null {
  const k = ren(kode);
  return (
    aftaler.find((a) => (niveau === "kp2" ? ren(a.kp2_code) === k && !ren(a.kp1_code) : ren(a.kp1_code) === k && !ren(a.kp2_code))) ?? null
  );
}

/** KAM på en prisgruppe: aftalerækkens KAM (det gamle felt "Ansvarlig"), ellers den særskilt gemte. */
export function gruppeKam(niveau: "kp1" | "kp2", kode: string, aftaler: AftaleKam[], rows: KamRaekke[]): string | null {
  return gruppensAftale(niveau, kode, aftaler)?.ansvarlig_id ?? raekke(rows, niveau, ren(kode));
}

/**
 * Hvor et valg af KAM på en prisgruppe gemmes. Der oprettes ALDRIG en række i agreements for at gemme en KAM:
 * en ny KP2-række ville slå en KP1-aftale med "Kontakt ikke kunden ved maskinudløb" og sende maskinerne på udløbslisterne.
 */
export function kamGemMaal(niveau: "kp1" | "kp2", kode: string, aftaler: AftaleKam[]): { tabel: "agreements"; id: string } | { tabel: "kam_tildeling"; niveau: "kp1" | "kp2"; noegle: string } {
  const a = gruppensAftale(niveau, kode, aftaler);
  return a ? { tabel: "agreements", id: a.id } : { tabel: "kam_tildeling", niveau, noegle: String(kode).trim() };
}

/** Hvor et valg af KAM på virksomheden gemmes: hele CVR-nummeret, eller kun kontoen, når CVR mangler. */
export function virksomhedNoegle(konto: Pick<KamKonto, "id" | "cvr">): { niveau: "cvr" | "konto"; noegle: string } {
  const cvr = cvrNorm(konto.cvr);
  return cvr ? { niveau: "cvr", noegle: cvr } : { niveau: "konto", noegle: konto.id };
}

const egenRaekke = (konto: Pick<KamKonto, "id" | "cvr">, rows: KamRaekke[]) => {
  const n = virksomhedNoegle(konto);
  return rows.find((r) => r.niveau === n.niveau && r.noegle === n.noegle) ?? null;
};

/** Er virksomheden låst som "uden KAM"? Så gælder heller ikke aftalens KAM. */
export function virksomhedUdenKam(konto: Pick<KamKonto, "id" | "cvr">, rows: KamRaekke[]): boolean {
  return egenRaekke(konto, rows)?.ingen_kam === true;
}

/** KAM sat direkte på virksomheden (uden om aftalerne). Låst uden KAM giver null. */
export function virksomhedKam(konto: Pick<KamKonto, "id" | "cvr">, rows: KamRaekke[]): string | null {
  const r = egenRaekke(konto, rows);
  return r && r.ingen_kam !== true ? r.kam_user_id || null : null;
}

export function findKam(konto: KamKonto, aftaler: AftaleKam[], rows: KamRaekke[]): { userId: string; kilde: KamKilde } | null {
  // Låst uden KAM: der faldes ikke videre til KP2 eller KP1.
  if (virksomhedUdenKam(konto, rows)) return null;
  const egen = virksomhedKam(konto, rows);
  if (egen) return { userId: egen, kilde: "virksomhed" };
  const k1 = kpKode(konto.segment1);
  const k2 = kpKode(konto.segment2);
  if (k2) {
    // En aftale med begge koder er den mest specifikke; begge skal passe.
    const begge = k1 ? aftaler.find((a) => ren(a.kp2_code) === k2 && ren(a.kp1_code) === k1 && a.ansvarlig_id) : null;
    const id = begge?.ansvarlig_id ?? gruppeKam("kp2", k2, aftaler, rows);
    if (id) return { userId: id, kilde: "kp2" };
  }
  if (k1) {
    const id = gruppeKam("kp1", k1, aftaler, rows);
    if (id) return { userId: id, kilde: "kp1" };
  }
  return null;
}

/** Er kunden offentlig udbudskunde (kundesegment 3 = 40)? KPG3 45 er ikke udbud. */
export function erUdbudskunde(segment3: string | null | undefined): boolean {
  return parseSegment3(segment3).code === "40";
}

/** Offentlig kunde (kundesegment 3 = 40 eller 45): får aldrig KAM. */
export function erOffentligSegment(segment3: string | null | undefined): boolean {
  const k = parseSegment3(segment3).code;
  return k === "40" || k === "45";
}

/** Mærket øverst på virksomhedskortet. Offentlige kunder får aldrig teksten "KAM"; udbudskunder (40) får "Udbud: navn". */
export function kamMaerke(navn: string | null | undefined, segment3: string | null | undefined): string | null {
  const n = navn?.trim() || null;
  if (erUdbudskunde(segment3)) return n ? `Udbud: ${n}` : "Udbud";
  if (erOffentligSegment(segment3)) return null;
  return n ? `KAM: ${n}` : null;
}

export type KamKandidat = { id: string; full_name: string; sidste_login?: string | null };

/**
 * Valglisten viser hver person én gang, også når der findes to profiler med samme navn. Den profil, der senest har
 * logget ind, bruges; et valg gemt på den anden profil vises som samme person (alias) og ændres ikke.
 */
export function unikkeKandidater(profiler: KamKandidat[]): { liste: { id: string; full_name: string }[]; alias: Record<string, string> } {
  const pr = new Map<string, KamKandidat[]>();
  for (const p of profiler) {
    const k = p.full_name.trim().toLowerCase();
    pr.set(k, [...(pr.get(k) ?? []), p]);
  }
  const liste: { id: string; full_name: string }[] = [];
  const alias: Record<string, string> = {};
  for (const gruppe of pr.values()) {
    const [valgt, ...resten] = [...gruppe].sort((a, b) => (b.sidste_login ?? "").localeCompare(a.sidste_login ?? "") || a.id.localeCompare(b.id));
    liste.push({ id: valgt.id, full_name: valgt.full_name.trim() });
    for (const r of resten) alias[r.id] = valgt.id;
  }
  liste.sort((a, b) => a.full_name.localeCompare(b.full_name, "da"));
  return { liste, alias };
}

export type KamListeKonto = KamKonto & { segment3: string | null };

/**
 * KAM-navnet pr. konto til virksomhedslisten, med præcis samme regel og prioritet som kortet (findKam).
 * Offentlige kunder (kundesegment 3 = 40 eller 45) får aldrig "KAM". Svaret huskes pr. nøgle, så store lister ikke bliver langsomme.
 */
export function kamOpslag(aftaler: AftaleKam[], rows: KamRaekke[], navne: Record<string, string>): (konto: KamListeKonto) => string | null {
  const husk = new Map<string, string | null>();
  return (konto) => {
    if (erOffentligSegment(konto.segment3)) return null;
    const n = virksomhedNoegle(konto);
    const noegle = `${n.niveau}:${n.noegle}|${kpKode(konto.segment1) ?? ""}|${kpKode(konto.segment2) ?? ""}`;
    if (husk.has(noegle)) return husk.get(noegle)!;
    const f = findKam(konto, aftaler, rows);
    const navn = f ? (navne[f.userId]?.trim() || "Uden navn") : null;
    husk.set(noegle, navn);
    return navn;
  };
}

/**
 * CVR-gruppen viser ét KAM-mærke, når ALLE gruppens konti har samme KAM; så gentages det ikke på kontiene under.
 * Har kun nogle en KAM, eller er der forskellige, vises mærket på de enkelte konti (svaret er null).
 */
export function gruppeFaellesKam(navne: (string | null)[]): string | null {
  const foerste = navne[0] ?? null;
  return foerste && navne.every((n) => n === foerste) ? foerste : null;
}

/* ---------- Siden KAM-kunder (Admin → Datakvalitet) ---------- */

export type KamKundeRaa = {
  niveau: "cvr" | "konto"; noegle: string; konto_id: string | null; navn: string; bynavn: string | null;
  /** Reglens årsag (Kæde/koncern, Kantine, Indkøbsforening, Flere afdelinger, Over 500.000 kr.) eller null. */
  aarsag: string | null; offentlig: boolean; oms: number; saelgere: string[];
  /** Navnet i CVR-registret (kun på niveau cvr). */
  cvr_navn?: string | null;
  konti: { s1: string | null; s2: string | null; s3: string | null }[];
  har_raekke: boolean; kam_user_id: string | null; ingen_kam: boolean; sat_af_os: boolean;
};
/** auto = sat af natkørslen, os = sat af et menneske, aftale = kommer fra KP2- eller KP1-aftalens KAM. */
export type KamKundeKilde = "auto" | "os" | "aftale";
export type KamKundeLinje = {
  niveau: "cvr" | "konto"; noegle: string; konto_id: string | null; navn: string; by: string | null;
  kam_id: string | null; uden_kam: boolean; aarsag: string; kilde: KamKundeKilde; saelgere: string[]; oms: number;
  /** CVR-registrets navn, kun når det reelt afviger fra kundenavnet. */
  cvr_navn: string | null;
};

export const LAAST_UDEN_KAM = "Låst uden KAM";
const SELSKABSFORM = new Set(["as", "aps", "is", "ks", "ps", "ivs", "amba", "smba", "fmba"]);
const navneKerne = (v: string) =>
  v.toLowerCase().split(/\s+/).map((o) => o.replace(/[^\p{L}\p{N}]/gu, "")).filter((o) => o && !SELSKABSFORM.has(o)).join(" ");
/** CVR-navnet, når det reelt afviger fra kundenavnet – uden hensyn til store/små bogstaver, tegnsætning og selskabsform. */
export function afvigendeCvrNavn(navn: string, cvrNavn: string | null | undefined): string | null {
  const c = (cvrNavn ?? "").trim();
  return c && navneKerne(c) !== navneKerne(navn) ? c : null;
}

const aftaleNavn = (tekst: string | null, niveau: "KP1" | "KP2") => tekst?.match(/\[\s*(.+?)\s*\]/)?.[1] ?? `${niveau} ${kpKode(tekst) ?? ""}`.trim();

/**
 * Én linje pr. kunde. Har virksomheden sin egen række, gælder den (KAM eller låst uden KAM). Ellers vises kunden kun,
 * når en af dens konti får KAM fra en aftale – med aftalens navn som årsag. Offentlige konti får aldrig KAM.
 */
export function kamKundeLinjer(raa: KamKundeRaa[], aftaler: AftaleKam[], grupper: KamRaekke[]): KamKundeLinje[] {
  const ud: KamKundeLinje[] = [];
  for (const r of raa) {
    const faelles = { niveau: r.niveau, noegle: r.noegle, konto_id: r.konto_id, navn: r.navn, by: r.bynavn, saelgere: r.saelgere ?? [], oms: Number(r.oms) || 0, cvr_navn: afvigendeCvrNavn(r.navn, r.cvr_navn) };
    if (r.har_raekke) {
      ud.push({ ...faelles, kam_id: r.ingen_kam ? null : r.kam_user_id, uden_kam: r.ingen_kam, aarsag: r.ingen_kam ? LAAST_UDEN_KAM : (r.aarsag ?? ""), kilde: r.sat_af_os ? "os" : "auto" });
      continue;
    }
    if (r.offentlig) continue;
    for (const k of r.konti ?? []) {
      if (k.s3 === "40" || k.s3 === "45") continue;
      const f = findKam({ id: "", cvr: null, segment1: k.s1, segment2: k.s2 }, aftaler, grupper);
      if (!f) continue;
      ud.push({ ...faelles, kam_id: f.userId, uden_kam: false, aarsag: f.kilde === "kp2" ? aftaleNavn(k.s2, "KP2") : aftaleNavn(k.s1, "KP1"), kilde: "aftale" });
      break;
    }
  }
  return ud.sort((a, b) => b.oms - a.oms || a.navn.localeCompare(b.navn, "da"));
}

export type KamKundeFilter = { q?: string; kam?: string; aarsag?: string; kilde?: string };
/** Søgning på navn, CVR-navn, CVR og by, og filtre på KAM ("uden" = låst uden KAM), årsag og automatisk/sat af os. Rækkefølgen bevares. */
export function filtrerKamKunder(linjer: KamKundeLinje[], f: KamKundeFilter): KamKundeLinje[] {
  const q = (f.q ?? "").trim().toLowerCase();
  return linjer.filter((l) => {
    if (f.kam && (f.kam === "uden" ? !l.uden_kam : l.uden_kam || l.kam_id !== f.kam)) return false;
    if (f.aarsag && l.aarsag !== f.aarsag) return false;
    if (f.kilde === "auto" && l.kilde === "os") return false;
    if (f.kilde === "os" && l.kilde !== "os") return false;
    return !q || l.navn.toLowerCase().includes(q) || (l.cvr_navn ?? "").toLowerCase().includes(q) || (l.niveau === "cvr" && l.noegle.includes(q)) || (l.by ?? "").toLowerCase().includes(q);
  });
}

/** Tallene øverst: antal kunder pr. KAM og antal låst uden KAM. */
export function kamKundeAntal(linjer: KamKundeLinje[]): { pr: Record<string, number>; uden: number } {
  const pr: Record<string, number> = {};
  let uden = 0;
  for (const l of linjer) {
    if (l.uden_kam) uden++;
    else if (l.kam_id) pr[l.kam_id] = (pr[l.kam_id] ?? 0) + 1;
  }
  return { pr, uden };
}
