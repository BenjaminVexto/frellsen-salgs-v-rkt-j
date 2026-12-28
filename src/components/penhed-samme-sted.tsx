import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { ansatteTekst } from "@/lib/penhed-sted";

export type StedLinje = {
  p_number: string;
  address: string | null;
  zip: string | null;
  city: string | null;
  ansatte: number | null;
  ansatte_interval: string | null;
  location_id: string | null;
  sted_adresse?: string | null;
};

/** Fortryder den automatiske sammenlægning; P-enheden samles derefter aldrig igen i afdelingen. */
export async function ikkeSammeSted(p_nummer: string, location_id: string) {
  const { error } = await (supabase as any).rpc("penhed_ikke_samme_sted", { _p_nummer: p_nummer, _location_id: location_id });
  if (error) throw new Error(error.message);
}

/** P-enheder, der regnes som samme afdeling, med P-nummer og "Ikke samme sted". */
export function StedListe({ rows, onChanged, visSted = false }: { rows: StedLinje[]; onChanged: () => void; visSted?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!rows.length) return null;
  return (
    <div className="text-xs">
      <div className="text-muted-foreground">Regnes som samme afdeling (samme CVR og vej):</div>
      <ul className="mt-0.5 space-y-0.5">
        {rows.map((p) => (
          <li key={p.p_number} className="flex flex-wrap items-center gap-x-1.5 max-md:[&_button]:min-h-11">
            <span className="text-foreground">{p.address ?? "Ukendt adresse"}</span>
            <span className="text-muted-foreground">
              · P-nr. {p.p_number} · {ansatteTekst(p.ansatte, p.ansatte_interval)}
              {visSted && p.sted_adresse ? ` · hører til ${p.sted_adresse}` : ""}
            </span>
            {busy === p.p_number ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              p.location_id && (
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground hover:underline"
                  onClick={async () => {
                    setBusy(p.p_number);
                    try {
                      await ikkeSammeSted(p.p_number, p.location_id!);
                      toast.success("P-enheden regnes ikke længere som samme sted");
                      onChanged();
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme");
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  Ikke samme sted
                </button>
              )
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
