import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for den daglige, automatiske tildeling af KAM. Al logik ligger i databasen (kam_auto_tildel).
 * KAM er kun et mærke: tildelt sælger, provision, udløbslister og aftaler ændres aldrig.
 */
export const kamTildeling = createWorkflow({
  id: "kam-tildeling",
  version: "v1",
  description: "Sætter hver morgen KAM på nye KAM-kunder og fjerner den fra kunder, der er blevet offentlige eller ikke længere er kunder.",
  input: z.object({}),
}).handler(async (ctx) => {
  await ctx.step(
    "tildel",
    async () => {
      const { koerKamAuto } = await import("@/lib/kam.server");
      return koerKamAuto();
    },
    {
      timeout: 120000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 60000 },
      meta: {
        title: "Tildel KAM automatisk",
        description: `Gennemgår kunderne i afdeling 11 (aktive, sovende og servicekunder), samlet pr. CVR-nummer.
- KAM-kunde: kæde/koncern, kantine eller indkøbsforening; mindst 3 adresser med mindst 2 sælgere; eller mindst 500.000 kr. på 12 måneder.
- Offentlige kunder får aldrig KAM.
- KAM vælges efter hovedkontorets postnummer: under 5000 øst, ellers vest.
- Rækker sat af et menneske røres aldrig. En automatisk KAM fjernes kun, når kunden er blevet offentlig eller ikke længere er kunde.
- Ingen beskeder, aktiviteter eller opgaver; tildelt sælger ændres ikke.`,
      },
    },
  );
});
