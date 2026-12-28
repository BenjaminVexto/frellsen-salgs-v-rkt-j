/**
 * Aftaler kommer kun fra Vismas kundeprisgrupper. Her udledes navnet og antallet af konti fra Visma ved visning,
 * så en aftale aldrig hedder "Kundeprisgruppe 43", og så KP1 43 (Coor) og KP2 43 (Meyers) ikke forveksles.
 * Ren logik uden database – kan bruges i browseren og i test.
 */
import { kpKode } from "./master-agreement";

export type Niveau = "kp1" | "kp2";

/** Én række fra SQL prisgruppe_konti(): konti pr. par af KP1/KP2 (afløste konti er ikke med). */
export type GruppePar = { k1: string | null; k2: string | null; navn1: string | null; navn2: string | null; konti: number; aktive: number };
export type Antal = { konti: number; aktive: number };
export type VismaIndeks = { navn: Record<Niveau, Record<string, string>>; antal: Record<Niveau, Record<string, Antal>>; par: Record<string, Antal> };

/** "70 [FUS (16 kommuner)]" → "FUS (16 kommuner)". Uden navn (fx "365" eller "0") gives null. */
export function gruppeNavn(raa: string | null | undefined): string | null {
  const s = String(raa ?? "").trim();
  if (!s) return null;
  const m = s.match(/^\d+\s*\[\s*(.*?)\s*\]?\s*$/);
  const navn = (m ? m[1] : s.replace(/^\d+\s*/, "")).replace(/\s+/g, " ").trim();
  return navn || null;
}

const ren = (v: string | null | undefined) => String(v ?? "").trim() || null;

export function vismaIndeks(rows: GruppePar[]): VismaIndeks {
  const idx: VismaIndeks = { navn: { kp1: {}, kp2: {} }, antal: { kp1: {}, kp2: {} }, par: {} };
  const laeg = (m: Record<string, Antal>, k: string, r: GruppePar) => {
    const a = (m[k] ??= { konti: 0, aktive: 0 });
    a.konti += Number(r.konti) || 0;
    a.aktive += Number(r.aktive) || 0;
  };
  for (const r of rows) {
    if (r.k1) {
      laeg(idx.antal.kp1, r.k1, r);
      const n = gruppeNavn(r.navn1);
      if (n) idx.navn.kp1[r.k1] = n;
    }
    if (r.k2) {
      laeg(idx.antal.kp2, r.k2, r);
      const n = gruppeNavn(r.navn2);
      if (n) idx.navn.kp2[r.k2] = n;
    }
    if (r.k1 && r.k2) laeg(idx.par, `${r.k1}|${r.k2}`, r);
  }
  return idx;
}

type Koder = { kp1_code: string | null; kp2_code: string | null };

/** Konti på aftalen: KP2-koden, KP1-koden – eller begge, når aftalen har begge (så skal begge passe). */
export function aftaleAntal(a: Koder, idx: VismaIndeks): Antal {
  const k1 = ren(a.kp1_code);
  const k2 = ren(a.kp2_code);
  const tom = { konti: 0, aktive: 0 };
  if (k1 && k2) return idx.par[`${k1}|${k2}`] ?? tom;
  if (k2) return idx.antal.kp2[k2] ?? tom;
  if (k1) return idx.antal.kp1[k1] ?? tom;
  return tom;
}

/** Aftalens navn i Visma. Det gemte navn bruges kun, når Visma ikke har et navn for koden. */
export function aftaleVismaNavn(a: Koder & { name?: string | null }, idx: VismaIndeks): string {
  const k1 = ren(a.kp1_code);
  const k2 = ren(a.kp2_code);
  return (k2 ? idx.navn.kp2[k2] : null) ?? (k1 ? idx.navn.kp1[k1] : null) ?? (a.name?.trim() || "Aftale uden navn");
}

/** "KP2 43" – vises altid sammen med navnet, fordi samme nummer kan være to forskellige aftaler. */
export function kodeTekst(a: Koder): string | null {
  const k1 = ren(a.kp1_code);
  const k2 = ren(a.kp2_code);
  if (k1 && k2) return `KP1 ${k1} + KP2 ${k2}`;
  return k2 ? `KP2 ${k2}` : k1 ? `KP1 ${k1}` : null;
}

/**
 * Generelle koder er ikke aftaler: de beskriver en kundetype, en rabattype, eksport, interne konti eller lukkede grupper.
 * De vises derfor ikke som aftalemærke på virksomhedskortet. Listen er skrevet ud, så den kan læses og rettes ét sted.
 */
export const GENERELLE_KODER: Record<Niveau, ReadonlySet<string>> = {
  kp1: new Set([
    "0", "4", "12", "20", "21", "60", "199", "200", "400", "900",
    "1015", "1046", "1049", "1051", "1052", "1055", "1060", "1070", "1071", "1073", "1074", "1076", "1078", "1079", "1090", "1096", "1099",
  ]),
  kp2: new Set(["0", "1", "2", "13", "97", "98", "99", "111", "112", "131", "132", "201", "205", "220"]),
};

export function erGenerelKode(niveau: Niveau, kode: string | null | undefined, navn?: string | null): boolean {
  const k = ren(kode);
  if (!k) return true;
  if (GENERELLE_KODER[niveau].has(k)) return true;
  // Uden navn er det ikke en aftale, og lukkede/interne grupper er det heller ikke.
  return !navn || /^(lukket|intern)\b/i.test(navn);
}

export type AftaleMaerke = { navn: string; niveau: Niveau; kode: string };

/**
 * Aftalens navn som mærke på virksomhedskortet: den mest specifikke rigtige aftale (KP2 før KP1).
 * KP2-navne slutter ofte med KP1-koden ("DFSI  49", "Alm. Brand aftale (60)"); den skæres af.
 */
export function aftaleMaerke(segment1: string | null | undefined, segment2: string | null | undefined): AftaleMaerke | null {
  const k1 = kpKode(segment1);
  const k2 = kpKode(segment2);
  const n2 = gruppeNavn(segment2);
  if (k2 && n2 && !erGenerelKode("kp2", k2, n2)) {
    const kort = k1 ? n2.replace(new RegExp(`\\s*\\(?(?<!\\d)${k1}\\)?$`), "").trim() : n2;
    return { navn: kort || n2, niveau: "kp2", kode: k2 };
  }
  const n1 = gruppeNavn(segment1);
  if (k1 && n1 && !erGenerelKode("kp1", k1, n1)) return { navn: n1, niveau: "kp1", kode: k1 };
  return null;
}
