import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { RegistrerAktivitetDialogV2 } from "@/components/registrer-aktivitet-dialog-v2";
import { useAfdeling } from "@/contexts/afdeling-context";
import { ugensFemBookOpfoelgning, ugensFemFortrydKlaret, ugensFemNyRunde, ugensFemTaltMed } from "@/lib/ugens-fem.functions";
import { beloebTekst, klaretTekst, kortTilstand, stadigAaben, type UgensFemSvar, type UgensKop } from "@/lib/ugens-fem";
import { Kop } from "./kop";

const TAL = ["nul", "én", "to", "tre", "fire", "fem"];
type Resultat = "kontaktet" | "afventer_kunde" | "fornyet" | "tabt";
const RESULTATER: { v: Resultat; label: string }[] = [
  { v: "kontaktet", label: "Kontaktet" },
  { v: "afventer_kunde", label: "Afventer kunde" },
  { v: "fornyet", label: "Fornyet" },
  { v: "tabt", label: "Tabt" },
];

/** Det hvide kort "Ugens fem": fem kopper, detaljefelt og handlinger. */
export function UgensFemKort({
  data,
  userId,
  kanAendre,
  queryKey,
}: {
  data: UgensFemSvar;
  userId: string;
  /** false under "Se som": alt vises, intet kan ændres. */
  kanAendre: boolean;
  queryKey: readonly unknown[];
}) {
  const qc = useQueryClient();
  const { stampAfdelingNr } = useAfdeling();
  const taltFn = useServerFn(ugensFemTaltMed);
  const bookFn = useServerFn(ugensFemBookOpfoelgning);
  const fortrydFn = useServerFn(ugensFemFortrydKlaret);
  const nyRundeFn = useServerFn(ugensFemNyRunde);

  const [valgtId, setValgtId] = useState<string | null>(null);
  const [taltFor, setTaltFor] = useState<UgensKop | null>(null);
  const [bookFor, setBookFor] = useState<UgensKop | null>(null);

  const kopper = data.kopper;
  const { valgt, alleKlaret } = kortTilstand(kopper, valgtId);
  // En dialog hører til en åben kop. Er kunden klaret i mellemtiden (fx i en anden fane), lukkes dialogen.
  const taltAaben = stadigAaben(kopper, taltFor);
  const bookAaben = stadigAaben(kopper, bookFor);

  const modtag = (ny: UgensFemSvar, efter?: UgensKop) => {
    qc.setQueryData(queryKey, ny);
    // Efter lagring vælges den næste åbne kunde automatisk.
    const aabne = ny.kopper.filter((k) => !k.klaret);
    const i = efter ? ny.kopper.findIndex((k) => k.companyId === efter.companyId) : -1;
    const naeste = ny.kopper.slice(i + 1).find((k) => !k.klaret) ?? aabne[0] ?? null;
    setValgtId(naeste?.id ?? null);
    void qc.invalidateQueries({ queryKey: ["aftaler-til-forlaengelse"] });
    void qc.invalidateQueries({ queryKey: ["dashboard-followups"] });
  };
  // Efter en fejl hentes kopperne igen, så en ændring fra en anden fane ses med det samme.
  const fejl = (e: unknown) => {
    toast.error(e instanceof Error ? e.message : "Det kunne ikke gemmes.");
    void qc.invalidateQueries({ queryKey });
  };
  // Spærrer for dobbeltklik, før "isPending" når at slå igennem i knapperne.
  const iGang = useRef(false);
  const enAdGangen = (koer: (faerdig: { onSettled: () => void }) => void) => {
    if (iGang.current) return;
    iGang.current = true;
    koer({ onSettled: () => { iGang.current = false; } });
  };

  const talt = useMutation({
    mutationFn: (v: { kop: UgensKop; note: string; resultat: Resultat }) =>
      taltFn({ data: { rowId: v.kop.id, note: v.note, resultat: v.resultat, afdelingNr: stampAfdelingNr ?? null } }),
    onSuccess: (ny, v) => { setTaltFor(null); toast.success(`${v.kop.kort}: koppen er fyldt`); modtag(ny, v.kop); },
    onError: fejl,
  });
  const book = useMutation({
    mutationFn: (v: { kop: UgensKop; dato: string; note: string | null; afdelingNr: number | null }) =>
      bookFn({ data: { rowId: v.kop.id, dato: v.dato, note: v.note, afdelingNr: v.afdelingNr } }),
    onSuccess: (ny, v) => modtag(ny.svar, v.kop),
    // Fejlen vises af dialogen, som bliver åben; kopperne hentes igen.
    onError: () => void qc.invalidateQueries({ queryKey }),
  });
  const fortryd = useMutation({
    mutationFn: (kop: UgensKop) => fortrydFn({ data: { rowId: kop.id } }),
    onSuccess: (ny, kop) => { qc.setQueryData(queryKey, ny); setValgtId(ny.kopper.find((k) => k.companyId === kop.companyId)?.id ?? null); void qc.invalidateQueries({ queryKey: ["aftaler-til-forlaengelse"] }); },
    onError: fejl,
  });
  const nyRunde = useMutation({ mutationFn: () => nyRundeFn(), onSuccess: (ny) => modtag(ny), onError: fejl });
  const optaget = talt.isPending || book.isPending || fortryd.isPending || nyRunde.isPending;

  return (
    <section className="rounded-2xl bg-card p-4 sm:p-6" aria-labelledby="ugens-fem-titel" data-testid="ugens-fem">
      <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
        <h2 id="ugens-fem-titel" className="font-display text-xl sm:text-2xl font-bold text-foreground">
          Ugens fem
        </h2>
        <p className="text-sm text-muted-foreground tabular-nums" data-testid="ugens-fem-klaret">
          {data.klaretIUge} {data.klaretIUge === 1 ? "kunde" : "kunder"} klaret i denne uge
        </p>
      </div>

      {data.eksempel && (
        <p className="mb-3 text-xs text-muted-foreground">Eksempel: sælgeren har ikke åbnet forsiden i denne uge, så udvalget er ikke gemt endnu.</p>
      )}

      {kopper.length === 0 ? (
        <p className="py-6 text-base text-foreground">Alle dine aftaler er på plads.</p>
      ) : (
        <>
          <div role="group" aria-label="Ugens fem kunder" className="grid grid-cols-3 gap-x-1 sm:grid-cols-5">
            {kopper.map((k) => {
              const aktiv = valgt?.id === k.id;
              return (
                <button
                  key={k.id}
                  type="button"
                  aria-pressed={aktiv}
                  aria-label={`${k.navn}, ${beloebTekst(k.omsaetning)} om året, ${klaretTekst(k.klaret).toLowerCase()}`}
                  onClick={() => setValgtId(k.id)}
                  className={`min-w-0 rounded-t-xl px-1.5 pt-3 pb-4 text-center outline-hidden transition-colors focus-visible:ring-3 focus-visible:ring-ring ${
                    aktiv ? "bg-kop-lys" : "hover:bg-kop-lys/50"
                  }`}
                >
                  <Kop fyldt={!!k.klaret} className="mx-auto h-16 w-[72px] sm:h-[76px] sm:w-[86px]" />
                  <span className="mt-1.5 block truncate text-sm font-semibold text-foreground">{k.kort}</span>
                  <span className="block text-xs text-muted-foreground tabular-nums">{beloebTekst(k.omsaetning)}</span>
                  <span className="block text-xs text-kop-brun font-medium">{k.klaret ? klaretTekst(k.klaret) : "\u00a0"}</span>
                </button>
              );
            })}
          </div>

          {valgt && (
            <div className="rounded-xl bg-kop-lys p-4 sm:p-5" data-testid="ugens-fem-detalje">
              <h3 className="font-display text-xl font-bold text-kop-brun">
                {valgt.navn}
                {valgt.by ? <span className="font-sans text-base font-normal"> · {valgt.by}</span> : null}
              </h3>
              {valgt.hvorfor && <p className="mt-1.5 text-sm text-kop-brun">{valgt.hvorfor}</p>}
              {valgt.spoerg && !valgt.klaret && (
                <p className="mt-1 text-sm text-kop-brun">
                  <span className="font-semibold">Spørg om:</span> {valgt.spoerg}
                </p>
              )}
              {valgt.klaret && <p className="mt-1 text-sm font-semibold text-kop-brun">{klaretTekst(valgt.klaret)}</p>}
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                {!valgt.klaret ? (
                  <>
                    <Button type="button" disabled={!kanAendre || optaget} onClick={() => setTaltFor(valgt)} className="bg-kop-knap text-white hover:bg-kop-knap/90">
                      Jeg har talt med dem
                    </Button>
                    <Button type="button" variant="outline" disabled={!kanAendre || optaget} onClick={() => setBookFor(valgt)} className="border-kop-brun bg-transparent text-kop-brun hover:bg-kop-brun/10 hover:text-kop-brun">
                      Book opfølgning
                    </Button>
                  </>
                ) : (
                  valgt.kanFortrydes && (
                    <Button type="button" variant="outline" disabled={!kanAendre || optaget} onClick={() => enAdGangen((f) => fortryd.mutate(valgt, f))} className="border-kop-brun bg-transparent text-kop-brun hover:bg-kop-brun/10 hover:text-kop-brun">
                      Fortryd
                    </Button>
                  )
                )}
                <Link to="/virksomheder/$id" params={{ id: valgt.companyId }} className="text-sm font-medium text-kop-brun underline underline-offset-4 sm:ml-2">
                  Åbn kundekort
                </Link>
              </div>
              {!kanAendre && <p className="mt-3 text-xs text-kop-brun">Du ser som en anden sælger, så intet kan ændres.</p>}
            </div>
          )}
          {/* Vises altid, når alle er klaret – også mens en fyldt kop er valgt for at fortryde. */}
          {alleKlaret && (
            <div className={`rounded-xl bg-kop-brun p-5 sm:p-6 text-white ${valgt ? "mt-3" : ""}`} data-testid="ugens-fem-alle-klaret">
              <h3 className="font-display text-2xl font-bold">
                {kopper.length === 1 ? "Koppen er fyldt" : `Alle ${TAL[kopper.length] ?? kopper.length} kopper er fyldt`}
              </h3>
              {data.flereIKoe ? (
                <Button type="button" disabled={!kanAendre || optaget} onClick={() => enAdGangen((f) => nyRunde.mutate(undefined, f))} className="mt-4 bg-kop-lys text-kop-brun hover:bg-kop-lys/90">
                  {nyRunde.isPending ? "Henter …" : "Giv mig fem nye"}
                </Button>
              ) : (
                <p className="mt-2 text-sm text-white/80">Der er ikke flere kunder i køen lige nu.</p>
              )}
            </div>
          )}
        </>
      )}

      {taltAaben && <TaltDialog kop={taltAaben} gemmer={talt.isPending} onClose={() => setTaltFor(null)} onGem={(note, resultat) => enAdGangen((f) => talt.mutate({ kop: taltAaben, note, resultat }, f))} />}
      {bookAaben && (
        <RegistrerAktivitetDialogV2
          open
          onOpenChange={(o) => { if (!o) setBookFor(null); }}
          companyId={bookAaben.companyId}
          userId={userId}
          presetType="opfølgning_aftalt"
          kraevDato
          // Aktivitet, status og kop gemmes samlet på serveren. Annulleres dialogen, sker der intet.
          gemAktivitet={async (a) => {
            if (!a.followUpDate) throw new Error("Vælg en opfølgningsdato");
            const gemt = await book.mutateAsync({ kop: bookAaben, dato: a.followUpDate, note: a.note, afdelingNr: a.afdelingNr });
            return gemt.activityId;
          }}
        />
      )}
    </section>
  );
}

function TaltDialog({ kop, gemmer, onClose, onGem }: { kop: UgensKop; gemmer: boolean; onClose: () => void; onGem: (note: string, resultat: Resultat) => void }) {
  const [note, setNote] = useState("");
  const [resultat, setResultat] = useState<Resultat>("kontaktet");
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !gemmer) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Talt med {kop.navn}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) onGem(note.trim(), resultat);
          }}
        >
          <div>
            <Label htmlFor="uf-note">Note (skal udfyldes)</Label>
            <Textarea id="uf-note" rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Hvad blev I enige om?" className="mt-1.5" autoFocus />
            <p className="mt-1 text-xs text-muted-foreground">Noten gemmes som aktivitet på kunden.</p>
          </div>
          <fieldset>
            <legend className="text-sm font-medium">Resultat</legend>
            <RadioGroup value={resultat} onValueChange={(v) => setResultat(v as Resultat)} className="mt-2 grid grid-cols-2 gap-2">
              {RESULTATER.map((r) => (
                <div key={r.v} className="flex items-center gap-2">
                  <RadioGroupItem id={`uf-${r.v}`} value={r.v} />
                  <Label htmlFor={`uf-${r.v}`} className="font-normal">{r.label}</Label>
                </div>
              ))}
            </RadioGroup>
            <p className="mt-2 text-xs text-muted-foreground">Resultatet sættes på dine maskiner hos kunden, der er udløbet eller udløber inden for 90 dage.</p>
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={gemmer}>Annullér</Button>
            <Button type="submit" disabled={gemmer || !note.trim()} className="bg-kop-knap text-white hover:bg-kop-knap/90">
              {gemmer ? "Gemmer …" : "Gem og fyld koppen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
