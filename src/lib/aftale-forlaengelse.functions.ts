import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { komprimerJson } from "@/lib/komprimer-json";
import { bygListe, hentAdgang, isoDag, saetStatusPaaMaskiner } from "@/lib/aftale-forlaengelse.server";

const STATUS = z.enum(["i_gang", "kontaktet", "afventer_kunde", "fornyet", "tabt"]);

/**
 * "Aftaler der skal forlænges": aktive maskiner med binding, der er
 * udløbet eller udløber inden for 180 dage, samlet pr. kunde.
 * En sælger ser kun maskiner på egne lokationer; admin/support ser alle.
 * seSomUserId bruges kun, når en admin "ser som" en sælger.
 */
export const getAftalerTilForlaengelse = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z
      .object({
        seSomUserId: z.string().uuid().nullable().optional(),
        afdelingNr: z.number().int().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const adgang = await hentAdgang(context.userId);
    const seSom =
      adgang.erAdmin && data.seSomUserId && data.seSomUserId !== context.userId
        ? data.seSomUserId
        : null;
    const saelgerId = seSom ?? (adgang.erTeam ? null : context.userId);
    const today = isoDag(new Date());
    const res = await bygListe({ today, saelgerId, afdelingNr: data.afdelingNr ?? null, tilladteAfdelinger: adgang.afdelinger });
    return komprimerJson({ ...res, today });
  });

/**
 * Sætter (eller fjerner, når status er null) status på én eller flere maskiner.
 * Statussen gemmes sammen med maskinens bindingsdato, så den kun gælder dette udløb.
 */
export const setForlaengelseStatus = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((input: unknown) =>
    z
      .object({
        serienrs: z.array(z.string().min(1).max(100)).min(1).max(500),
        status: STATUS.nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const adgang = await hentAdgang(context.userId);
    const antal = await saetStatusPaaMaskiner({ userId: context.userId, adgang, serienrs: data.serienrs, status: data.status });
    return { ok: true, antal };
  });
