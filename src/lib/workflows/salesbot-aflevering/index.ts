import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";
import { salesbotAfleveringV1 } from "./v1";

/**
 * Tynd udløser for det, SalesBot selv gør efter nattens søgning: kontrollerer nye fund mod kilden, finder virksomheden
 * bag uløste fund, samler dubletter og afleverer det, der skal handles på. Al logik ligger i src/lib/salesbot (loes.server.ts, aflevering.ts) og i
 * databasen (salesbot_aflever). SalesBot kontakter aldrig en kunde eller et emne.
 */
export const salesbotAflevering = createWorkflow({
  id: "salesbot-aflevering",
  version: "v2",
  description: "Kontrollerer nattens fund mod kilden, finder virksomheden bag dem og afleverer til sælger eller KAM, når kontakten er tændt.",
  input: z.object({ type: z.enum(["nat", "manuel"]), bestiltAf: z.string().optional() }),
}).previousVersions([salesbotAfleveringV1]).handler(async (ctx) => {
  const kontrol = await ctx.step(
    "planlaeg-kontrol",
    async () => {
      const { planlaegKontrol } = await import("@/lib/salesbot/soeg-db.server");
      return planlaegKontrol({ type: ctx.input.type, bestiltAf: ctx.input.bestiltAf ?? null });
    },
    {
      timeout: 60000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 15000 },
      meta: {
        title: "Se, om der er nye fund at kontrollere",
        description: `Tæller de nye fund, som kontrollanten ikke har set endnu.
- Gør intet, når SalesBot er slukket; om natten heller ikke, når 1C er slukket, eller dagen ikke er en arbejdsdag.
- Dubletter af samme hændelse samles først, så de ikke kontrolleres to gange.
- Højst 12 fund pr. nat, de mest lovende først; resten tages næste nat.`,
      },
    },
  );
  const kontrolJob = kontrol.jobId;
  if (kontrolJob) {
    await ctx.step(
      "kontrol",
      async () => {
        const { koerSalesbotKontrol } = await import("@/lib/salesbot/soeg-db.server");
        return koerSalesbotKontrol(kontrolJob);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 1 },
        meta: {
          title: "Kontrollér nye fund mod kilden",
          description: `Holder hvert nyt fund op mod kildens egen tekst, også fund om kunder og uløste fund.
- Serveren henter siden; kun når det ikke lykkes, må modellen hente netop den adresse. Højst 1 søgning pr. fund.
- Svaret er navn, hvad der sker, fra og til, medarbejdere, tidspunkt, artiklens dato og om det er sket.
- Koden oversætter tidspunktet, også årstider og højtider; byggestart er ikke indflytning.
- Er det allerede sket, frafalder fundet. Styrke, CVR-nummer og kundekobling beregnes kun i koden.
- Kontrollen tæller med i nattens prisgrænse på 0,60 USD. Et fund uden kontrol afleveres aldrig.`,
          branches: [{ id: "nye-fund", description: "Der er nye fund, som ikke er kontrolleret" }],
        },
      },
    );
  }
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
- Et afkortet navn kobles kun på navnestammen, når kontrollanten har bekræftet det fulde navn.
- Lykkes det ikke, prøves igen de næste nætter; efter 3 nætter lægges fundet til side med en kort årsag.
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
- Er "Aflever direkte til sælgerne" slukket, eller er kørslen startet fra knappen, gemmes kun "Ville være sendt til …"; intet oprettes eller sendes.
- Nye emner lægges på listen hos sælgeren i det distrikt, virksomheden flytter til; reklamebeskyttede får teksten om at bruge netværket.
- Kunder kommer aldrig på en liste: KAM, ellers kontoens sælger, får opgaven med opfølgning 3 arbejdsdage frem.
- Har KAM opgaven, får sælgeren i distriktet, hvor det sker, en besked uden opgave. Samme person får kun opgaven.
- Uden en aktiv modtager lægges posten til side og prøves igen hver nat. Døgnloftet gælder; resten venter til næste nat.
- En dobbelt kørsel giver ingen dubletter. Ingen kunde eller emne bliver kontaktet.`,
      },
    },
  );
  for (const job of aflevering.job) {
    await ctx.step(
      `emne-${job.id}`,
      async () => {
        const { koerAfleveretEmne } = await import("@/lib/salesbot/aflevering.server");
        return koerAfleveretEmne(job.id);
      },
      {
        timeout: 600000,
        retry: { maxAttempts: 2, backoff: "fixed", baseMs: 30000 },
        meta: {
          title: "Find kontaktperson og skriv oplæg",
          description: `Finder en kontaktperson til det afleverede emne og skriver derefter et oplæg.
- Findes ingen kontaktperson, bliver emnet alligevel på sælgerens liste.
- Oplægget skrives kun, når emnet mangler et, og oplægs-agenten er tændt.
- Månedsloft, døgnkvote og slukkede agenter gælder som altid. Ingen bliver kontaktet.`,
          group: { id: "emner", label: "Afleverede emner" },
        },
      },
    );
  }
});
