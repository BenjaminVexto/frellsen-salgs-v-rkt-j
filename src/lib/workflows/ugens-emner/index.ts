import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for SalesBot agent 1A (src/lib/salesbot/emner.ts). Al logik ligger i koden og databasen.
 * Agent 1A er ren kode: ingen modelkald, ingen websøgning, og den kontakter ingen.
 */
export const ugensEmner = createWorkflow({
  id: "ugens-emner",
  version: "v1",
  description: "Foreslår hver mandag morgen op til 10 nye emner pr. distrikt, som en administrator skal godkende.",
  input: z.object({}),
}).handler(async (ctx) => {
  await ctx.step(
    "foreslaa-emner",
    async () => {
      const { koerPlanlagteEmner } = await import("@/lib/salesbot/emner.server");
      return koerPlanlagteEmner();
    },
    {
      timeout: 120000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 60000 },
      meta: {
        title: "Foreslå ugens emner",
        description: `Vælger op til 10 adresser pr. aktivt distrikt og gemmer dem som forslag på siden Ugens emner.
- Gør intet, når SalesBots hovedafbryder eller agent 1A er slukket.
- Vælger kun adresser med mindst 25 ansatte, som ikke er kunder, ikke er i dialog og ikke har sagt nej.
- Ikke-behandlede forslag erstattes; godkendte og afviste røres ikke, så der aldrig opstår dubletter.
- Kalder ingen AI, søger ikke på nettet og kontakter ingen. Intet lægges på en liste, før en administrator godkender.`,
      },
    },
  );
});
