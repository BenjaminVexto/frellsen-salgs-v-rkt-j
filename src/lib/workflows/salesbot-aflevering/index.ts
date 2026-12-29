import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for det, SalesBot selv gør efter nattens søgning: finder virksomheden bag uløste fund, samler dubletter
 * og afleverer det, der skal handles på. Al logik ligger i src/lib/salesbot (loes.server.ts, aflevering.ts) og i
 * databasen (salesbot_aflever). SalesBot kontakter aldrig en kunde eller et emne.
 */
export const salesbotAflevering = createWorkflow({
  id: "salesbot-aflevering",
  version: "v1",
  description: "Finder virksomheden bag nattens fund og afleverer færdige emner til sælgerne, når kontakten er tændt.",
  input: z.object({ type: z.enum(["nat", "manuel"]), bestiltAf: z.string().optional() }),
}).handler(async (ctx) => {
  const plan = await ctx.step(
    "planlaeg",
    async () => {
      const { planlaegLoes } = await import("@/lib/salesbot/soeg-db.server");
      return planlaegLoes({ type: ctx.input.type, bestiltAf: ctx.input.bestiltAf ?? null });
    },
    {
      timeout: 60000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 15000 },
      meta: {
        title: "Se, om der er uløste fund",
        description: `Tæller de fund, hvor virksomheden ikke er fundet sikkert, og de gamle planer, der skal bekræftes.
- Gør intet, når SalesBot er slukket; om natten heller ikke, når 1B er slukket, eller dagen ikke er en arbejdsdag.
- Dubletter af samme hændelse samles uden omkostning.
- Er der noget at slå op, oprettes ét job under samme prisgrænse som nattens søgning.`,
      },
    },
  );
  const jobId = plan.jobId;
  if (jobId) {
    await ctx.step(
      "loes",
      async () => {
        const { koerSalesbotLoes } = await import("@/lib/salesbot/soeg-db.server");
        return koerSalesbotLoes(jobId);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 1 },
        meta: {
          title: "Find virksomheden bag fundene",
          description: `Kobler hvert uløst fund til én virksomhed uden at gætte.
- Sikkert kun, når intet andet CVR-nummer har samme eller næsten samme navn, eller adressen passer; er præcis én mulig virksomhed kunde, vælges kunden.
- Ellers søges virksomhedens egen hjemmeside: højst 1 søgning og 2 sider pr. fund, højst 5 fund pr. nat.
- CVR-nummeret godtages kun, når det står på den hentede side, er gyldigt og findes i CVR med et navn, der passer.
- Lykkes det ikke, prøves igen de næste nætter; efter 3 nætter går fundet til administrator.
- En gammel plan, der nu er tæt på, bekræftes med én søgning. Hvert kald går gennem budgetvagten.`,
          branches: [{ id: "uloeste-fund", description: "Der er uløste fund eller planer, der skal bekræftes" }],
        },
      },
    );
  }
  const aflevering = await ctx.step(
    "aflever",
    async () => {
      const { koerAflevering } = await import("@/lib/salesbot/aflevering.server");
      return koerAflevering({ type: ctx.input.type });
    },
    {
      timeout: 120000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
      meta: {
        title: "Aflever til sælgerne",
        description: `Beslutter, hvad der skal handles på nu: indflytning inden for 9 måneder (indstilling); resten holdes der øje med.
- Er "Aflever direkte til sælgerne" slukket, eller er kørslen startet fra knappen, gemmes kun "Ville have sendt …"; intet oprettes eller sendes.
- Emner og tidligere kunder lægges på distriktets egen liste hos distriktets sælger; reglen om én aktiv liste og pause hos bureauet gælder.
- Nuværende kunder kommer aldrig på en liste: den ansvarlige får en besked og en opfølgning 3 arbejdsdage frem.
- Uden en aktiv sælger venter posten og vises for administrator. Døgnloftet gælder; resten venter til næste nat.
- En dobbelt kørsel giver ingen dubletter. Ingen kunde eller emne bliver kontaktet.`,
      },
    },
  );
  for (const job of aflevering.job) {
    const foerste = await ctx.step(
      `kontakt-${job.id}`,
      async () => {
        const { koerSalesbotJob } = await import("@/lib/salesbot/db.server");
        return koerSalesbotJob(job.id);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
        meta: {
          title: "Find kontaktperson",
          description: "Finder en kontaktperson til det afleverede emne. Findes ingen, bliver emnet alligevel på sælgerens liste. Månedsloft og døgnkvote gælder som altid.",
          group: { id: "emner", label: "Afleverede emner" },
        },
      },
    );
    const naeste = foerste.naesteJobId;
    if (naeste) {
      await ctx.step(
        `oplaeg-${job.id}`,
        async () => {
          const { koerSalesbotJob } = await import("@/lib/salesbot/db.server");
          return koerSalesbotJob(naeste);
        },
        {
          timeout: 600000,
          retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
          meta: {
            title: "Skriv oplæg",
            description: "Skriver et oplæg til emnet, lige efter at kontaktpersonen er fundet. De samme grænser for loft, kvote og slukkede agenter gælder.",
            group: { id: "emner", label: "Afleverede emner" },
            branches: [{ id: "oplaeg-mangler", description: "Emnet mangler et oplæg, og oplægs-agenten er tændt" }],
          },
        },
      );
    }
  }
});
