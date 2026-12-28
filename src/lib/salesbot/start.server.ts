import { startRun, WorkflowNotPublishedError } from "@lovable.dev/workflows-sdk";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { salesbotJob } from "@/lib/workflows/salesbot-job";

/** Starter én kørsel pr. bestilt job. Et job, der ikke kan startes, markeres som fejl, så det ikke bliver liggende i kø. */
export async function startSalesbotJob(jobIds: string[]): Promise<{ startet: number; fejl: string | null }> {
  let startet = 0;
  let fejl: string | null = null;
  for (const jobId of jobIds) {
    try {
      await startRun(salesbotJob, { jobId }, { idempotencyKey: `salesbot:${jobId}` });
      startet++;
    } catch (e) {
      fejl = e instanceof WorkflowNotPublishedError ? "SalesBot er ikke publiceret endnu" : "Jobbet kunne ikke startes";
      console.error("[salesbot] start fejlede", e instanceof Error ? e.name : "fejl");
      await (supabaseAdmin as any).rpc("salesbot_fejl", { _job: jobId, _fejl: fejl, _igen: false });
    }
  }
  return { startet, fejl };
}
