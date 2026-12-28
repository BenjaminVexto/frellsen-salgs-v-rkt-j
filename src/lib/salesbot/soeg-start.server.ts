import { startRun, WorkflowNotPublishedError } from "@lovable.dev/workflows-sdk";
import { salesbotSoegning } from "@/lib/workflows/salesbot-soegning";

/** Starter en søgning, som en administrator har bestilt. Planen og jobbene oprettes først i selve kørslen. */
export async function startSoegning(input: { type: "manuel" | "sammenlign"; distriktId?: string; bestiltAf: string }, noegle: string): Promise<void> {
  try {
    await Promise.race([
      startRun(salesbotSoegning, input, { idempotencyKey: noegle }),
      new Promise<never>((_, afvis) => setTimeout(() => afvis(new Error("frist")), 20_000)),
    ]);
  } catch (e) {
    console.error("[salesbot] søgning kunne ikke startes", e instanceof Error ? e.name : "fejl");
    throw new Error(e instanceof WorkflowNotPublishedError ? "Søgningen kan først startes, når CRM'et er publiceret med agent 1B" : "Søgningen kunne ikke startes. Prøv igen");
  }
}
