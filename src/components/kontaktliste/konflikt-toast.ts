import { toast } from "sonner";
import { konfliktTekst, resultatTekst, tilfoejTilListe, type TilfoejResultat } from "@/lib/liste-konflikter";

type Raekke = { contact_list_id: string; company_id: string };

/**
 * Viser kort, hvad der blev tilføjet og sprunget over. Er nogle sprunget over, fordi de er i dialog
 * på en ringeliste, kan admin vælge "Overtag alligevel".
 */
export function meldListeResultat<T extends Raekke>(
  sb: any,
  listId: string,
  res: Pick<TilfoejResultat<T>, "tilfoejet" | "laaAllerede" | "paaPause" | "sprunget" | "overtagbare">,
  opts: { erAdmin?: boolean; listeNavn?: string; onDone?: () => void; action?: { label: string; onClick: () => void } } = {},
) {
  const hoved = resultatTekst(res) + (opts.listeNavn ? ` – "${opts.listeNavn}"` : "");
  toast.success(hoved, { duration: 10000, ...(opts.action ? { action: opts.action } : {}) });
  meldKonflikter(sb, listId, res, opts);
}

/** Kun advarslen om det, der blev sprunget over (med "Overtag alligevel" for admin). */
export function meldKonflikter<T extends Raekke>(
  sb: any,
  listId: string,
  res: Pick<TilfoejResultat<T>, "sprunget" | "overtagbare">,
  opts: { erAdmin?: boolean; onDone?: () => void } = {},
) {
  if (!res.sprunget.length) return;
  const kanOvertage = !!opts.erAdmin && res.overtagbare.length > 0;
  toast.warning(konfliktTekst(res.sprunget), {
    duration: 20000,
    ...(kanOvertage
      ? {
          action: {
            label: "Overtag alligevel",
            onClick: () => {
              void (async () => {
                try {
                  const r = await tilfoejTilListe(sb, listId, res.overtagbare, { overtagDialog: true });
                  if (r.tilfoejet) toast.success(`${r.tilfoejet} overtaget fra ringelisten`);
                  if (r.sprunget.length) toast.warning(konfliktTekst(r.sprunget), { duration: 15000 });
                  opts.onDone?.();
                } catch (e: any) {
                  toast.error("Kunne ikke overtage: " + (e?.message ?? e));
                }
              })();
            },
          },
        }
      : {}),
  });
}
