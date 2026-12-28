import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown, ChevronRight } from "lucide-react";
import { format, parseISO } from "date-fns";
import { da } from "date-fns/locale";
import { hentUgensFemTeam } from "@/lib/ugens-fem.functions";
import { klaretTekst } from "@/lib/ugens-fem";
import { MACHINE_AGREEMENT_STATUS_LABELS } from "@/lib/machine-agreement-status.functions";
import { Kop } from "./kop";

/** Teamoversigt for ugen (admin og support): én linje pr. aktiv sælger. Ingen rangliste. */
export function TeamOversigt({ afdelingNr }: { afdelingNr: number | null }) {
  const hent = useServerFn(hentUgensFemTeam);
  const q = useQuery({ queryKey: ["ugens-fem-team", afdelingNr], queryFn: () => hent({ data: { afdelingNr } }) });
  const [aaben, setAaben] = useState<string | null>(null);

  return (
    <section className="rounded-2xl bg-card p-4 sm:p-6" aria-labelledby="team-uge-titel" data-testid="ugens-fem-team">
      <h2 id="team-uge-titel" className="font-display text-xl sm:text-2xl font-bold text-foreground">
        Ugens fem i teamet
      </h2>
      <p className="mb-3 text-sm text-muted-foreground">Sælgerne står i alfabetisk rækkefølge. Klik på en sælger for at se ugens kunder.</p>
      {q.isLoading ? (
        <div className="space-y-2">
          <div className="h-11 rounded bg-muted/60 animate-pulse" />
          <div className="h-11 rounded bg-muted/60 animate-pulse" />
        </div>
      ) : q.isError || !q.data ? (
        <p className="text-sm text-destructive" role="alert">Teamoversigten kunne ikke hentes.</p>
      ) : q.data.saelgere.length === 0 ? (
        <p className="text-sm text-muted-foreground">Der er ingen aktive sælgere i den valgte afdeling.</p>
      ) : (
        <ul>
          {q.data.saelgere.map((s) => {
            const erAaben = aaben === s.id;
            return (
              <li key={s.id} className="border-b border-border last:border-0">
                <button
                  type="button"
                  aria-expanded={erAaben}
                  onClick={() => setAaben(erAaben ? null : s.id)}
                  className="grid w-full grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-accent/40 -mx-2 px-2 rounded-md"
                >
                  {erAaben ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                  <span className="min-w-0 truncate text-sm font-medium text-foreground">{s.navn}</span>
                  <span className="col-start-2 sm:col-start-auto flex items-center gap-0.5" aria-hidden="true">
                    {Array.from({ length: 5 }, (_, i) => (
                      <Kop key={i} fyldt={s.kopper[i] === true} className={`h-6 w-7 ${i < s.kopper.length ? "" : "opacity-25"}`} />
                    ))}
                  </span>
                  <span className="col-start-2 sm:col-start-auto text-xs text-muted-foreground tabular-nums sm:text-right sm:min-w-[190px]">
                    {s.klaretIUge} klaret i denne uge · {s.aabne} {s.aabne === 1 ? "åben" : "åbne"}
                  </span>
                </button>
                {erAaben && (
                  <div className="pb-3 pl-7">
                    {s.kunder.length === 0 ? (
                      <p className="text-sm text-muted-foreground">Sælgeren har ikke fået valgt kunder i denne uge endnu.</p>
                    ) : (
                      <ul className="space-y-2">
                        {s.kunder.map((k) => (
                          <li key={k.id} className="text-sm">
                            <Link to="/virksomheder/$id" params={{ id: k.companyId }} className="font-medium text-foreground hover:underline">{k.navn}</Link>
                            {k.by ? <span className="text-muted-foreground"> · {k.by}</span> : null}
                            <span className="text-muted-foreground">
                              {" "}· {klaretTekst(k.klaret)}
                              {k.resultat ? ` · ${MACHINE_AGREEMENT_STATUS_LABELS[k.resultat as keyof typeof MACHINE_AGREEMENT_STATUS_LABELS] ?? k.resultat}` : ""}
                              {k.opfoelgning ? ` · opfølgning ${format(parseISO(k.opfoelgning), "d. MMM", { locale: da })}` : ""}
                            </span>
                            {k.note && <p className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground">{k.note}</p>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
