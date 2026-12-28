import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import type { DirektoerJobLinje, DirektoerOverblik } from "@/lib/cvr-direktoer-koe";

async function kraevAdmin(sb: any, userId: string) {
  const { data } = await sb.rpc("is_admin", { _user_id: userId });
  if (!data) throw new Error("Kun administratorer");
}

/**
 * Opretter et job, der henter direktør fra CVR. Listens virksomheder (hvis angivet) køres først.
 * Jobbet køres færdigt af serveren i baggrunden – ingen side behøver være åben.
 */
export const startDirektoerJob = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z.object({
      company_ids: z.array(z.string().uuid()).max(50000).optional(),
      alle_cvr_emner: z.boolean().optional(),
      foerst_liste_id: z.string().uuid().optional(),
      beskrivelse: z.string().max(200).optional(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    await kraevAdmin(context.supabase, context.userId);
    const { hentAlle } = await import("@/lib/hent-alle");
    const ids: string[] = [];
    const set = new Set<string>();
    const add = (x: string) => { if (!set.has(x)) { set.add(x); ids.push(x); } };
    if (data.foerst_liste_id) {
      const a = await hentAlle<any>((f, t) =>
        context.supabase.from("contact_list_assignments").select("id, company_id").eq("contact_list_id", data.foerst_liste_id!).order("id").range(f, t) as any);
      a.forEach((r) => add(r.company_id));
    }
    (data.company_ids ?? []).forEach(add);
    if (data.alle_cvr_emner) {
      const c = await hentAlle<any>((f, t) =>
        context.supabase.from("companies").select("id").eq("customer_type", "nyt_emne").contains("sources", ["cvr"]).order("id").range(f, t) as any);
      c.forEach((r) => add(r.id));
    }
    if (!ids.length) return { job_id: null as string | null, total: 0 };
    const { data: job, error } = await (context.supabase as any)
      .from("cvr_direktoer_job")
      .insert({ company_ids: ids, created_by: context.userId, beskrivelse: data.beskrivelse ?? null })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { job_id: job.id as string, total: ids.length };
  });

/**
 * Tal til afsnittet "Kontaktperson fra CVR" under Admin > Import. Jobbene køres af serveren i baggrunden
 * (cvr-direktoer-koe); her læses kun.
 */
export const getDirektoerOverblik = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }): Promise<DirektoerOverblik> => {
    await kraevAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = supabaseAdmin as any;
    const felter = "id, status, naeste, fundet, beskrivelse, fejl, opdateret_at, kilde, antal:company_ids";
    const syvDage = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [tal, koerer, seneste, fejl] = await Promise.all([
      sb.rpc("cvr_direktoer_overblik"),
      sb.from("cvr_direktoer_job").select(felter).eq("status", "koerer").order("created_at").limit(1),
      sb.from("cvr_direktoer_job").select(felter).order("opdateret_at", { ascending: false }).limit(1),
      sb.from("cvr_direktoer_job").select(felter).eq("status", "fejl").gte("opdateret_at", syvDage).order("opdateret_at", { ascending: false }).limit(3),
    ]);
    for (const r of [tal, koerer, seneste, fejl]) if (r.error) throw new Error(r.error.message);
    const linje = (j: any): DirektoerJobLinje => ({
      id: j.id, status: j.status, naeste: j.naeste, total: (j.antal ?? []).length, fundet: j.fundet, beskrivelse: j.beskrivelse, fejl: j.fejl, opdateret_at: j.opdateret_at, kilde: j.kilde,
    });
    return {
      emner: Number(tal.data?.emner ?? 0),
      med_direktoer: Number(tal.data?.med_direktoer ?? 0),
      server: tal.data?.server ?? null,
      koerer: koerer.data?.[0] ? linje(koerer.data[0]) : null,
      seneste: seneste.data?.[0] ? linje(seneste.data[0]) : null,
      fejlede: ((fejl.data ?? []) as any[]).map(linje),
    };
  });
