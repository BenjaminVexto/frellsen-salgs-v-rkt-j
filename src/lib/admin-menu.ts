export const adminLinks = [
  { to: '/admin/overblik', label: 'Admin-overblik' },
] as const;
/** Siden, hvor administratoren tager stilling til emner. Tallet i menuen hører til her – og på gruppen, når den er lukket. */
export const GODKEND_EMNER_STI = '/admin/oplagte-emner';
export const adminGroups = [
  // SalesBot: det daglige øverst, opsætningen for sig. "Godkend emner" hedder sådan, så det ikke forveksles med sælgernes kontaktliste "Oplagte emner".
  { id: 'salesbot', label: 'SalesBot', items: [
    { to: '/admin/oplagte-emner', label: 'Godkend emner' },
    { to: '/admin/salesbot-soegning', label: 'Søgning og regler' },
    { to: '/admin/salesbot', label: 'Agenter og forbrug' },
  ] },
  { id: 'indhold', label: 'Import og indhold', items: [
    { to: '/admin/import', label: 'Import' },
    { to: '/admin/importhistorik', label: 'Importhistorik' },
    { to: '/admin/tilbudskatalog', label: 'Tilbudskatalog' },
    { to: '/admin/materialer', label: 'Materialer' },
  ] },
  { id: 'kvalitet', label: 'Datakvalitet', items: [
    { to: '/admin/kam-kunder', label: 'KAM-kunder' },
    { to: '/admin/dubletter', label: 'Dubletter' },
    { to: '/admin/soesterkonti', label: 'Søsterkonti' },
    { to: '/admin/efterfoelgere', label: 'Mulige efterfølgere' },
    { to: '/admin/koblingsforslag', label: 'P-enheder' },
    { to: '/admin/maskiner-uden-lokation', label: 'Maskiner uden afdeling' },
    { to: '/admin/maskiner-uden-aftale', label: 'Maskiner uden aftale' },
  ] },
  { id: 'opsaetning', label: 'Opsætning', items: [
    { to: '/admin/brugere', label: 'Brugere' },
    { to: '/admin/postnumre', label: 'Postnumre og regioner' },
  ] },
] as const;
export function adminActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}
export function adminGroupOpen(pathname: string, group: typeof adminGroups[number], choices: Record<string, boolean>) {
  return group.items.some(item => adminActive(pathname, item.to)) || choices[group.id] === true;
}
export function parseAdminChoices(value: string | null): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(value ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([key, val]) => adminGroups.some(g => g.id === key) && typeof val === 'boolean'));
  } catch { return {}; }
}
export function showAdminMenu(role: string | null, impersonating: boolean) {
  return role === 'admin' && !impersonating;
}
