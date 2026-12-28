import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { koerFrister, opdaterCvrSignaler } from "./oplagte-db";

/** Den daglige kørsel (App Workflow). Kalder ingen AI og kontakter ingen. */
export async function hentDagensCvrSignaler() {
  const sb = supabaseAdmin as any;
  // Signaler findes kun, mens hovedafbryderen er tændt; knappen på siden virker altid.
  const { data } = await sb.from("salesbot_indstillinger").select("aktiv").maybeSingle();
  if (!data?.aktiv) return { koert: false, fundet: 0, nye: 0 };
  return { koert: true, ...(await opdaterCvrSignaler(sb, new Date())) };
}

export function koerDagensFrister() {
  return koerFrister(supabaseAdmin as any, new Date());
}
