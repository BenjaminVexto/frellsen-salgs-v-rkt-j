import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { hentAlle } from "@/lib/hent-alle";
import { hentRingelisteMap } from "@/lib/ringeliste-maerke";
import { pakUdSoegegrundlag, pakUdUdstyr, type Soegegrundlag, type SoegegrundlagSvar, type UdstyrUdtraek } from "./soegegrundlag";
import type { AssignmentRow, Seller } from "./types";

/**
 * Hentning af kundesøgningens data. Alt ligger kun i hukommelsen (TanStack Query), aldrig i localStorage eller
 * IndexedDB, og ryddes ved log ud, brugerskift og "se som" (rydKundedata).
 */

/** Hvem data er hentet for: den indloggede bruger og den, der evt. "ses som". */
export type KundedataEjer = { userId: string | null; seSom: string | null };

const ROD = "kundesoegning";
const ejerNoegle = (e: KundedataEjer) => `${e.userId ?? ""}|${e.seSom ?? ""}`;

export const soegegrundlagKey = (e: KundedataEjer, afdeling: number | null, ids: string[] | null) =>
  [ROD, ejerNoegle(e), "grundlag", afdeling, ids] as const;

/**
 * Hele søgegrundlaget i ét kald. Listen holdes i hukommelsen, mens CRM'et er åbent, og tjekkes stille, hver gang
 * den åbnes efter et par minutter: er intet ændret, svarer databasen kun med fingeraftrykket, og de hentede data genbruges uændret.
 */
export function soegegrundlagQuery(qc: QueryClient, e: KundedataEjer, afdeling: number | null, ids: string[] | null) {
  const queryKey = soegegrundlagKey(e, afdeling, ids);
  return {
    queryKey,
    // Et udvalg (fx en ny import eller en kontaktliste under opbygning) er kort levende; hele basen beholdes.
    gcTime: ids ? 5 * 60 * 1000 : Infinity,
    // Ældre end to minutter: tjekkes stille, næste gang listen åbnes eller fanen får fokus. Egne ændringer opfrisker straks.
    staleTime: 2 * 60 * 1000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<Soegegrundlag> => {
      const hent = async (kendt: string | null) => {
        const { data, error } = await (supabase as any).rpc("virksomhed_soegegrundlag", { _afdeling: afdeling, _ids: ids, _kendt: kendt });
        if (error) throw error;
        return data as SoegegrundlagSvar;
      };
      const forrige = qc.getQueryData<Soegegrundlag>(queryKey);
      let svar = await hent(forrige?.version ?? null);
      if (svar.u) {
        // Uændret: samme objekt tilbage, så søgeindekset ikke bygges om.
        const stadig = qc.getQueryData<Soegegrundlag>(queryKey);
        if (stadig && stadig.version === svar.v) return stadig;
        svar = await hent(null);
      }
      if (!svar.g) throw new Error("Søgegrundlaget kunne ikke hentes");
      const ud = pakUdSoegegrundlag(svar.v, svar.g);
      // Et udvalg vises alfabetisk, som hidtil.
      if (ids) ud.rows.sort((x, y) => String(x.name ?? "").localeCompare(String(y.name ?? ""), "da"));
      return ud;
    },
  };
}

/** Maskinoversigt pr. virksomhed. Hentes først, når et maskinfilter bruges. */
export const udstyrQuery = (e: KundedataEjer) => ({
  queryKey: [ROD, ejerNoegle(e), "udstyr"] as const,
  staleTime: 5 * 60 * 1000,
  queryFn: async () => {
    const { data, error } = await (supabase as any).rpc("virksomhed_udstyr_oversigt");
    if (error) throw error;
    return pakUdUdstyr((data ?? []) as UdstyrUdtraek);
  },
});

/** Tildelinger på kontaktlister (kun admin/salgssupport bruger dem, til filtret "Tildeling"). */
export const tildelingerQuery = (e: KundedataEjer) => ({
  queryKey: [ROD, ejerNoegle(e), "tildelinger"] as const,
  staleTime: 60 * 1000,
  queryFn: () =>
    hentAlle<AssignmentRow>((f, t) => supabase.from("contact_list_assignments").select("company_id, assigned_to").order("id").range(f, t) as any).catch(
      () => [] as AssignmentRow[],
    ),
});

/** Ringeliste-mærkater pr. virksomhed. */
export const ringelisteQuery = (e: KundedataEjer) => ({
  queryKey: [ROD, ejerNoegle(e), "ringeliste"] as const,
  staleTime: 60 * 1000,
  queryFn: () => hentRingelisteMap(supabase),
});

export const saelgereQuery = {
  queryKey: ["aktive-saelgere"] as const,
  staleTime: 5 * 60 * 1000,
  queryFn: async () => {
    const { data } = await (supabase as any).rpc("aktive_saelgere");
    return (data ?? []) as Seller[];
  },
};

/** Henter søgegrundlaget igen i baggrunden, fx efter at en virksomhed er oprettet eller ændret. */
export const opfriskSoegegrundlag = (qc: QueryClient) => qc.invalidateQueries({ queryKey: [ROD] });

/** Fjerner kundedata, der er hentet for en anden bruger eller en anden "se som" end den aktuelle. */
export function rydKundedata(qc: QueryClient, behold?: KundedataEjer) {
  const b = behold ? ejerNoegle(behold) : null;
  qc.removeQueries({ predicate: (q) => q.queryKey[0] === ROD && q.queryKey[1] !== b });
}
