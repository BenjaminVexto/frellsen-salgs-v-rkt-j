/**
 * Sælgernes hovedmenu og de faner, tidligere selvstændige sider er flyttet ind i.
 * Ren logik uden React, så rækkefølge, markering, faner pr. rolle og
 * viderestillinger kan testes ét sted.
 */

export const HOVEDPUNKTER = [
  { to: "/dashboard", label: "Mit overblik", shortLabel: "Overblik" },
  { to: "/virksomheder", label: "Virksomheder", shortLabel: "Firmaer" },
  { to: "/aftaler", label: "Aftaler", shortLabel: "Aftaler" },
  { to: "/salgsmuligheder", label: "Salgsmuligheder", shortLabel: "Salg" },
  { to: "/tilbud", label: "Tilbud", shortLabel: "Tilbud" },
  { to: "/kontaktlister", label: "Kontaktlister", shortLabel: "Lister" },
  { to: "/min-portefoelje", label: "Min salgsstatistik", shortLabel: "Statistik" },
] as const;

export const EKSTRAPUNKTER = [
  { to: "/afdelingspotentiale", label: "Afdelingspotentiale", shortLabel: "Potentiale" },
  { to: "/te-sortiment", label: "Te-sortiment", shortLabel: "Te" },
] as const;

export type MenuPunkt = (typeof HOVEDPUNKTER)[number] | (typeof EKSTRAPUNKTER)[number];

/** Menuen for en intern bruger. Salgssupport har ikke Kontaktlister. */
export function hovedmenu(o: { role: string | null; visPotentiale: boolean; visTe: boolean }): MenuPunkt[] {
  const punkter: MenuPunkt[] = HOVEDPUNKTER.filter((p) => !(o.role === "salgssupport" && p.to === "/kontaktlister"));
  if (o.visPotentiale) punkter.push(EKSTRAPUNKTER[0]);
  if (o.visTe) punkter.push(EKSTRAPUNKTER[1]);
  return punkter;
}

/** Gamle adresser, der nu er faner. */
export const FLYTTEDE_SIDER = {
  "/maskiner-service": { to: "/min-portefoelje", fane: "maskiner" },
  "/konkurrenter": { to: "/salgsmuligheder", fane: "konkurrenter" },
  "/forlaengelser": { to: "/aftaler", fane: "forlaenges" },
} as const;

function under(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** Er menupunktet aktivt? Undersider og gamle adresser markerer det punkt, de hører under. */
export function menuAktiv(pathname: string, to: string): boolean {
  if (under(pathname, to)) return true;
  for (const [gammel, ny] of Object.entries(FLYTTEDE_SIDER)) {
    if (ny.to === to && under(pathname, gammel)) return true;
  }
  return false;
}

/** Søgeparametre til viderestilling: behold de eksisterende tekstparametre og vælg fanen. */
export function soegningMedFane<F extends string>(search: Record<string, unknown>, fane: F): Record<string, string> & { fane: F } {
  const ud: Record<string, string> = {};
  for (const [k, v] of Object.entries(search)) {
    if (typeof v === "string" && v) ud[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") ud[k] = String(v);
  }
  return { ...ud, fane };
}

export type StatistikFane = "maalepunkter" | "portefoelje" | "fald" | "maskiner" | "analyse" | "bonus" | "salgskort" | "afregning";

/** Fanerne i Min salgsstatistik i visningsrækkefølge. Maskiner & Service vises ikke for salgssupport. */
export function statistikFaner(o: {
  role: string | null;
  seSom: boolean;
  visMaalepunkter: boolean;
  visAnalyse: boolean;
}): { value: StatistikFane; label: string }[] {
  const support = o.role === "salgssupport";
  const admin = o.role === "admin" && !o.seSom;
  const faner: { value: StatistikFane; label: string }[] = [];
  if (o.visMaalepunkter) faner.push({ value: "maalepunkter", label: "Målepunkter" });
  faner.push({ value: "portefoelje", label: "Portefølje" }, { value: "fald", label: "Kunder i fald" });
  if (!support) faner.push({ value: "maskiner", label: "Maskiner & Service" });
  if (o.visAnalyse && !support) faner.push({ value: "analyse", label: "Analyse" });
  if (o.visMaalepunkter && !support) faner.push({ value: "bonus", label: "Bonus" });
  if (admin) faner.push({ value: "salgskort", label: "Salgskort" }, { value: "afregning", label: "Afregning" });
  return faner;
}

/** Sælgeren fanen Maskiner & Service viser: admins sidevalg, ellers den viste bruger selv. */
export function maskinerSaelger(o: { admin: boolean; sideSaelger: string; egenId: string | null }): { saelgerId: string | null; alle: boolean } {
  if (o.admin) return o.sideSaelger === "all" ? { saelgerId: null, alle: true } : { saelgerId: o.sideSaelger, alle: false };
  return { saelgerId: o.egenId, alle: false };
}

export const SALGSMULIGHEDER_FANER = [
  { value: "muligheder", label: "Muligheder" },
  { value: "konkurrenter", label: "Konkurrenter" },
] as const;

export const AFTALER_FANER = [
  { value: "aftaler", label: "Aftaler" },
  { value: "forlaenges", label: "Skal forlænges" },
] as const;

/** Vælg fanen fra adressen; ukendte værdier giver standardfanen (den første). */
export function valgtFane<T extends string>(faner: readonly { value: T }[], fane: string | undefined): T {
  return faner.find((f) => f.value === fane)?.value ?? faner[0]!.value;
}
