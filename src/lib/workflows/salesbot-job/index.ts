import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for SalesBot-motoren (src/lib/salesbot/motor.server.ts). Al logik ligger i motoren og
 * databasen, så motoren kan flyttes til en anden server uden at ændre reglerne.
 */
export const salesbotJob = createWorkflow({
  id: "salesbot-job",
  version: "v1",
  description: "Kører ét bestilt SalesBot-job for ét emne på en egen liste.",
  input: z.object({ jobId: z.string() }),
}).handler(async (ctx) => {
  const foerste = await ctx.step(
    "koer-job",
    async () => {
      const { koerSalesbotJob } = await import("@/lib/salesbot/db.server");
      return koerSalesbotJob(ctx.input.jobId);
    },
    {
      timeout: 600000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
      meta: {
        title: "Kør det bestilte job",
        description: `Lader den bestilte agent arbejde med ét emne: find kontaktperson eller skriv oplæg.
- Gør intet, hvis SalesBot eller agenten er slukket, månedsloftet er nået eller døgnkvoten er brugt; jobbet får så status Stoppet.
- Sender kun virksomhedens navn, CVR, adresse, branche, ansatte, website, hovednummer, anledning og kontaktpersoners navn og titel.
- En fundet kontaktperson med høj eller middel sikkerhed oprettes på virksomheden, hvis navnet ikke findes i forvejen.
- Et eksisterende oplæg overskrives kun, når der er bestilt "Lav nyt oplæg".
- Sender aldrig mail eller sms og kontakter ingen.
- Prøver højst to gange.`,
      },
    },
  );
  const naeste = foerste.naesteJobId;
  if (naeste) {
    await ctx.step(
      "koer-oplaeg",
      async () => {
        const { koerSalesbotJob } = await import("@/lib/salesbot/db.server");
        return koerSalesbotJob(naeste);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
        meta: {
          title: "Skriv oplæg bagefter",
          description: "Skriver et oplæg til emnet, lige efter at kontaktpersonen er fundet. De samme grænser for loft, kvote og slukkede agenter gælder.",
          branches: [{ id: "oplaeg-mangler", description: "Emnet mangler et oplæg, og oplægs-agenten er tændt" }],
        },
      },
    );
  }
});
