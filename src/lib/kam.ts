/**
 * KAM er kun et mærke i CRM'et: den tildelte sælger følger altid Visma og ændres aldrig herfra.
 * Prioritet, når flere passer: KAM sat på virksomheden (CVR, ellers kontoen) → KP2-aftalens KAM → KP1-aftalens KAM.
 * Der beregnes eller foreslås aldrig en KAM automatisk. Ren logik uden database.
 */
import { kpKode } from "./master-agreement";
import { parseSegment3 } from "./customer-segment-mapping";

export type KamNiveau = "kp1" | "kp2" | "cvr" | "konto";
export type KamRaekke = { niveau: KamNiveau; noegle: string; kam_user_id: string };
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

/** KAM sat direkte på virksomheden (uden om aftalerne). */
export function virksomhedKam(konto: Pick<KamKonto, "id" | "cvr">, rows: KamRaekke[]): string | null {
  const n = virksomhedNoegle(konto);
  return raekke(rows, n.niveau, n.noegle);
}

export function findKam(konto: KamKonto, aftaler: AftaleKam[], rows: KamRaekke[]): { userId: string; kilde: KamKilde } | null {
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

/** Mærket øverst på virksomhedskortet. Udbudskunder får aldrig teksten "KAM", og der vises kun ét mærke. */
export function kamMaerke(navn: string | null | undefined, segment3: string | null | undefined): string | null {
  const n = navn?.trim() || null;
  if (erUdbudskunde(segment3)) return n ? `Udbud: ${n}` : "Udbud";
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
 * Udbudskunder (kundesegment 3 = 40) får aldrig "KAM". Svaret huskes pr. nøgle, så store lister ikke bliver langsomme.
 */
export function kamOpslag(aftaler: AftaleKam[], rows: KamRaekke[], navne: Record<string, string>): (konto: KamListeKonto) => string | null {
  const husk = new Map<string, string | null>();
  return (konto) => {
    if (erUdbudskunde(konto.segment3)) return null;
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
