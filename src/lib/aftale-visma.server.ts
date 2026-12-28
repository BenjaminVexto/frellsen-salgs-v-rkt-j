import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hentAlle } from "@/lib/hent-alle";
import { aftaleVismaNavn, vismaIndeks, type GruppePar, type VismaIndeks } from "@/lib/aftale-visma";

/** Vismas prisgrupper med navn og antal konti (afløste konti er ikke med). Læses kun af serveren. */
export async function hentGruppePar(): Promise<GruppePar[]> {
  return hentAlle<GruppePar>((fra, til) =>
    (supabaseAdmin as any).rpc("prisgruppe_konti").order("k1", { ascending: true, nullsFirst: true }).order("k2", { ascending: true, nullsFirst: true }).range(fra, til),
  );
}

export async function hentVismaIndeks(): Promise<VismaIndeks> {
  return vismaIndeks(await hentGruppePar());
}

/** Sætter Vismas navn på aftalerækker ved visning. Det gemte navn ændres ikke. */
export function medVismaNavn<T extends { name: string; kp1_code: string | null; kp2_code: string | null }>(rows: T[], idx: VismaIndeks): T[] {
  return rows.map((a) => ({ ...a, name: aftaleVismaNavn(a, idx) }));
}
