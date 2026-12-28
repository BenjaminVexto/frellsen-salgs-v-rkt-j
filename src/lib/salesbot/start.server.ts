import { startRun, WorkflowNotPublishedError } from "@lovable.dev/workflows-sdk";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { salesbotJob } from "@/lib/workflows/salesbot-job";
import { startMedFrist } from "./koe";

/** Starter én kørsel pr. bestilt job, højst 20 sekunder i alt. Et job, der ikke kan startes, markeres som fejl, så det ikke bliver liggende i kø. */
export function startSalesbotJob(jobIds: string[]): Promise<{ startet: number; fejl: string | null }> {
  return startMedFrist(jobIds, {
    start: async (jobId) => {
      await startRun(salesbotJob, { jobId }, { idempotencyKey: `salesbot:${jobId}` });
    },
    fejltekst: (e) => {
      console.error("[salesbot] start fejlede", e instanceof Error ? e.name : "fejl");
      return e instanceof WorkflowNotPublishedError ? "SalesBot er ikke publiceret endnu" : "Jobbet kunne ikke startes";
    },
    markerFejl: async (jobId, tekst) => {
      await (supabaseAdmin as any).rpc("salesbot_fejl", { _job: jobId, _fejl: tekst, _igen: false });
    },
  });
}
