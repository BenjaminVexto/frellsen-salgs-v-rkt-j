import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format, parseISO } from "date-fns";
import { da } from "date-fns/locale";
import { toast } from "sonner";
import { Loader2, UserSearch } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { getDirektoerOverblik, startDirektoerJob } from "@/lib/cvr-direktoer.functions";
import { fremdrift, type DirektoerOverblik } from "@/lib/cvr-direktoer-koe";

const STATUS: Record<string, string> = { koerer: "kører", faerdig: "færdig", fejl: "fejlet", annulleret: "annulleret" };

/**
 * Admin > Import: "Kontaktperson fra CVR". Siden viser kun status og kan starte et job; selve hentningen køres af
 * serveren i baggrunden, også når siden er lukket.
 */
export function CvrDirektoerAfsnit() {
  const hent = useServerFn(getDirektoerOverblik);
  const start = useServerFn(startDirektoerJob);
  const qc = useQueryClient();
  const [starter, setStarter] = useState(false);
  const q = useQuery({
    queryKey: ["cvr-direktoer-overblik"],
    queryFn: () => hent() as Promise<DirektoerOverblik>,
    // Der spørges kun løbende, mens noget kører.
    refetchInterval: (query) => (query.state.data?.koerer ? 15_000 : false),
  });
  const o = q.data;
  const f = o ? fremdrift(o) : null;

  const hentIgen = async () => {
    setStarter(true);
    try {
      const r = await start({ data: { alle_cvr_emner: true, beskrivelse: "Alle CVR-emner" } });
      toast.success(`Henter kontaktperson for ${r.total.toLocaleString("da-DK")} CVR-emner i baggrunden`);
      await qc.invalidateQueries({ queryKey: ["cvr-direktoer-overblik"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke starte");
    } finally {
      setStarter(false);
    }
  };

  return (
    <section aria-labelledby="cvr-direktoer" data-testid="cvr-direktoer-afsnit">
      <h2 id="cvr-direktoer" className="text-sm font-medium mb-3">Kontaktperson fra CVR</h2>
      <Card className="p-4 space-y-3 text-sm">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] sm:flex sm:items-center gap-3">
          <div className="flex items-start gap-2 min-w-0 sm:flex-1">
            <UserSearch className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              {q.isLoading ? (
                <span className="text-muted-foreground">Henter …</span>
              ) : q.error || !o ? (
                <span className="text-destructive">Kunne ikke hente status.</span>
              ) : (
                <>
                  <div>
                    <span className="font-medium tabular-nums">{o.med_direktoer.toLocaleString("da-DK")}</span> af{" "}
                    <span className="tabular-nums">{o.emner.toLocaleString("da-DK")}</span> CVR-emner har en direktør som kontaktperson.
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {o.seneste
                      ? `Seneste kørsel: ${format(parseISO(o.seneste.opdateret_at), "d. MMM yyyy 'kl.' HH.mm", { locale: da })} · ${o.seneste.beskrivelse ?? "CVR-import"} · ${STATUS[o.seneste.status] ?? o.seneste.status}`
                      : "Ingen kørsler endnu."}
                    {!o.server && " Baggrundskørslen starter, når CRM'et er udgivet."}
                  </div>
                </>
              )}
            </div>
          </div>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => void hentIgen()} disabled={starter || !o || !!o.koerer}>
            {starter && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            Hent igen for alle CVR-emner
          </Button>
        </div>
        {o && f && (
          <div className="flex items-center gap-3 text-xs" data-testid="cvr-direktoer-fremdrift">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            <Progress value={f.pct} className="h-1.5 flex-1 max-w-sm" />
            <span className="tabular-nums text-muted-foreground">{f.tekst}</span>
          </div>
        )}
        {o?.fejlede.map((j) => (
          <p key={j.id} className="text-xs text-destructive break-words">
            {j.beskrivelse ?? "CVR-import"} stoppede ved {j.naeste.toLocaleString("da-DK")} af {j.total.toLocaleString("da-DK")}: {j.fejl ?? "ukendt fejl"}
          </p>
        ))}
      </Card>
    </section>
  );
}
