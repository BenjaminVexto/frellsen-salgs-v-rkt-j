import { startRun, WorkflowNotPublishedError } from "@lovable.dev/workflows-sdk";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { salesbotAflevering } from "@/lib/workflows/salesbot-aflevering";
import { lavAfleverPlan } from "./aflevering";
import { danskDato } from "./emner";
import { hentKunderPaaVej, hentListe } from "./oplagte-db";

/**
 * Afleveringen efter nattens søgning. Beslutningen træffes i ren kode (aflevering.ts), og alt skrives i ét trin af
 * databasen (salesbot_aflever), som kun serveren må kalde. Er kontakten "Aflever direkte til sælgerne" slukket – eller
 * er det knappen "Behandl kendte fund igen" – oprettes, sendes og pauses intet: beslutningen gemmes kun som "ville".
 */
export async function koerAflevering(i: { type: "nat" | "manuel" }): Promise<{ koert: boolean; direkte: boolean; poster: number; afleveret: number; job: { id: string }[] }> {
  const sb = supabaseAdmin as any;
  const { data: ind, error } = await sb.from("salesbot_indstillinger").select("aktiv").maybeSingle();
  if (error) throw new Error(error.message);
  if (!ind?.aktiv) return { koert: false, direkte: false, poster: 0, afleveret: 0, job: [] };
  if (i.type === "nat") {
    // Læring: emner, sælgeren har afvist som ikke relevante, kommer ikke igen på samme hændelse.
    const l = await sb.rpc("salesbot_laer_afvisninger");
    if (l.error) throw new Error(l.error.message);
  }
  const nu = new Date();
  const [liste, kunder] = await Promise.all([hentListe(sb, nu), hentKunderPaaVej(sb, nu)]);
  const plan = lavAfleverPlan({ a: liste.a, kunder, idag: danskDato(nu) });
  const r = await sb.rpc("salesbot_aflever", { _plan: plan, _kun_proeve: i.type !== "nat" });
  if (r.error) throw new Error(r.error.message);
  const raekker = ((r.data?.raekker ?? []) as { tilstand: string; job_id: string | null; gentaget?: boolean }[]);
  return {
    koert: true, direkte: !!r.data?.direkte, poster: plan.length,
    afleveret: raekker.filter((x) => x.tilstand === "afleveret" && !x.gentaget).length,
    job: raekker.filter((x) => !!x.job_id).map((x) => ({ id: x.job_id as string })),
  };
}

/** Knappen "Behandl kendte fund igen": samme behandling som om natten, men uden nye nyhedssøgninger og uden aflevering. */
export async function startBehandling(bestiltAf: string, noegle: string): Promise<void> {
  try {
    await Promise.race([
      startRun(salesbotAflevering, { type: "manuel", bestiltAf }, { idempotencyKey: noegle }),
      new Promise<never>((_, afvis) => setTimeout(() => afvis(new Error("frist")), 20_000)),
    ]);
  } catch (e) {
    console.error("[salesbot] behandling kunne ikke startes", e instanceof Error ? e.name : "fejl");
    throw new Error(e instanceof WorkflowNotPublishedError ? "Behandlingen kan først startes, når CRM'et er publiceret med denne ændring" : "Behandlingen kunne ikke startes. Prøv igen");
  }
}
