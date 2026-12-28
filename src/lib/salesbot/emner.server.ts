import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { emneDb, koerUgensEmner, type KoerselResultat } from "./emner-koersel";

/** Den planlagte kørsel mandag morgen (App Workflow). Gør intet, når hovedafbryderen eller agent 1A er slukket. */
export function koerPlanlagteEmner(): Promise<KoerselResultat> {
  return koerUgensEmner(emneDb(supabaseAdmin), { kilde: "plan", nu: new Date() });
}
