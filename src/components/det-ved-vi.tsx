import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { tidspunktTekst } from "@/lib/salesbot/signaler";

/**
 * "Det ved vi" på kunde- og emnekortet: de bekræftede oplysninger om virksomhedens flytning, byggeri og lignende, nyeste
 * først – også dem, der ligger langt ude i fremtiden. For alle interne brugere, aldrig bureauet. Feltet vises ikke,
 * når det er tomt. Kun visning: hvad der er bekræftet, afgøres i databasen (det_ved_vi).
 */

type Fund = { id: string; dato: string | null; tekst: string; haendelse_dato: string | null; periode: string | null; kilde_url: string | null };
const dag = (v: string) => new Date(`${v}T00:00:00`).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });

export function DetVedVi({ companyId }: { companyId: string }) {
  const auth = useAuth();
  const intern = !auth.loading && !!auth.role && auth.role !== "telemarketing";
  const q = useQuery({
    queryKey: ["det-ved-vi", companyId], enabled: intern, staleTime: 5 * 60_000, retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("det_ved_vi", { _company: companyId });
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as unknown as Fund[];
    },
  });
  const fund = q.data ?? [];
  if (!fund.length) return null;
  return (
    <section aria-labelledby="det-ved-vi-titel" className="rounded-lg border bg-card p-4">
      <h2 id="det-ved-vi-titel" className="text-sm font-semibold">Det ved vi</h2>
      <ul className="mt-2 divide-y text-sm">
        {fund.map((f) => {
          const forventet = tidspunktTekst({ haendelse_dato: f.haendelse_dato, data: { periode: f.periode }, tekst: f.tekst });
          const kilde = f.kilde_url && /^https?:\/\//i.test(f.kilde_url) ? f.kilde_url : null;
          return (
            <li key={f.id} className="py-2">
              <p className="break-words">{f.tekst.replace(/[.\s]+$/, "")}.</p>
              <p className="mt-0.5 break-words text-muted-foreground">
                {[f.dato ? dag(f.dato) : null, forventet ? `Forventet: ${forventet}` : "Tidspunkt ukendt"].filter(Boolean).join(" · ")}
                {kilde && <> · <a href={kilde} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">Kilde</a></>}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
