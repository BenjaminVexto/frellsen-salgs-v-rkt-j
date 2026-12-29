import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { afklarFund, hentNyhedssoegning } from "@/lib/nyheds-soegning.functions";
import { SOEG_FRAFALD_TEKST, distriktTilstandTekst, fundUdfaldTekst, senesteSoegning } from "@/lib/salesbot/soegning";
import { danskDato } from "@/lib/salesbot/emner";
import { GODKEND_EMNER_KEY } from "@/components/admin-side-menu";

/** Agent 1B på "Godkend emner": hentning af søgningen, "Vælg virksomhed" og afsnittet "Seneste søgning". Opsætningen står i soegning-opsaetning.tsx. Kun administrator. */

export const SOEG_KEY = ["nyhedssoegning"];
export type SoegData = Awaited<ReturnType<typeof hentNyhedssoegning>>;
type Data = SoegData;
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const dag = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const link = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

export function useNyhedssoegning(aktiv: boolean) {
  const hent = useServerFn(hentNyhedssoegning);
  return useQuery({
    queryKey: SOEG_KEY,
    queryFn: () => hent(),
    enabled: aktiv,
    // Mens en søgning er i gang, hentes loggen igen hvert 5. sekund.
    refetchInterval: (q) => (q.state.data?.log.some((k) => k.distrikter.some((d) => d.tilstand === "i_gang")) ? 5000 : false),
  });
}

export function useKoer(opdater: readonly (readonly string[])[]) {
  const qc = useQueryClient();
  const [travl, setTravl] = useState(false);
  const koer = async (f: () => Promise<string | void>) => {
    setTravl(true);
    try {
      const ok = await f();
      if (ok) toast.success(ok);
      await Promise.all([...opdater, GODKEND_EMNER_KEY].map((k) => qc.invalidateQueries({ queryKey: [...k] })));
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  return { travl, koer };
}

/** "Vælg virksomhed" for et fund, koden ikke kunne koble til præcis én virksomhed. Administratoren vælger – koden gætter aldrig. */
export function afklarTekst(r: { udfald: string; grund?: string | null }): string {
  return r.udfald === "koblet" ? "Fundet er koblet til virksomheden" : r.udfald === "fjernet" ? "Fundet er fjernet" : `Fundet faldt fra: ${SOEG_FRAFALD_TEKST[r.grund ?? ""] ?? r.grund ?? "ikke relevant"}`;
}
export function AfklarDialog({ u, onLuk, onFaerdig }: { u: Data["uklare"][number]; onLuk: () => void; onFaerdig: (tekst: string) => void }) {
  const afklar = useServerFn(afklarFund);
  const [cvr, setCvr] = useState("");
  const [travl, setTravl] = useState(false);
  const [fejl, setFejl] = useState<string | null>(null);
  const vaelg = async (nr: string | null) => {
    setTravl(true); setFejl(null);
    try {
      onFaerdig(afklarTekst(await afklar({ data: { id: u.id, cvr: nr } })));
    } catch (e) {
      setFejl(besked(e));
    } finally {
      setTravl(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !travl) onLuk(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Vælg virksomhed</DialogTitle>
          <DialogDescription>{u.navn}{u.by ? `, ${u.by}` : ""}: navn og by passer ikke på præcis én virksomhed. Vælg den rigtige, eller skriv CVR-nummeret.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {u.forslag.map((f) => (
            <Button key={f.cvr} variant="outline" className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" disabled={travl} onClick={() => void vaelg(f.cvr)}>
              {f.navn}{f.by ? `, ${f.by}` : ""} · CVR {f.cvr}
            </Button>
          ))}
          <div className="flex items-end gap-2">
            <div className="min-w-0 grow">
              <Label className="text-xs" htmlFor="afklar-cvr">CVR-nummer</Label>
              <Input id="afklar-cvr" inputMode="numeric" className="min-h-11 md:min-h-9" value={cvr} onChange={(e) => setCvr(e.target.value.replace(/\D/g, "").slice(0, 8))} />
            </div>
            <Button variant="outline" className="min-h-11 md:min-h-9" disabled={travl || cvr.length !== 8} onClick={() => void vaelg(cvr)}>Kobl</Button>
          </div>
          {fejl && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{fejl}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={travl} onClick={onLuk}>Fortryd</Button>
          <Button variant="outline" disabled={travl} onClick={() => void vaelg(null)}>{travl && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Ingen af dem</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Seneste søgning": alle fund fra den seneste nat- eller manuelle søgning, samlet pr. distrikt og i almindelige ord.
 * Altid synligt; den tekniske log står i det foldede afsnit "Søgning efter nyheder".
 */
export function SenesteSoegning({ d }: { d: Data }) {
  const k = senesteSoegning(d.log);
  const idag = danskDato(new Date());
  return (
    <section id="seneste-soegning" aria-label="Seneste søgning" className="rounded-lg border bg-card p-4 text-sm">
      <h2 className="font-semibold">Seneste søgning</h2>
      {!k ? (
        <p className="mt-1 text-muted-foreground">Der er ikke søgt efter nyheder endnu.</p>
      ) : (
        <>
          <p className="mt-1 text-muted-foreground">
            {k.type === "nat" ? "Natkørsel" : "Søgning startet med \"Søg nu\""} {new Date(k.tidspunkt).toLocaleString("da-DK", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
            {" · "}{k.taelling.fund} fund i {k.distrikter.length} søgninger (hele landet og distrikter)
          </p>
          <div className="mt-3 space-y-4">
            {k.distrikter.map((x) => {
              const tilstand = distriktTilstandTekst(x);
              return (
                <section key={x.job_id} className="min-w-0">
                  <h3 className="font-medium">{x.distrikt}</h3>
                  {tilstand ? (
                    <p className="text-muted-foreground">{tilstand}</p>
                  ) : (
                    <ul className="divide-y">
                      {x.fund.map((f, i) => (
                        <li key={i} className="min-w-0 py-2">
                          <p className="break-words">
                            <span className="font-medium">{f.navn ?? "Uden navn"}</span>
                            {f.by && <span className="text-muted-foreground"> · {f.by}</span>}
                          </p>
                          {f.tekst && <p className="break-words">{f.tekst}</p>}
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                            <Badge variant={(f.udfald === "nyt" && f.klasse === "A") || (f.udfald === "kunde" && f.klasse !== "senere") ? "default" : "outline"} className="whitespace-normal text-left">{fundUdfaldTekst(f, idag)}</Badge>
                            {link(f.kilde_url) ? <a href={link(f.kilde_url) ?? ""} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">Kilde</a> : <span>Ingen kilde</span>}
                            <span aria-hidden>·</span>
                            <span>{f.kilde_dato ? dag(f.kilde_dato) : f.dato_ubekraeftet ? "dato ikke bekræftet" : "dato ukendt"}</span>
                            {f.tidspunkt && <><span aria-hidden>·</span><span>Ventes: {f.tidspunkt}</span></>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
