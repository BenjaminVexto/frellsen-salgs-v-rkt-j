import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hentAlle } from "@/lib/hent-alle";
import { komprimerJson } from "@/lib/komprimer-json";
import type { AftaleRegel } from "@/lib/master-agreement";
import {
  FORLAENGELSE_DAGE,
  bygForlaengelse,
  maaSeMaskine,
  sorterKunder,
  type ForlaengelseValg,
  type RaaMaskine,
} from "@/lib/aftale-forlaengelse";

const STATUS = z.enum(["i_gang", "kontaktet", "afventer_kunde", "fornyet", "tabt"]);

function isoDag(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function vindueSlut(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + FORLAENGELSE_DAGE);
  return isoDag(d);
}

/** Hvem brugeren er, og hvad vedkommende må se. Afgøres altid på serveren. */
async function hentAdgang(userId: string) {
  const [{ data: roller, error: rErr }, { data: afd, error: aErr }] = await Promise.all([
    supabaseAdmin.from("user_roles").select("role").eq("user_id", userId),
    supabaseAdmin.from("user_afdeling_access").select("afdeling_nr").eq("user_id", userId),
  ]);
  if (rErr) throw new Error(rErr.message);
  if (aErr) throw new Error(aErr.message);
  const r = new Set((roller ?? []).map((x) => x.role as string));
  const erAdmin = r.has("admin");
  return {
    erAdmin,
    erTeam: erAdmin || r.has("salgssupport"),
    // Admin har adgang til alle afdelinger (som my_afdelinger i databasen).
    afdelinger: erAdmin ? null : (afd ?? []).map((x) => x.afdeling_nr as number),
  };
}

async function hentRaa(til: string, serienrs: string[] | null): Promise<RaaMaskine[]> {
  // Pagineret: PostgREST giver højst 1.000 rækker pr. kald.
  return hentAlle<RaaMaskine>(
    (fra, tilRaekke) =>
      (supabaseAdmin as any)
        .rpc("forlaengelse_maskiner", { _til: til, _serienrs: serienrs })
        .order("serienr", { ascending: true })
        .range(fra, tilRaekke),
  );
}

/**
 * Forsidens "Aftaler der skal forlænges": aktive maskiner med binding, der er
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
    const [raa, aftaleRes] = await Promise.all([
      hentRaa(vindueSlut(today), null),
      supabaseAdmin
        .from("agreements")
        .select("id, name, kp1_code, kp2_code, valid_to, maskiner_folger_hovedaftale"),
    ]);
    if (aftaleRes.error) throw new Error(aftaleRes.error.message);

    const valg: ForlaengelseValg = {
      today,
      aftaler: (aftaleRes.data ?? []) as AftaleRegel[],
      saelgerId,
      afdelingNr: data.afdelingNr ?? null,
      tilladteAfdelinger: adgang.afdelinger,
    };
    const res = bygForlaengelse(raa, valg);

    // Omsætning seneste 12 hele måneder – samme kilde og periode som kundekortet.
    // En sælger får kun omsætningen fra de afdelinger, sælgeren selv står på.
    const ids = res.kunder.map((k) => k.companyId);
    const oms = new Map<string, number>();
    const CHUNK = 400;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = await hentAlle<{ company_id: string; omsaetning: number | string }>(
        (fra, tilRaekke) =>
          (supabaseAdmin as any)
            .rpc("forlaengelse_omsaetning", {
              _company_ids: ids.slice(i, i + CHUNK),
              _saelger: saelgerId,
            })
            .order("company_id", { ascending: true })
            .range(fra, tilRaekke),
      );
      for (const r of rows) oms.set(r.company_id, Number(r.omsaetning) || 0);
    }
    for (const k of res.kunder) k.omsaetning = oms.get(k.companyId) ?? 0;

    return komprimerJson({ ...res, kunder: sorterKunder(res.kunder), today });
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
    const today = isoDag(new Date());
    const serienrs = Array.from(new Set(data.serienrs));
    const raa = await hentRaa(vindueSlut(today), serienrs);
    const fundne = new Map(raa.map((r) => [r.serienr, r]));

    const adgangsValg = {
      saelgerId: adgang.erTeam ? null : context.userId,
      afdelingNr: null,
      tilladteAfdelinger: adgang.afdelinger,
    };
    for (const s of serienrs) {
      const r = fundne.get(s);
      if (!r || !maaSeMaskine(r, adgangsValg)) {
        throw new Error("Du har ikke adgang til at ændre status på denne maskine.");
      }
    }

    if (data.status == null) {
      const { error } = await supabaseAdmin
        .from("machine_agreement_status")
        .delete()
        .in("serienr", serienrs);
      if (error) throw new Error(error.message);
      return { ok: true, antal: serienrs.length };
    }

    const rows = raa.map((r) => ({
      serienr: r.serienr,
      location_id: r.location_id,
      company_id: r.company_id,
      afdeling_nr: r.afdeling_nr ?? 11,
      status: data.status as string,
      binding_ophor: String(r.binding_ophor).slice(0, 10),
      updated_by: context.userId,
    }));
    const { error } = await supabaseAdmin
      .from("machine_agreement_status")
      .upsert(rows, { onConflict: "serienr" });
    if (error) throw new Error(error.message);
    return { ok: true, antal: rows.length };
  });
