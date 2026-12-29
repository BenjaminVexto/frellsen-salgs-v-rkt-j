/**
 * Nattens automatiske tildeling af KAM. Al logik ligger i SQL kam_auto_tildel (kun serverens adgang): rækker sat af et
 * menneske røres aldrig, og der oprettes ingen notifikationer, aktiviteter eller opgaver. Tildelt sælger ændres aldrig.
 */
export async function koerKamAuto(): Promise<{ nye: number; flyttet: number; slettet: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await (supabaseAdmin as any).rpc("kam_auto_tildel");
  if (error) throw new Error(error.message);
  const antal = (k: string) => (Array.isArray(data?.[k]) ? data[k].length : 0);
  return { nye: antal("nye"), flyttet: antal("flyttet"), slettet: antal("slettet") };
}
