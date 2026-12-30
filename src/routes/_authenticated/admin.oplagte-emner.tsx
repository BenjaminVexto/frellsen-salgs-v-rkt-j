import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown, Loader2, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fjernKundePaaVej, fjernOplagte, hentOplagteEmner } from "@/lib/oplagte-emner.functions";
import { afklarFund } from "@/lib/nyheds-soegning.functions";
import { SenesteSoegning, SOEG_KEY, useNyhedssoegning } from "@/components/salesbot/nyheds-soegning";
import { OPLAGTE_KEY } from "@/components/salesbot/soegning-opsaetning";
import { STOEJ_AARSAGER, senesteSoegning, type StoejAarsag } from "@/lib/salesbot/soegning";
import { AARSAG_FORKLARING, AARSAG_TEKST, type AfvisAarsag } from "@/lib/salesbot/emner";
import { naesteSoegningTekst, soegelinje, tidspunktOverskrift } from "@/lib/salesbot/godkend-visning";
import { bygOverblik, laesOverblikSoeg, type OverblikFane, type OverblikPost } from "@/lib/salesbot/overblik";

/**
 * "Overblik" (tidligere "Godkend emner", samme adresse): kun til at se. SalesBot afleverer selv til sælger eller KAM;
 * her kan administratoren følge med i, hvad der er afleveret, til hvem og hvornår – eller, når kontakten er slukket,
 * hvad der ville være sendt –, hvad der kommer senere, hvad der holdes øje med, og hvad der er lagt til side med en
 * årsag. Den eneste handling er en diskret "Fjern" som nødbremse.
 */

const TEKST = "Hvad SalesBot har afleveret, til hvem og hvornår, hvad der kommer senere, hvad der holdes øje med, og hvad der er lagt til side.";
export const Route = createFileRoute("/_authenticated/admin/oplagte-emner")({
  component: OverblikSide,
  validateSearch: (s: Record<string, unknown>): { fane?: OverblikFane } => laesOverblikSoeg(s),
  head: () => ({
    meta: [
      { title: "Overblik | Frellsen CRM" },
      { name: "description", content: TEKST },
      { property: "og:title", content: "Overblik" },
      { property: "og:description", content: TEKST },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const dato = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const link = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
/** Mindst 44 px høje på mobil. */
const KNAP = "min-h-11 md:min-h-9";
const SIDE = 25;

function OverblikSide() {
  const auth = useAuth();
  const erAdmin = auth.role === "admin";
  const qc = useQueryClient();
  // Læses igen her: et gammelt link (?fane=kunder) beholder sin rå værdi i adressen, indtil der vælges noget nyt.
  const search = laesOverblikSoeg(Route.useSearch() as Record<string, unknown>);
  const navigate = Route.useNavigate();
  const hent = useServerFn(hentOplagteEmner);
  const fjern = useServerFn(fjernOplagte);
  const fjernKunde = useServerFn(fjernKundePaaVej);
  const afklar = useServerFn(afklarFund);
  const q = useQuery({ queryKey: OPLAGTE_KEY, queryFn: () => hent(), enabled: erAdmin });
  const soeg = useNyhedssoegning(erAdmin);
  const [travl, setTravl] = useState<string | null>(null);
  const [fejl, setFejl] = useState<Record<string, string>>({});
  const [fjernFor, setFjernFor] = useState<OverblikPost | null>(null);
  const [stoejTrin, setStoejTrin] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [visSoegning, setVisSoegning] = useState(false);
  const [antal, setAntal] = useState(SIDE);

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til Overblik.</div>;

  const d = q.data;
  const o = d ? bygOverblik({ direkte: d.aflever_direkte, a: d.a, b: d.b, senere: d.senere, kunder: d.kunder, uklare: soeg.data?.uklare ?? [], plan: d.plan, afleveringer: d.afleveringer }) : null;
  const fane = search.fane ?? "sendt";
  const poster = !o ? [] : fane === "senere" ? o.senere : fane === "hold-oeje" ? o.hold : fane === "til-side" ? o.tilSide : o.sendt;
  const synlige = poster.slice(0, antal);
  const linje = soegelinje(soeg.data ? senesteSoegning(soeg.data.log) : null, new Date());
  const soeger = !!d?.hoved_aktiv && !!soeg.data?.agent?.aktiv;

  const opfrisk = () => Promise.all([OPLAGTE_KEY, SOEG_KEY].map((k) => qc.invalidateQueries({ queryKey: [...k] })));
  /** Nødbremsen. Lykkes den, bekræfter beskeden; fejler den, bliver posten stående med forklaringen. */
  const udfoer = async (p: OverblikPost, f: () => Promise<string>) => {
    setTravl(p.noegle);
    setFejl((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== p.noegle)));
    try {
      setStatus(await f());
      await opfrisk();
    } catch (e) {
      setFejl((m) => ({ ...m, [p.noegle]: `Det lykkedes ikke: ${besked(e)}` }));
    } finally {
      setTravl(null);
    }
  };
  const fjernMed = (a: AfvisAarsag, stoej?: StoejAarsag) => {
    const p = fjernFor;
    setFjernFor(null); setStoejTrin(false);
    if (!p?.fjern || !("p" in p.fjern)) return;
    const nr = p.fjern.p;
    void udfoer(p, async () => {
      await fjern({ data: { p: [nr], aarsag: a, ...(stoej ? { stoej_aarsag: stoej } : {}) } });
      return `${p.navn} er fjernet (${AARSAG_TEKST[a].toLowerCase()}).`;
    });
  };
  const fjernPost = (p: OverblikPost) => {
    const f = p.fjern;
    if (!f) return;
    if ("p" in f) setFjernFor(p);
    else if ("signal_id" in f) void udfoer(p, async () => { await fjernKunde({ data: { signal_id: f.signal_id } }); return `${p.navn} er fjernet. Ingen får besked.`; });
    else void udfoer(p, async () => { await afklar({ data: { id: f.uklar_id, cvr: null } }); return `${p.navn} er fjernet.`; });
  };

  return (
    <div className="mx-auto max-w-[900px] space-y-5 px-4 pb-24 pt-6 md:px-6 md:pb-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Overblik</h1>
        <p className="text-sm text-muted-foreground">
          {linje ? (
            <>
              {linje.tekst} · {linje.fund} fund ·{" "}
              <button
                type="button" aria-expanded={visSoegning} aria-controls="seneste-soegning"
                className="inline-flex min-h-11 items-center rounded-sm text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:min-h-0"
                onClick={() => setVisSoegning((v) => !v)}
              >
                {visSoegning ? "Skjul seneste søgning" : "Se hvad der blev sorteret fra"}
              </button>
              {linje.fejl && <> · {linje.fejl}</>}
            </>
          ) : soeg.isError ? "Seneste søgning kunne ikke hentes." : soeg.data ? "Der er ikke søgt efter nyheder endnu." : "Henter seneste søgning …"}
          {d && !d.hoved_aktiv && <> · SalesBot er slukket, så der søges ikke.</>}
        </p>
        {d && !d.aflever_direkte && (
          <p className="text-sm text-muted-foreground">
            Kontakten "Aflever direkte til sælgerne" er slukket, så intet er oprettet eller sendt.{" "}
            <Link to="/admin/salesbot" className="text-primary underline underline-offset-2">Agenter og forbrug</Link>
          </p>
        )}
        {visSoegning && soeg.data && <div className="pt-2"><SenesteSoegning d={soeg.data} /></div>}
      </header>

      {q.isLoading ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</p>
      ) : q.isError || !d || !o ? (
        <p role="alert" className="py-6 text-sm text-destructive">Overblikket kunne ikke hentes: {besked(q.error)}</p>
      ) : (
        <Tabs value={fane} onValueChange={(v) => { setAntal(SIDE); void navigate({ to: ".", search: v === "senere" || v === "hold-oeje" || v === "til-side" ? { fane: v } : {}, replace: true }); }}>
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            <TabsTrigger value="sendt" className={KNAP}>{d.aflever_direkte ? "Afleveret" : "Ville være sendt"} ({o.sendt.length})</TabsTrigger>
            <TabsTrigger value="senere" className={KNAP}>Kommer senere ({o.senere.length})</TabsTrigger>
            <TabsTrigger value="hold-oeje" className={KNAP}>Hold øje ({o.hold.length})</TabsTrigger>
            <TabsTrigger value="til-side" className={KNAP}>Lagt til side ({o.tilSide.length})</TabsTrigger>
          </TabsList>

          <TabsContent value={fane} className="mt-4 space-y-4">
            {status && (
              <div role="status" className="flex items-start gap-3 rounded-lg bg-muted px-4 py-3 text-sm">
                <p className="min-w-0 grow">{status}</p>
                <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 md:h-8 md:w-8" aria-label="Luk beskeden" onClick={() => setStatus(null)}><X className="h-4 w-4" /></Button>
              </div>
            )}

            {poster.length === 0 ? (
              <p className="py-10 text-center text-muted-foreground">
                {fane === "sendt"
                  ? `${d.aflever_direkte ? "Intet er afleveret den seneste måned." : "Der er ikke noget, der ville være sendt lige nu."}${soeger ? ` Der søges igen ${naesteSoegningTekst(new Date())}.` : ""}`
                  : fane === "senere" ? "Intet kommer senere lige nu." : fane === "hold-oeje" ? "Der holdes ikke øje med noget lige nu." : "Intet er lagt til side."}
              </p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {synlige.map((p) => {
                  const kilde = link(p.kilde_url);
                  return (
                    <li key={p.noegle} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 p-4">
                      <div className="min-w-0 space-y-1">
                        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                          <span className="font-semibold uppercase tracking-wide">{p.slags}</span>
                          <span>{tidspunktOverskrift(p.tidspunkt)}</span>
                        </p>
                        <h2 className="break-words text-base font-semibold leading-snug">
                          {p.company_id
                            ? <Link to="/virksomheder/$id" params={{ id: p.company_id }} className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{p.navn}</Link>
                            : p.navn}
                        </h2>
                        {p.grund && <p className="break-words text-sm">{p.grund.replace(/[.\s]+$/, "")}.</p>}
                        <p className="break-words text-sm font-medium">{p.status}</p>
                        <p className="break-words text-sm text-muted-foreground">
                          {[p.sted, ...p.maerker].filter(Boolean).join(" · ")}
                          {kilde && <>{p.sted || p.maerker.length ? " · " : ""}<a href={kilde} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">Kilde</a></>}
                        </p>
                        {fejl[p.noegle] && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{fejl[p.noegle]}</p>}
                      </div>
                      {p.fjern && (
                        <Button variant="ghost" size="sm" className={`text-muted-foreground ${KNAP}`} disabled={travl !== null} aria-label={`Fjern ${p.navn}`} onClick={() => fjernPost(p)}>
                          {travl === p.noegle && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Fjern
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {poster.length > synlige.length && (
              <div className="text-center">
                <Button variant="outline" className={KNAP} onClick={() => setAntal((n) => n + SIDE)}>Vis flere ({poster.length - synlige.length} tilbage)</Button>
              </div>
            )}

            {fane === "sendt" && d.uden_kontakt.length > 0 && (
              <Collapsible className="border-t pt-3">
                <h2>
                  <CollapsibleTrigger className={`group flex w-full items-center gap-2 rounded-sm text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${KNAP}`}>
                    <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                    Afleveret, men ikke kontaktet ({d.uden_kontakt.length})
                  </CollapsibleTrigger>
                </h2>
                <CollapsibleContent>
                  <ul className="divide-y text-sm">
                    {d.uden_kontakt.map((e) => (
                      <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-2">
                        <span className="min-w-0 break-words">
                          {e.company_id ? <Link to="/virksomheder/$id" params={{ id: e.company_id }} className="text-primary underline-offset-2 hover:underline">{e.navn}</Link> : e.navn}
                          <span className="text-muted-foreground"> · {e.modtager ?? "ingen modtager"} · {dato(e.godkendt_at)}</span>
                        </span>
                        <Badge variant={e.overskredet ? "destructive" : "outline"} className="shrink-0">{e.overskredet ? "Frist overskredet" : "5 arbejdsdage"}</Badge>
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={fjernFor !== null} onOpenChange={(open) => { if (!open) { setFjernFor(null); setStoejTrin(false); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fjern {fjernFor?.navn}</DialogTitle>
            <DialogDescription>{stoejTrin ? "Hvad var forkert? Svaret bruges til at undgå lignende fund i de næste søgninger." : "Vælg en årsag. Emnet bliver ikke afleveret."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {stoejTrin
              ? (Object.keys(STOEJ_AARSAGER) as StoejAarsag[]).map((a) => (
                  <Button key={a} variant="outline" className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" onClick={() => fjernMed("stoej", a)}>
                    {STOEJ_AARSAGER[a]}
                  </Button>
                ))
              : (Object.keys(AARSAG_TEKST) as AfvisAarsag[]).map((a) => (
                  <Button key={a} variant="outline" className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left" onClick={() => (a === "stoej" ? setStoejTrin(true) : fjernMed(a))}>
                    <span>
                      <span className="block font-medium">{AARSAG_TEKST[a]}</span>
                      <span className="block text-xs font-normal text-muted-foreground">{AARSAG_FORKLARING[a]}</span>
                    </span>
                  </Button>
                ))}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setFjernFor(null); setStoejTrin(false); }}>Behold</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
