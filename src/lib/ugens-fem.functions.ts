import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { hentAdgang } from "@/lib/aftale-forlaengelse.server";
import { ugensFemBooket, ugensFemFor, ugensFemFortryd, ugensFemTalt, ugensFemTeam } from "@/lib/ugens-fem.server";

/** "Ugens fem" – serverfunktioner. Adgang og "Se som" afgøres altid her, aldrig i browseren. */

/**
 * Sælgerens kopper. Under "Se som" (kun admin) vises alt, men intet oprettes eller gemmes.
 * Admin og support uden "Se som" har ingen egne kopper og får null.
 */
export const hentUgensFem = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ seSomUserId: z.string().uuid().nullable().optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const adgang = await hentAdgang(context.userId);
    const seSom = adgang.erAdmin && data.seSomUserId && data.seSomUserId !== context.userId ? data.seSomUserId : null;
    if (seSom) return ugensFemFor(seSom, { gem: false });
    if (data.seSomUserId && data.seSomUserId !== context.userId) throw new Error("Ingen adgang");
    if (adgang.erTeam) return null;
    return ugensFemFor(context.userId, { gem: true });
  });

async function kunSaelger(userId: string) {
  const adgang = await hentAdgang(userId);
  if (adgang.erTeam) throw new Error("Kun sælgeren selv kan ændre Ugens fem.");
}

export const ugensFemNyRunde = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    await kunSaelger(context.userId);
    return ugensFemFor(context.userId, { gem: true, nyRunde: true });
  });

export const ugensFemTaltMed = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        rowId: z.string().uuid(),
        note: z.string().trim().min(1, "Skriv en note").max(4000),
        resultat: z.enum(["kontaktet", "afventer_kunde", "fornyet", "tabt"]),
        afdelingNr: z.number().int().nullable().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    await kunSaelger(context.userId);
    await ugensFemTalt({ userId: context.userId, brugerDb: context.supabase, rowId: data.rowId, note: data.note, resultat: data.resultat, afdelingNr: data.afdelingNr ?? null });
    return ugensFemFor(context.userId, { gem: true });
  });

export const ugensFemBookOpfoelgning = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ rowId: z.string().uuid(), activityId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await kunSaelger(context.userId);
    await ugensFemBooket({ userId: context.userId, rowId: data.rowId, activityId: data.activityId });
    return ugensFemFor(context.userId, { gem: true });
  });

export const ugensFemFortrydKlaret = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ rowId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await kunSaelger(context.userId);
    await ugensFemFortryd({ userId: context.userId, rowId: data.rowId });
    return ugensFemFor(context.userId, { gem: true });
  });

/** Teamoversigt for ugen: kun admin og salgssupport. */
export const hentUgensFemTeam = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ afdelingNr: z.number().int().nullable().optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const adgang = await hentAdgang(context.userId);
    if (!adgang.erTeam) throw new Error("Ingen adgang");
    return ugensFemTeam({ afdelingNr: data.afdelingNr ?? null, tilladteAfdelinger: adgang.afdelinger });
  });
