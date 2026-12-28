import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { afvisEmne, foreslaaEmnerNu, gemBrancheregel, godkendEmner, hentUgensEmner, saetEmneGenopfriskning, sletBrancheregel, type EmneForslag } from "@/lib/ugens-emner.functions";
import { AARSAG_FORKLARING, AARSAG_TEKST, REKLAME_TEKST, frafaldTekst, type AfvisAarsag } from "@/lib/salesbot/emner";

export const Route = createFileRoute("/_authenticated/admin/ugens-emner")({
  component: UgensEmnerSide,
  head: () => ({
    meta: [
      { title: "Ugens emner | Frellsen CRM" },
      { name: "description", content: "SalesBot foreslår nye emner pr. distrikt. Godkend dem, eller fjern dem med en årsag." },
      { property: "og:title", content: "Ugens emner" },
      { property: "og:description", content: "SalesBot foreslår nye emner pr. distrikt. Godkend dem, eller fjern dem med en årsag." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const KEY = ["ugens-emner"];
type Data = Awaited<ReturnType<typeof hentUgensEmner>>;
type Regel = Data["regler"][number];
const dato = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");

function UgensEmnerSide() {
  const auth = useAuth();
  const erAdmin = auth.role === "admin";
  const qc = useQueryClient();
  const hent = useServerFn(hentUgensEmner);
  const foreslaa = useServerFn(foreslaaEmnerNu);
  const afvis = useServerFn(afvisEmne);
  const godkend = useServerFn(godkendEmner);
  const q = useQuery({ queryKey: KEY, queryFn: () => hent(), enabled: erAdmin });
  const [arbejder, setArbejder] = useState<string | null>(null);
  const [fjern, setFjern] = useState<EmneForslag | null>(null);
  const [sprunget, setSprunget] = useState<{ navn: string; grund: string }[]>([]);
  const [godkendtNu, setGodkendtNu] = useState<number | null>(null);

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til Ugens emner.</div>;

  const koer = async (navn: string, f: () => Promise<void>) => {
    setArbejder(navn);
    try {
      await f();
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setArbejder(null);
    }
  };
  const d = q.data;
  const aabne = d ? d.distrikter.flatMap((x) => x.forslag.filter((f) => f.status === "foreslaaet")) : [];

  return (
    <div className="px-4 md:px-6 py-6 max-w-[1100px] mx-auto space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm"><Link to="/admin/salesbot" className="text-primary hover:underline">SalesBot</Link></p>
          <h1 className="text-2xl font-semibold">Ugens emner</h1>
          <p className="text-sm text-muted-foreground">
            Agent 1A foreslår op til 10 adresser pr. distrikt. Intet lægges på en liste, før du godkender, og ingen bliver kontaktet.
          </p>
        </div>
        <Button disabled={!!arbejder || !d} onClick={() => void koer("foreslaa", async () => {
          const r = await foreslaa();
          setGodkendtNu(null); setSprunget([]);
          toast.success(`${r.antal} forslag er klar`);
        })}>
          {arbejder === "foreslaa" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Foreslå emner nu
        </Button>
      </div>

      {q.isLoading ? (
        <Card className="p-6 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</Card>
      ) : q.isError || !d ? (
        <Card className="p-6 text-sm text-destructive">Ugens emner kunne ikke hentes: {besked(q.error)}</Card>
      ) : (
        <>
          <Card className="p-4 space-y-1 text-sm">
            <p>
              {d.agent_aktiv && d.hoved_aktiv
                ? "Agent 1A er tændt: der foreslås nye emner hver mandag kl. 06."
                : `${d.hoved_aktiv ? "Agent 1A er slukket" : "SalesBot er slukket"}: der foreslås kun emner, når du trykker på knappen.`}
            </p>
            {d.koersel ? (
              <p className="text-muted-foreground">Seneste kørsel {dato(d.koersel.oprettet_at)}. {frafaldTekst(d.koersel.vurderet, d.koersel.frafald)}</p>
            ) : (
              <p className="text-muted-foreground">Der er ikke foreslået emner endnu.</p>
            )}
            <p className="text-muted-foreground">Økonomi: ikke tjekket. Reklamebeskyttede fjernes ikke, men er mærket.</p>
          </Card>

          {godkendtNu !== null && (
            <Card className="p-4 text-sm space-y-1" role="status">
              <p>
                {godkendtNu} {godkendtNu === 1 ? "emne" : "emner"} er lagt på listen.{" "}
                {d.liste && <Link to="/kontaktlister/$id" params={{ id: d.liste.id }} className="text-primary underline underline-offset-2">Åbn {d.liste.navn}</Link>}
              </p>
              {sprunget.length > 0 && (
                <ul className="text-muted-foreground list-disc pl-5">
                  {sprunget.map((s, i) => <li key={i}>{s.navn}: {s.grund}</li>)}
                </ul>
              )}
            </Card>
          )}

          {d.distrikter.map((x) => {
            const aabneHer = x.forslag.filter((f) => f.status === "foreslaaet");
            const godkendte = x.forslag.filter((f) => f.status === "godkendt");
            return (
              <Card key={x.id} className="p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h2 className="font-semibold">{x.navn}</h2>
                  <p className="text-sm text-muted-foreground">
                    {x.saelger_navn ? `${x.saelger_navn}${x.daekkes ? " (dækker distriktet)" : ""}` : "Ingen sælger"} · {x.ubehandlede} ubehandlede på {d.liste?.navn ?? "SalesBot-emner"} i forvejen
                  </p>
                </div>
                {aabneHer.length === 0 && godkendte.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">Ingen forslag.</p>
                ) : (
                  <ul className="mt-2 divide-y">
                    {aabneHer.map((f) => (
                      <li key={f.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-3">
                        <Checkbox
                          className="mt-1"
                          checked
                          disabled={!!arbejder}
                          aria-label={`Fjern ${f.navn} fra ugens emner`}
                          onCheckedChange={(v) => { if (v !== true) setFjern(f); }}
                        />
                        <Emnelinje f={f} />
                      </li>
                    ))}
                    {godkendte.map((f) => (
                      <li key={f.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-3 text-muted-foreground">
                        <Badge variant="secondary" className="mt-0.5 h-fit">Godkendt</Badge>
                        <Emnelinje f={f} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={!!arbejder || aabne.length === 0}
              onClick={() => void koer("godkend", async () => {
                const r = await godkend({ data: { ids: aabne.map((f) => f.id) } });
                setGodkendtNu(r.godkendt); setSprunget(r.sprunget);
              })}
            >
              {arbejder === "godkend" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Godkend valgte ({aabne.length})
            </Button>
            <p className="text-sm text-muted-foreground">Emnerne lægges på {d.liste?.navn ?? "SalesBot-emner"} og tildeles distriktets sælger. Kontaktpersoner findes ikke automatisk.</p>
          </div>

          <Regelkort d={d} />
          <Genopfriskning d={d} />
        </>
      )}

      <Dialog open={!!fjern} onOpenChange={(o) => { if (!o) setFjern(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fjern {fjern?.navn}</DialogTitle>
            <DialogDescription>Vælg en årsag. Det næste emne i rækken fra samme distrikt foreslås i stedet.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {(Object.keys(AARSAG_TEKST) as AfvisAarsag[]).map((a) => (
              <Button
                key={a}
                variant="outline"
                className="h-auto justify-start whitespace-normal py-2 text-left"
                disabled={!!arbejder}
                onClick={() => {
                  const id = fjern?.id;
                  if (!id) return;
                  void koer("afvis", async () => { await afvis({ data: { id, aarsag: a } }); setFjern(null); });
                }}
              >
                <span>
                  <span className="block font-medium">{AARSAG_TEKST[a]}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{AARSAG_FORKLARING[a]}</span>
                </span>
              </Button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setFjern(null)}>Behold emnet</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Emnelinje({ f }: { f: EmneForslag }) {
  return (
    <div className="min-w-0 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="font-medium text-foreground">{f.navn}</span>
        <span className="text-muted-foreground">{[f.adresse, [f.postnr, f.by].filter(Boolean).join(" ")].filter(Boolean).join(", ")}</span>
      </div>
      <p>{f.begrundelse}</p>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>{f.ansatte_tekst}</span>
        <span aria-hidden>·</span>
        <span>Reklamebeskyttet: {REKLAME_TEKST[f.reklame]}</span>
        {f.ringeliste && <Badge variant="outline">På ringeliste: {f.ringeliste}</Badge>}
        {f.maerker.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
      </div>
      {f.advarsler.map((a) => <p key={a} className="mt-1 text-xs font-medium text-destructive">Advarsel: {a}</p>)}
    </div>
  );
}

function Foldehoved({ titel, kort }: { titel: string; kort: string }) {
  return (
    <h2>
      <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        <span className="min-w-0">
          <span className="block font-semibold">{titel}</span>
          <span className="block truncate text-sm font-normal text-muted-foreground">{kort}</span>
        </span>
      </CollapsibleTrigger>
    </h2>
  );
}

const TOM_REGEL = { type: "kode" as "kode" | "ord", vaerdi: "", handling: "fravaelg" as "fravaelg" | "marker", maerke: "" };

function Regelkort({ d }: { d: Data }) {
  const qc = useQueryClient();
  const gem = useServerFn(gemBrancheregel);
  const slet = useServerFn(sletBrancheregel);
  const [ny, setNy] = useState(TOM_REGEL);
  const [travl, setTravl] = useState(false);
  const antal = new Map((d.koersel?.regler ?? []).map((r) => [r.id, r.antal]));
  const koer = async (f: () => Promise<unknown>, ok: string) => {
    setTravl(true);
    try {
      await f();
      toast.success(ok);
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  const fravalg = d.regler.filter((r) => r.handling === "fravaelg").length;
  const linje = (r: Regel) => (
    <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2 text-sm">
      <div className="min-w-0">
        <span className="font-medium">{r.type === "kode" ? `Branchekode ${r.vaerdi}…` : `Navn med "${r.vaerdi}"`}</span>{" "}
        <span className="text-muted-foreground">
          {r.handling === "fravaelg" ? "fravælges" : `markeres "${r.maerke ?? ""}"`}{r.note ? ` · ${r.note}` : ""}
          {antal.has(r.id) ? ` · ramte ${antal.get(r.id)} adresser ved seneste kørsel` : ""}
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <Switch
          aria-label={`Regel ${r.vaerdi} ${r.aktiv ? "til" : "fra"}`}
          checked={r.aktiv}
          disabled={travl}
          onCheckedChange={(v) => void koer(() => gem({ data: { id: r.id, type: r.type, vaerdi: r.vaerdi, handling: r.handling, maerke: r.maerke, note: r.note, aktiv: v } }), v ? "Reglen er slået til" : "Reglen er slået fra")}
        />
        <Button variant="ghost" size="icon" aria-label={`Slet regel ${r.vaerdi}`} disabled={travl} onClick={() => void koer(() => slet({ data: { id: r.id } }), "Reglen er slettet")}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </li>
  );
  return (
    <Card className="p-4">
      <Collapsible>
        <Foldehoved titel="Brancheregler" kort={`${fravalg} fravælger · ${d.regler.length - fravalg} markerer`} />
        <CollapsibleContent className="pt-3 space-y-3">
          <p className="text-sm text-muted-foreground">Reglerne tjekker både adressens branche og virksomhedens hovedbranche. Ændringer gælder fra næste gang, der foreslås emner.</p>
          <ul className="divide-y">{d.regler.map(linje)}</ul>
          <div className="flex flex-wrap items-end gap-3 border-t pt-3">
            <div>
              <Label className="text-xs" htmlFor="r-type">Type</Label>
              <Select value={ny.type} onValueChange={(v) => setNy({ ...ny, type: v as "kode" | "ord" })}>
                <SelectTrigger id="r-type" className="w-[170px]"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="kode">Branchekode starter med</SelectItem><SelectItem value="ord">Ord i navnet</SelectItem></SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs" htmlFor="r-vaerdi">{ny.type === "kode" ? "Kode (2-6 cifre)" : "Ord"}</Label>
              <Input id="r-vaerdi" className="w-[140px]" value={ny.vaerdi} onChange={(e) => setNy({ ...ny, vaerdi: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs" htmlFor="r-handling">Handling</Label>
              <Select value={ny.handling} onValueChange={(v) => setNy({ ...ny, handling: v as "fravaelg" | "marker" })}>
                <SelectTrigger id="r-handling" className="w-[130px]"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="fravaelg">Fravælg</SelectItem><SelectItem value="marker">Markér</SelectItem></SelectContent>
              </Select>
            </div>
            {ny.handling === "marker" && (
              <div className="min-w-0 grow">
                <Label className="text-xs" htmlFor="r-maerke">Mærketekst</Label>
                <Input id="r-maerke" value={ny.maerke} onChange={(e) => setNy({ ...ny, maerke: e.target.value })} />
              </div>
            )}
            <Button size="sm" disabled={travl || ny.vaerdi.trim().length < 2} onClick={() => void koer(async () => {
              await gem({ data: { type: ny.type, vaerdi: ny.vaerdi.trim(), handling: ny.handling, maerke: ny.maerke.trim() || null, aktiv: true } });
              setNy(TOM_REGEL);
            }, "Reglen er tilføjet")}>
              <Plus className="mr-1 h-4 w-4" />Tilføj regel
            </Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

function Genopfriskning({ d }: { d: Data }) {
  const qc = useQueryClient();
  const saet = useServerFn(saetEmneGenopfriskning);
  const [travl, setTravl] = useState(false);
  const startet = !!d.emne_sync_fra;
  const skift = async () => {
    if (!startet && !window.confirm("Start kun genopfriskningen, når CRM'et er publiceret med denne ændring. Ellers hentes de nye CVR-felter ikke. Start nu?")) return;
    setTravl(true);
    try {
      await saet({ data: { start: !startet } });
      toast.success(startet ? "Genopfriskningen er stoppet" : "Genopfriskningen er startet");
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  return (
    <Card className="p-4">
      <Collapsible>
        <Foldehoved titel="Emner fra CVR" kort={startet ? `Genopfriskes løbende siden ${dato(d.emne_sync_fra ?? "")}` : "Genopfriskning af emner er ikke startet"} />
        <CollapsibleContent className="pt-3 space-y-3 text-sm">
          <p className="text-muted-foreground">
            Kunder genopfriskes som hidtil. Når genopfriskningen er startet, hentes emner også: de ældste først, få ad gangen efter kunderne, så alle er opdateret inden for 30 dage.
            Startdato, flytning, vækst og reklamebeskyttelse findes først på en adresse, når den er hentet igen ({d.adresser_med_nye_felter.toLocaleString("da-DK")} adresser har dem nu).
          </p>
          <Button size="sm" variant={startet ? "outline" : "default"} disabled={travl} onClick={() => void skift()}>
            {startet ? "Stop genopfriskning af emner" : "Start genopfriskning af emner"}
          </Button>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
