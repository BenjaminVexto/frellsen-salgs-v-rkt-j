/**
 * CVR P-enhed-synkroniseringskø — worker endpoint.
 * Kaldes hvert minut af pg_cron. Plukker 2 pending jobs pr. tick,
 * markerer dem 'processing', synkroniserer P-enheder og markerer
 * 'done' eller 'failed'. Max 3 forsøg pr. job.
 * Hængende jobs ('processing' > 10 min) genoprettes før nye plukkes.
 * Efter P-enhedsjobbene køres højst ét trin af "Kontaktperson fra CVR" (cvr-direktoer-koe).
 */
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { syncPenhederByCvrs } from "@/lib/cvr-penhed-sync.server";
import { koerDirektoerKoeServer } from "@/lib/cvr-direktoer-koe.server";

const MAX_ATTEMPTS = 3;
const BATCH_PER_TICK = 2;
const DIREKTOER_TIDSGRAENSE_MS = 20_000;

export const Route = createFileRoute("/api/public/hooks/process-penhed-sync")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const provided =
          request.headers.get("apikey") ??
          request.headers.get("x-cron-secret") ??
          request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
          null;
        const anon =
          process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;
        const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
        const ok = !!provided && (provided === anon || provided === service);
        if (!ok) return new Response("Unauthorized", { status: 401 });

        const start = Date.now();
        const penhed = await penhedTrin();
        // Kontaktperson fra CVR deler arbejderen: højst ét trin (ét CVR-kald) pr. minut, og først når
        // P-enhedsjobbene er kørt – og kun hvis der er tid tilbage, så det aldrig går ud over P-enhedssynken.
        const direktoer = Date.now() - start < DIREKTOER_TIDSGRAENSE_MS ? await koerDirektoerKoeServer() : { status: "sprunget_over" as const };
        return Response.json({ ...penhed.body, direktoer }, { status: penhed.status });
      },
    },
  },
});

async function penhedTrin(): Promise<{ status: number; body: Record<string, unknown> }> {
  // Genopret hængende jobs før nye plukkes.
  // Jobs under 3 forsøg og >10 min 'processing' → 'pending' (reclaim).
  // Jobs med ≥3 forsøg og stadig hængende → 'failed' (opgivet).
  await supabaseAdmin
    .from("cvr_penhed_sync_jobs")
    .update({ status: "pending", started_at: null })
    .eq("status", "processing")
    .lt("started_at", new Date(Date.now() - 10 * 60 * 1000).toISOString())
    .lt("attempts", MAX_ATTEMPTS);
  await supabaseAdmin
    .from("cvr_penhed_sync_jobs")
    .update({ status: "failed", last_error: "timeout/hængende job" })
    .eq("status", "processing")
    .lt("started_at", new Date(Date.now() - 10 * 60 * 1000).toISOString())
    .gte("attempts", MAX_ATTEMPTS);

  const { data: candidates, error: selErr } = await supabaseAdmin
    .from("cvr_penhed_sync_jobs")
    .select("id")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(BATCH_PER_TICK);
  if (selErr) return { status: 500, body: { error: selErr.message } };
  if (!candidates?.length) {
    return { status: 200, body: { processed: 0, message: "ingen pending jobs" } };
  }
  const ids = candidates.map((c: any) => c.id as string);

  const { data: claimed, error: claimErr } = await supabaseAdmin
    .from("cvr_penhed_sync_jobs")
    .update({ status: "processing", started_at: new Date().toISOString() })
    .in("id", ids)
    .eq("status", "pending")
    .select("id, cvrs, attempts");
  if (claimErr) return { status: 500, body: { error: claimErr.message } };
  if (!claimed?.length) {
    return { status: 200, body: { processed: 0, message: "ingen jobs claimet" } };
  }

  const results: Array<{
    id: string;
    status: string;
    synced?: number;
    error?: string;
  }> = [];
  for (const job of claimed as any[]) {
    const jobId = job.id as string;
    const cvrs = (job.cvrs as string[]) ?? [];
    const attempts = (job.attempts as number) ?? 0;
    let perCvr: Record<string, number> = {};
    try {
      const res = await syncPenhederByCvrs(cvrs);
      perCvr = res.perCvr;
      if (res.error) throw new Error(res.error);
      // Registrér resultatet pr. CVR i statustabellen (også 0-hit).
      for (const cvr of cvrs) {
        await supabaseAdmin.rpc("penhed_sync_registrer" as any, {
          _cvr: cvr,
          _status: "ok",
          _antal: res.perCvr[cvr] ?? 0,
          _fejl: null,
        } as any);
      }
      await supabaseAdmin
        .from("cvr_penhed_sync_jobs")
        .update({
          status: "done",
          synced_count: res.synced,
          finished_at: new Date().toISOString(),
          attempts: attempts + 1,
        })
        .eq("id", jobId);
      results.push({ id: jobId, status: "done", synced: res.synced });
    } catch (e: any) {
      // Registrér fejl pr. CVR (CVR'er der nåede at blive synket, markeres ok)
      const fejlTxt = String(e?.message ?? e).slice(0, 2000);
      for (const cvr of cvrs) {
        const okCvr = cvr in perCvr;
        await supabaseAdmin.rpc("penhed_sync_registrer" as any, {
          _cvr: cvr,
          _status: okCvr ? "ok" : "fejl",
          _antal: perCvr[cvr] ?? 0,
          _fejl: okCvr ? null : fejlTxt,
        } as any);
      }
      const newAttempts = attempts + 1;
      const finalStatus = newAttempts >= MAX_ATTEMPTS ? "failed" : "pending";
      await supabaseAdmin
        .from("cvr_penhed_sync_jobs")
        .update({
          status: finalStatus,
          attempts: newAttempts,
          last_error: String(e?.message ?? e).slice(0, 2000),
          finished_at:
            finalStatus === "failed" ? new Date().toISOString() : null,
          started_at: null,
        })
        .eq("id", jobId);
      results.push({
        id: jobId,
        status: finalStatus,
        error: String(e?.message ?? e),
      });
    }
  }

  return { status: 200, body: { processed: results.length, results } };
}
