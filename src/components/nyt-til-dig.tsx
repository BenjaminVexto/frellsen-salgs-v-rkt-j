import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * "Nyt til dig" øverst på forsiden: brugerens egne nye opgaver og beskeder om kunder og emner, der flytter eller bygger.
 * Vises kun, når der er noget. Opgaver bliver stående, til de er behandlet; rene beskeder forsvinder ved "Set".
 * Under "Se som" kan intet markeres. Kun visning – hvad der står her, afgøres i databasen (nyt_til_dig).
 */

type Post = {
  id: string; slags: "opgave" | "besked"; emne: boolean; navn: string; tekst: string | null; note: string | null; tidspunkt: string | null;
  company_id: string | null; liste_id: string | null; set: boolean; at: string;
};
const VIS = 5;

export function NytTilDig({ seSomUserId, kanAendre }: { seSomUserId: string | null; kanAendre: boolean }) {
  const qc = useQueryClient();
  const noegle = ["nyt-til-dig", seSomUserId] as const;
  const q = useQuery({
    queryKey: noegle, staleTime: 60_000, retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("nyt_til_dig", seSomUserId ? { _bruger: seSomUserId } : {});
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as unknown as Post[];
    },
  });
  const set = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("nyt_til_dig_set", { _id: id });
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: noegle }),
  });
  const [alle, setAlle] = useState(false);
  const poster = q.data ?? [];
  if (!poster.length) return null;
  const viste = alle ? poster : poster.slice(0, VIS);

  return (
    <section aria-labelledby="nyt-til-dig-titel" className="mb-8 max-w-4xl border-y border-border py-5">
      <h2 id="nyt-til-dig-titel" className="font-display text-lg font-bold text-foreground">Nyt til dig</h2>
      <ul className="mt-2 divide-y divide-border">
        {viste.map((p) => (
          <li key={p.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2.5 text-sm">
            <p className="min-w-0 break-words text-foreground">
              {p.emne && p.liste_id ? (
                <Link to="/kontaktlister/$id" params={{ id: p.liste_id }} className="font-semibold text-primary underline underline-offset-4">{p.navn}</Link>
              ) : p.company_id ? (
                <Link to="/virksomheder/$id" params={{ id: p.company_id }} className="font-semibold text-primary underline underline-offset-4">{p.navn}</Link>
              ) : (
                <span className="font-semibold">{p.navn}</span>
              )}
              {p.tekst ? <> · {p.tekst.replace(/[.\s]+$/, "")}</> : null}
              {p.tidspunkt && !(p.tekst ?? "").toLowerCase().includes(p.tidspunkt.toLowerCase()) ? <> · {p.tidspunkt}</> : null}
              {p.note ? <span className="text-muted-foreground"> · {p.note}</span> : null}
              {p.emne && p.company_id && p.liste_id ? (
                <> · <Link to="/virksomheder/$id" params={{ id: p.company_id }} className="text-primary underline underline-offset-4">Åbn emnet</Link></>
              ) : null}
            </p>
            {p.set ? (
              <span className="py-1 text-muted-foreground">Set</span>
            ) : (
              <button
                type="button" disabled={!kanAendre || set.isPending} onClick={() => set.mutate(p.id)} aria-label={`Markér ${p.navn} som set`}
                className="min-h-11 rounded-sm px-2 font-medium text-primary underline underline-offset-4 disabled:text-muted-foreground disabled:no-underline md:min-h-0 md:py-1"
              >
                Set
              </button>
            )}
          </li>
        ))}
      </ul>
      {poster.length > VIS && (
        <button type="button" onClick={() => setAlle((v) => !v)} aria-expanded={alle} className="mt-2 min-h-11 text-sm font-medium text-primary underline underline-offset-4 md:min-h-0">
          {alle ? "Vis færre" : `Vis alle ${poster.length}`}
        </button>
      )}
      {set.isError && <p role="alert" className="mt-2 text-sm text-destructive">Det kunne ikke gemmes. Prøv igen.</p>}
    </section>
  );
}
