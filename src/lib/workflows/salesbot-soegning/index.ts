import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";
import { salesbotSoegningV1 } from "./v1";

/**
 * Tynd udløser for SalesBot agent 1B (nyheder og signaler). Al logik ligger i src/lib/salesbot (soegning.ts,
 * soeg-motor.server.ts) og i databasen. Ingen bliver kontaktet, og intet lægges på en liste.
 */
export const salesbotSoegning = createWorkflow({
  id: "salesbot-soegning",
  version: "v2",
  description: "Søger først i landsdækkende kilder, dernæst i distrikterne, efter virksomheder og kunder på vej til nye lokaler.",
  input: z.object({ type: z.enum(["nat", "manuel", "sammenlign"]), distriktId: z.string().optional(), bestiltAf: z.string().optional() }),
}).previousVersions([salesbotSoegningV1]).handler(async (ctx) => {
  const koerselId = await ctx.uuid({ id: "koersel-id", meta: { title: "Nummerér nattens søgning", description: "Giver kørslen et nummer, så dens søgninger samles på én linje i loggen." } });
  const plan = await ctx.step(
    "planlaeg",
    async () => {
      const { planlaegSoegning } = await import("@/lib/salesbot/soeg-db.server");
      return planlaegSoegning({ koerselId, type: ctx.input.type, distriktId: ctx.input.distriktId ?? null, bestiltAf: ctx.input.bestiltAf ?? null });
    },
    {
      timeout: 60000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 15000 },
      meta: {
        title: "Læg nattens søgeplan",
        description: `Vælger nattens søgninger: først de landsdækkende kilder, derefter byerne.
- Gør intet, når SalesBot eller 1B er slukket, og heller ikke i weekender og på danske helligdage.
- Én kørsel pr. kildegruppe med højst to søgninger, kun på gruppens domæner; derefter én søgning pr. distrikt.
- Højst to byer pr. søgning, uden OR og uden månedsnavn; årstallet er det år, indflytningen ventes.
- De emner og områder, det er længst tid siden der er søgt på, kommer først.
- Højst tolv søgninger i alt; den beregnede højeste natpris på Haiku skal være under 0,40 USD.
- En sammenligning bruger de samme bysøgninger på to modeller og gemmer kun loggen.`,
      },
    },
  );
  for (const job of plan.job) {
    await ctx.step(
      `soeg-${job.id}`,
      async () => {
        const { koerSalesbotSoegning } = await import("@/lib/salesbot/soeg-db.server");
        return koerSalesbotSoegning(job.id);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 1 },
        meta: {
          title: "Søg i kilder eller byer",
          description: `Søger i én kildegruppe eller ét distrikt og gemmer de fundne hændelser.
- Hvert kald, også genforsøg og kildesider, går gennem budgetvagten; en afvist kilde logges, og de øvrige fortsætter.
- Kildens dato bekræftes af søgeresultatet eller den hentede side, aldrig af modellen alene.
- Ændringer af stedet er stærke inden for tolv måneder; længere ude gemmes de under Kommer senere.
- Stærke fund om nuværende kunder gemmes kun under Kunder på vej, aldrig som emner eller på kontaktlister.
- Samme hændelse fra flere kilder er ét fund; forskellige nye adresser er forskellige hændelser.
- Et afkortet svar prøves én gang igen med genbrugte resultater; et fejlet job ændrer ikke rotationen.
- Intet sendes automatisk, og ingen kunde kontaktes. En fejl stopper ikke de andre søgninger.`,
          group: { id: "distrikter", label: "Distrikter" },
        },
      },
    );
  }
});
