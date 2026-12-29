import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for SalesBot agent 1B (nyheder og signaler). Al logik ligger i src/lib/salesbot (soegning.ts,
 * soeg-motor.server.ts) og i databasen. Ingen bliver kontaktet, og intet lægges på en liste.
 */
export const salesbotSoegningV1 = createWorkflow({
  id: "salesbot-soegning",
  version: "v1",
  description: "Søger efter nyheder om virksomheder, der snart skal flytte, bygge om eller har fået ny ansvarlig, ét distrikt ad gangen.",
  input: z.object({ type: z.enum(["nat", "manuel", "sammenlign"]), distriktId: z.string().optional(), bestiltAf: z.string().optional() }),
}).handler(async (ctx) => {
  const koerselId = await ctx.uuid({ id: "koersel-id", meta: { description: "Giver kørslen et nummer, så dens søgninger samles på én linje i loggen." } });
  const plan = await ctx.step(
    "planlaeg",
    async () => {
      const { planlaegSoegning } = await import("@/lib/salesbot/published-v1/soeg-db.server");
      return planlaegSoegning({ koerselId, type: ctx.input.type, distriktId: ctx.input.distriktId ?? null, bestiltAf: ctx.input.bestiltAf ?? null });
    },
    {
      timeout: 60000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 15000 },
      meta: {
        title: "Læg nattens søgeplan",
        description: `Vælger, hvad der skal søges efter i hvert aktivt distrikt.
- Natkørslen gør intet, når SalesBot eller agent 1B er slukket, og heller ikke i weekender og på danske helligdage.
- Hvert distrikt får højst det antal søgninger, agenten må lave pr. kald, og alle distrikter tilsammen højst nattens loft.
- De byer og emner, det er længst tid siden der er søgt på, kommer først. Måned og år sættes ind i søgeteksten.
- Distrikter, der ikke når med inden for loftet, står i loggen som "Ikke søgt".
- En sammenligning af modeller kører det samme ene distrikt på to modeller.`,
      },
    },
  );
  for (const job of plan.job) {
    await ctx.step(
      `soeg-${job.id}`,
      async () => {
        const { koerSalesbotSoegning } = await import("@/lib/salesbot/published-v1/soeg-db.server");
        return koerSalesbotSoegning(job.id);
      },
      {
        timeout: 900000,
        retry: { maxAttempts: 1 },
        meta: {
          title: "Søg i ét distrikt",
          description: `Lader agent 1B lave distriktets søgninger på nettet og aflevere de fund, der tyder på en kommende flytning, et nyt domicil, en ombygning, en ny afdeling, en ny ansvarlig eller et opkøb.
- Gør intet, når SalesBot er slukket eller månedsloftet er nået; distriktet står så som "Ikke søgt".
- Et fund kasseres, når dets link ikke var blandt søgeresultaterne, eller når hændelsen er sket for mere end 2 måneder siden.
- Fundet kobles kun til en virksomhed, når navn og by passer på præcis én; ellers lægges det under "Skal afklares".
- Nuværende kunder og virksomheder, filteret afviser, gemmes ikke; de tælles pr. årsag i loggen.
- Samme hændelse fra flere kilder eller nætter bliver til ét signal.
- En sammenligning af modeller gemmer kun i loggen og opretter ingen signaler.
- En fejl i ét distrikt stopper ikke de andre. Ingen bliver kontaktet, og intet lægges på en liste.`,
          group: { id: "distrikter", label: "Distrikter" },
        },
      },
    );
  }
});
