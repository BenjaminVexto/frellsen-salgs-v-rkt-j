import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { z } from "zod";

/**
 * Tynd udløser for den daglige kørsel af Oplagte emner. Al logik ligger i src/lib/salesbot (signaler.ts, arbejdsdage.ts)
 * og i databasen. Ingen modelkald, ingen websøgning, og ingen bliver kontaktet.
 */
export const oplagteEmner = createWorkflow({
  id: "oplagte-emner",
  version: "v1",
  description: "Finder hver morgen nye grunde til at ringe i CVR-data og følger op på godkendte emner, der ikke er kontaktet.",
  input: z.object({}),
}).handler(async (ctx) => {
  await ctx.step(
    "cvr-signaler",
    async () => {
      const { hentDagensCvrSignaler } = await import("@/lib/salesbot/oplagte.server");
      return hentDagensCvrSignaler();
    },
    {
      timeout: 120000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 60000 },
      meta: {
        title: "Find signaler i CVR-data",
        description: `Gemmer nye signaler for adresser, der er flyttet eller åbnet inden for 2 måneder eller er vokset med mindst 30 % og 10 ansatte på et år.
- Gør intet, når SalesBots hovedafbryder er slukket.
- Samme signal gemmes aldrig to gange.
- Kalder ingen AI. Intet lægges på en liste, før en administrator godkender.`,
      },
    },
  );
  await ctx.step(
    "frister",
    async () => {
      const { koerDagensFrister } = await import("@/lib/salesbot/oplagte.server");
      return koerDagensFrister();
    },
    {
      timeout: 120000,
      retry: { maxAttempts: 2, backoff: "fixed", baseMs: 60000 },
      meta: {
        title: "Følg op på godkendte emner",
        description: `Tæller danske arbejdsdage siden godkendelsen for emner, sælgeren ikke har kontaktet.
- 5 arbejdsdage: administratorerne får én samlet besked.
- 10 arbejdsdage: emner fra en ringeliste går tilbage dertil; de øvrige markeres som overskredet.
- Gælder kun emner godkendt på siden Oplagte emner.`,
      },
    },
  );
});
