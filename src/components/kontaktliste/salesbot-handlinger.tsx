import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { bestilSalesbot } from "@/lib/salesbot.functions";
import { JOB_STATUS_TEKST, type JobStatus } from "@/lib/salesbot/typer";

export type SalesbotStatus = {
  aktiv: boolean;
  stop_aarsag: string | null;
  agent2: boolean;
  agent3: boolean;
  job: { assignment_id: string; agent_kode: string; status: string; fejltekst: string | null }[];
};

/** Diskret status pr. emne: kun I kø, Arbejder og Fejl/Stoppet vises. */
export function SalesbotRaekkeStatus({ status, assignmentId }: { status: SalesbotStatus | undefined; assignmentId: string }) {
  const mine = (status?.job ?? []).filter((j) => j.assignment_id === assignmentId && j.status !== "faerdig");
  if (!mine.length) return null;
  return (
    <div className="mt-0.5 space-y-0.5 text-xs font-normal text-muted-foreground">
      {mine.map((j) => (
        <div key={j.agent_kode} title={j.fejltekst ?? undefined} className="truncate">
          SalesBot · {j.agent_kode === "2" ? "kontaktperson" : "oplæg"}: {JOB_STATUS_TEKST[j.status as JobStatus] ?? j.status}
          {j.fejltekst && (j.status === "fejl" || j.status === "stoppet") ? ` – ${j.fejltekst}` : ""}
        </div>
      ))}
    </div>
  );
}

/** Knapperne "Find kontaktperson" og "Lav oplæg" for de afkrydsede emner på en egen liste. Kun admin. */
export function SalesbotHandlinger({
  status,
  valgte,
  onBestilt,
}: {
  status: SalesbotStatus | undefined;
  valgte: { id: string; harOplaeg: boolean }[];
  onBestilt: () => void;
}) {
  const bestil = useServerFn(bestilSalesbot);
  const [dialog, setDialog] = useState<"2" | "3" | null>(null);
  const [nyt, setNyt] = useState(false);
  const [proeve, setProeve] = useState(false);
  const [arbejder, setArbejder] = useState(false);

  const slukket = !status?.aktiv;
  const forklaring = !status
    ? "Henter SalesBots status …"
    : slukket
      ? `${status.stop_aarsag ?? "SalesBot er slukket"}. Tændes under Admin → SalesBot.`
      : null;
  const medOplaeg = valgte.filter((v) => v.harOplaeg).length;
  const tilOplaeg = nyt ? valgte : valgte.filter((v) => !v.harOplaeg);
  const antal = dialog === "3" ? tilOplaeg.length : valgte.length;

  const koer = async () => {
    if (!dialog) return;
    setArbejder(true);
    try {
      const ids = (dialog === "3" ? tilOplaeg : valgte).map((v) => v.id);
      // Serveren starter jobbene inden for 20 sekunder; denne frist sikrer, at dialogen aldrig hænger på "Bestiller …".
      let ur: ReturnType<typeof setTimeout> | undefined;
      const frist = new Promise<never>((_, afvis) => { ur = setTimeout(() => afvis(new Error("Bestillingen tog for lang tid. Se status på listen, og prøv igen.")), 30_000); });
      const r = await Promise.race([
        bestil({ data: { agent: dialog, assignment_ids: ids, ...(dialog === "3" ? { nyt_oplaeg: nyt } : proeve ? { proeve: true } : {}) } }),
        frist,
      ]).finally(() => clearTimeout(ur));
      const dele = [`${r.bestilt} sat i kø${dialog === "2" && proeve ? " som prøve" : ""}`];
      if (r.sprunget_over) dele.push(`${r.sprunget_over} sprunget over (allerede i kø eller har oplæg)`);
      if (r.startfejl) dele.push(`${r.startfejl} kunne ikke startes${r.fejl ? `: ${r.fejl}` : ""}`);
      (r.startfejl ? toast.error : toast.success)(dele.join(" · "));
      setDialog(null);
      setNyt(false);
      setProeve(false);
      onBestilt();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Bestillingen fejlede");
      onBestilt();
    } finally {
      setArbejder(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">{valgte.length} valgt</span>
      <Button
        size="sm"
        variant="outline"
        disabled={slukket || !status?.agent2 || valgte.length === 0}
        title={forklaring ?? (!status?.agent2 ? "Agenten, der finder kontaktpersoner, er slukket" : valgte.length === 0 ? "Sæt kryds ved de emner, det gælder" : undefined)}
        onClick={() => { setProeve(false); setDialog("2"); }}
      >
        Find kontaktperson{valgte.length ? ` (${valgte.length})` : ""}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={slukket || !status?.agent3 || valgte.length === 0}
        title={forklaring ?? (!status?.agent3 ? "Agenten, der skriver oplæg, er slukket" : valgte.length === 0 ? "Sæt kryds ved de emner, det gælder" : undefined)}
        onClick={() => { setNyt(false); setDialog("3"); }}
      >
        Lav oplæg{valgte.length ? ` (${valgte.length})` : ""}
      </Button>
      {forklaring && <span className="text-xs text-muted-foreground">{forklaring}</span>}
      {!forklaring && status && (!status.agent2 || !status.agent3) && (
        <span className="text-xs text-muted-foreground">
          {!status.agent2 && !status.agent3 ? "Begge agenter er slukket." : !status.agent2 ? "Agenten, der finder kontaktpersoner, er slukket." : "Agenten, der skriver oplæg, er slukket."}
        </span>
      )}

      <AlertDialog open={dialog !== null} onOpenChange={(o) => { if (!o && !arbejder) setDialog(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {dialog === "2" ? `Find kontaktperson for ${antal} ${antal === 1 ? "emne" : "emner"}?` : `Lav oplæg til ${antal} ${antal === 1 ? "emne" : "emner"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {dialog === "2" ? (
                  <>
                    <p>SalesBot søger på nettet efter en kontaktperson for hvert emne. Det tæller med i månedsloftet og døgnkvoten. SalesBot kontakter ingen.</p>
                    <label className="flex items-start gap-2 text-foreground">
                      <Checkbox checked={proeve} onCheckedChange={(v) => setProeve(v === true)} className="mt-0.5" />
                      <span>
                        Prøvekørsel
                        <span className="block text-muted-foreground">
                          Kendte kontaktpersoner sendes ikke med, og resultatet gemmes kun i SalesBots log: ingen kontakt, hjemmeside, anledning eller oplæg.
                        </span>
                      </span>
                    </label>
                  </>
                ) : (
                  <>
                    <p>SalesBot skriver et oplæg ud fra emnets anledning og kontaktperson. Det tæller med i månedsloftet og døgnkvoten. Intet bliver sendt.</p>
                    {medOplaeg > 0 && (
                      <label className="flex items-start gap-2 text-foreground">
                        <Checkbox checked={nyt} onCheckedChange={(v) => setNyt(v === true)} className="mt-0.5" />
                        <span>Lav nyt oplæg for de {medOplaeg}, der allerede har et. Det nuværende oplæg overskrives.</span>
                      </label>
                    )}
                    {medOplaeg > 0 && !nyt && <p>{medOplaeg} af de valgte har allerede et oplæg og springes over.</p>}
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={arbejder}>Annullér</AlertDialogCancel>
            <AlertDialogAction disabled={arbejder || antal === 0} onClick={(e) => { e.preventDefault(); void koer(); }}>
              {arbejder ? "Bestiller …" : "Sæt i kø"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
