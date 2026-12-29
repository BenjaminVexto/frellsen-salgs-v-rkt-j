import { afleverTekst } from "@/lib/salesbot/aflevering";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown, Loader2, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fjernKundePaaVej, fjernOplagte, godkendOplagte, hentOplagteEmner, type KundePaaVej, type OplagtEmne } from "@/lib/oplagte-emner.functions";
import { afklarFund } from "@/lib/nyheds-soegning.functions";
import { AfklarDialog, SenesteSoegning, SOEG_KEY, useNyhedssoegning } from "@/components/salesbot/nyheds-soegning";
import { KundeBeskedDialog } from "@/components/salesbot/kunder-paa-vej";
import { EmneKort, KNAP } from "@/components/salesbot/emne-kort";
import { OPLAGTE_KEY } from "@/components/salesbot/soegning-opsaetning";
import { GODKEND_EMNER_KEY } from "@/components/admin-side-menu";
import { STOEJ_AARSAGER, senesteSoegning, type StoejAarsag } from "@/lib/salesbot/soegning";
import { AARSAG_FORKLARING, AARSAG_TEKST, type AfvisAarsag } from "@/lib/salesbot/emner";
import {
  HOLD_SIDE, VIS_TEKST, filtrerKort, holdKort, klarKort, laesGodkendSoeg, naesteSoegningTekst, senereKort, slagsIListen, soegelinje,
  type GodkendSoeg, type Kort, type Uklar, type Vis,
} from "@/lib/salesbot/godkend-visning";

/**
 * "Godkend emner": det daglige. Administratoren tager stilling til emnerne ét kort ad gangen; opsætningen står på
 * "Søgning og regler". Siden er kun visning: lister, styrke og modtager beregnes på serveren, og godkendelse, fjernelse,
 * besked og afklaring bruger de samme funktioner og dialoger som før.
 */

export const Route = createFileRoute("/_authenticated/admin/oplagte-emner")({
  component: GodkendEmnerSide,
  validateSearch: (s: Record<string, unknown>): GodkendSoeg => laesGodkendSoeg(s),
  head: () => ({
    meta: [
      { title: "Godkend emner | Frellsen CRM" },
      { name: "description", content: "Emner med en god grund til at ringe netop nu. Godkend dem, giv sælgeren besked, eller fjern dem med en årsag." },
      { property: "og:title", content: "Godkend emner" },
      { property: "og:description", content: "Emner med en god grund til at ringe netop nu. Godkend dem, giv sælgeren besked, eller fjern dem med en årsag." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const dato = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const ALLE = "alle";
type Status = { tekst: string; liste?: boolean; kort?: string; sprunget?: { navn: string; grund: string }[] };
const med = (s: Set<string>, n: string[]) => new Set([...s, ...n]);
const uden = (s: Set<string>, n: string[]) => new Set([...s].filter((x) => !n.includes(x)));

function GodkendEmnerSide() {
  const auth = useAuth();
  const erAdmin = auth.role === "admin";
  const qc = useQueryClient();
  // Læses igen her: et gammelt link (?fane=kunder) beholder sin rå værdi i adressen, indtil der vælges noget nyt.
  const search = laesGodkendSoeg(Route.useSearch() as Record<string, unknown>);
  const navigate = Route.useNavigate();
  const hent = useServerFn(hentOplagteEmner);
  const godkend = useServerFn(godkendOplagte);
  const fjern = useServerFn(fjernOplagte);
  const fjernKunde = useServerFn(fjernKundePaaVej);
  const afklar = useServerFn(afklarFund);
  const q = useQuery({ queryKey: OPLAGTE_KEY, queryFn: () => hent(), enabled: erAdmin });
  const soeg = useNyhedssoegning(erAdmin);
  const [travl, setTravl] = useState<Set<string>>(new Set());
  const [ude, setUde] = useState<Set<string>>(new Set());
  const [fejl, setFejl] = useState<Record<string, string>>({});
  const [modtager, setModtager] = useState<Record<string, string>>({});
  const [vaelger, setVaelger] = useState(false);
  const [valgt, setValgt] = useState<Set<string>>(new Set());
  const [fjernFor, setFjernFor] = useState<Kort[] | null>(null);
  const [stoejTrin, setStoejTrin] = useState(false);
  const [beskedFor, setBeskedFor] = useState<{ noegle: string; kunde: KundePaaVej } | null>(null);
  const [afklarFor, setAfklarFor] = useState<{ noegle: string; uklar: Uklar } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [visSoegning, setVisSoegning] = useState(false);
  const [holdAntal, setHoldAntal] = useState(HOLD_SIDE);
  const [lagt, setLagt] = useState<{ id: string; navn: string } | null>(null);

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til Godkend emner.</div>;

  const d = q.data;
  const klar = d ? klarKort({ a: d.a, kunder: d.kunder, uklare: soeg.data?.uklare ?? [] }) : [];
  const senere = d ? senereKort(d.senere) : [];
  const hold = d ? holdKort(d.b) : [];
  const fane = search.fane ?? "klar";
  const alle = fane === "senere" ? senere : fane === "hold-oeje" ? hold : klar;
  const slags = slagsIListen(klar);
  const vis: Vis | null = fane === "klar" && slags.length > 1 && search.vis && slags.includes(search.vis) ? search.vis : null;
  const distrikt = search.distrikt ?? ALLE;
  const distrikter = d ? [...new Map([...d.a, ...d.b, ...d.senere].map((e) => [e.distrikt_id, e.distrikt_navn ?? "Uden navn"])).entries()].sort((x, y) => x[1].localeCompare(y[1], "da")) : [];
  const { vist, skjult } = filtrerKort(alle, vis, distrikt === ALLE ? null : distrikt);
  const synlige = fane === "hold-oeje" ? vist.slice(0, holdAntal) : vist;
  const valgteKort = vist.filter((k) => valgt.has(k.noegle) && "emne" in k);
  const godkendbare = valgteKort.filter((k) => k.slags === "oplagt");
  const mangler = godkendbare.filter((k) => "emne" in k && !k.emne.saelger_aktiv && !modtager[k.emne.p]);
  const arbejder = travl.size > 0;
  const linje = soegelinje(soeg.data ? senesteSoegning(soeg.data.log) : null, new Date());
  const soeger = !!d?.hoved_aktiv && !!soeg.data?.agent?.aktiv;

  const saet = (ny: GodkendSoeg) => { setValgt(new Set()); setHoldAntal(HOLD_SIDE); void navigate({ to: ".", search: ny, replace: true }); };
  const opfrisk = () => Promise.all([OPLAGTE_KEY, SOEG_KEY, GODKEND_EMNER_KEY].map((k) => qc.invalidateQueries({ queryKey: [...k] })));
  /** Kører en handling for et eller flere kort. Lykkes den, glider kortet ud, og beskeden bekræfter; fejler den, bliver kortet stående med forklaringen. */
  const udfoer = async (noegler: string[], f: () => Promise<Status | { fejl: string }>, glid = true) => {
    setTravl((s) => med(s, noegler));
    setFejl((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !noegler.includes(k))));
    try {
      const r = await f();
      if ("fejl" in r) { setFejl((m) => ({ ...m, ...Object.fromEntries(noegler.map((n) => [n, r.fejl])) })); return; }
      setStatus(r);
      setValgt((s) => uden(s, noegler));
      if (glid) { setUde((s) => med(s, noegler)); await new Promise((ok) => setTimeout(ok, 300)); }
      await opfrisk();
    } catch (e) {
      setFejl((m) => ({ ...m, ...Object.fromEntries(noegler.map((n) => [n, `Det lykkedes ikke: ${besked(e)}`])) }));
    } finally {
      setTravl((s) => uden(s, noegler));
      setUde((s) => uden(s, noegler));
    }
  };
  const valgtModtager = (e: OplagtEmne) => (e.saelger_aktiv ? null : (modtager[e.p] ?? null));
  const godkendEt = (k: Kort & { emne: OplagtEmne }) => void udfoer([k.noegle], async () => {
    const m = valgtModtager(k.emne);
    const r = await godkend({ data: { emner: [{ p: k.emne.p, modtager: m }] } });
    if (r.godkendt < 1) return { fejl: `Emnet blev ikke godkendt: ${r.sprunget[0]?.grund ?? "det kunne ikke lægges på listen"}.` };
    const hvem = m ? d?.modtagere.find((x) => x.id === m)?.navn : k.emne.saelger_navn;
    setLagt(r.liste);
    return { tekst: `${k.emne.navn} er lagt på ${r.liste?.navn ?? "listen"}${hvem ? ` hos ${hvem}` : ""}.`, liste: true };
  });
  const godkendValgte = () => void udfoer(godkendbare.map((k) => k.noegle), async () => {
    const r = await godkend({ data: { emner: godkendbare.flatMap((k) => ("emne" in k ? [{ p: k.emne.p, modtager: valgtModtager(k.emne) }] : [])) } });
    setLagt(r.liste);
    return { tekst: `${r.godkendt} ${r.godkendt === 1 ? "emne" : "emner"} er lagt på ${r.godkendt === 1 ? (r.liste?.navn ?? "listen") : "sælgernes lister"}.`, liste: r.godkendt > 0, sprunget: r.sprunget };
  }, false);
  const fjernMed = (a: AfvisAarsag, stoej?: StoejAarsag) => {
    const kort = fjernFor ?? [];
    setFjernFor(null); setStoejTrin(false);
    void udfoer(kort.map((k) => k.noegle), async () => {
      const r = await fjern({ data: { p: kort.flatMap((k) => ("emne" in k ? [k.emne.p] : [])), aarsag: a, ...(stoej ? { stoej_aarsag: stoej } : {}) } });
      return { tekst: `${r.fjernet === 1 && kort.length === 1 ? kort[0]?.navn : `${r.fjernet} ${r.fjernet === 1 ? "emne" : "emner"}`} er fjernet (${AARSAG_TEKST[a].toLowerCase()}).` };
    });
  };
  const fjernKort = (k: Kort) => {
    if ("emne" in k) { setFjernFor([k]); return; }
    if (k.slags === "kunde") void udfoer([k.noegle], async () => { await fjernKunde({ data: { signal_id: k.kunde.signal_id } }); return { tekst: `${k.navn} er fjernet fra kunder på vej. Ingen har fået besked.` }; });
    else void udfoer([k.noegle], async () => { await afklar({ data: { id: k.uklar.id, cvr: null } }); return { tekst: `${k.navn} er fjernet.` }; });
  };

  return (
    <div className="mx-auto max-w-[900px] space-y-5 px-4 pb-24 pt-6 md:px-6 md:pb-6">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Godkend emner</h1>
          {d && distrikter.length > 0 && (
            <div className="flex items-center gap-2">
              <Label htmlFor="distrikt" className="text-sm text-muted-foreground">Distrikt</Label>
              <Select value={distrikt} onValueChange={(v) => saet({ ...(search.fane ? { fane: search.fane } : {}), ...(search.vis ? { vis: search.vis } : {}), ...(v !== ALLE ? { distrikt: v } : {}) })}>
                <SelectTrigger id="distrikt" className={`w-[200px] ${KNAP}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALLE}>Alle distrikter</SelectItem>
                  {distrikter.map(([id, navn]) => <SelectItem key={id} value={id}>{navn}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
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
        {visSoegning && soeg.data && <div className="pt-2"><SenesteSoegning d={soeg.data} /></div>}
      </header>

      {d && d.afleveringer.length > 0 && (
        <section aria-labelledby="aflevering-titel" className="space-y-2 border-y py-4 text-sm">
          <h2 id="aflevering-titel" className="font-semibold">{d.aflever_direkte ? "SalesBots afleveringer" : "Det ville SalesBot have afleveret"}</h2>
          <p className="text-muted-foreground">
            {d.aflever_direkte
              ? "Det, SalesBot har afleveret de seneste 14 dage, og det, der venter på dig."
              : "Kontakten \"Aflever direkte til sælgerne\" er slukket, så intet er oprettet eller sendt. Du kan stadig godkende emnerne herunder."}
          </p>
          <ul className="space-y-1.5">
            {d.afleveringer.map((l) => (
              <li key={l.id} className="break-words">
                {afleverTekst(l)}
                {l.tidspunkt ? <span className="text-muted-foreground"> · {l.tidspunkt}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {q.isLoading ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</p>
      ) : q.isError || !d ? (
        <p role="alert" className="py-6 text-sm text-destructive">Emnerne kunne ikke hentes: {besked(q.error)}</p>
      ) : (
        <Tabs value={fane} onValueChange={(v) => saet({ ...(v === "senere" || v === "hold-oeje" ? { fane: v } : {}), ...(search.distrikt ? { distrikt: search.distrikt } : {}) })}>
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            <TabsTrigger value="klar" className={KNAP}>Klar til dig ({klar.length})</TabsTrigger>
            <TabsTrigger value="senere" className={KNAP}>Kommer senere ({senere.length})</TabsTrigger>
            <TabsTrigger value="hold-oeje" className={KNAP}>Hold øje ({hold.length})</TabsTrigger>
          </TabsList>

          <TabsContent value={fane} className="mt-4 space-y-4">
            {fane !== "klar" && (
              <p className="text-sm text-muted-foreground">
                {fane === "senere"
                  ? "Flytninger og byggerier, der ligger mere end 12 måneder ude. De flytter selv til Klar til dig, når der er 12 måneder til."
                  : "Én grund, som ikke er stærk nok alene. Emnerne kan ikke godkendes herfra; nyeste først."}
              </p>
            )}

            {((slags.length > 1 && fane === "klar") || alle.some((k) => "emne" in k)) && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                {fane === "klar" && slags.length > 1 ? (
                  <div role="group" aria-label="Vis" className="flex flex-wrap gap-1.5">
                    {([null, ...slags] as (Vis | null)[]).map((v) => (
                      <Button
                        key={v ?? "alle"} size="sm" variant={vis === v ? "secondary" : "ghost"} aria-pressed={vis === v} className={KNAP}
                        onClick={() => saet({ ...(v ? { vis: v } : {}), ...(search.distrikt ? { distrikt: search.distrikt } : {}) })}
                      >
                        {v ? VIS_TEKST[v] : "Alle"}
                      </Button>
                    ))}
                  </div>
                ) : <span />}
                {vist.some((k) => "emne" in k) && (
                  <Button size="sm" variant="ghost" aria-pressed={vaelger} className={`text-muted-foreground ${KNAP}`} onClick={() => { setVaelger((v) => !v); setValgt(new Set()); }}>
                    {vaelger ? "Færdig med at vælge" : "Vælg flere"}
                  </Button>
                )}
              </div>
            )}

            {status && (
              <div role="status" className="flex items-start gap-3 rounded-lg bg-muted px-4 py-3 text-sm">
                <div className="min-w-0 grow space-y-1">
                  <p>
                    {status.tekst}{" "}
                    {status.liste && (lagt ?? d.liste) && <Link to="/kontaktlister/$id" params={{ id: (lagt ?? d.liste)!.id }} className="text-primary underline underline-offset-2">Åbn {(lagt ?? d.liste)!.navn}</Link>}
                    {status.kort && <Link to="/virksomheder/$id" params={{ id: status.kort }} className="text-primary underline underline-offset-2">Åbn kundekortet</Link>}
                  </p>
                  {!!status.sprunget?.length && (
                    <ul className="list-disc pl-5 text-muted-foreground">
                      {status.sprunget.map((s, i) => <li key={i}>{s.navn}: {s.grund}</li>)}
                    </ul>
                  )}
                </div>
                <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 md:h-8 md:w-8" aria-label="Luk beskeden" onClick={() => setStatus(null)}><X className="h-4 w-4" /></Button>
              </div>
            )}

            {vist.length === 0 ? (
              <p className="py-10 text-center text-muted-foreground">
                {skjult > 0
                  ? "Ingen emner i dette distrikt."
                  : fane === "klar"
                    ? `Intet at tage stilling til lige nu.${soeger ? ` Der søges igen ${naesteSoegningTekst(new Date())}.` : ""}`
                    : fane === "senere" ? "Ingen emner under Kommer senere lige nu." : "Ingen emner at holde øje med lige nu."}
              </p>
            ) : (
              <ul className="space-y-3">
                {synlige.map((k) => (
                  <li key={k.noegle} className={`grid transition-[grid-template-rows,opacity] duration-300 motion-reduce:transition-none ${ude.has(k.noegle) ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]"}`}>
                    <div className="min-h-0 overflow-hidden">
                      <EmneKort
                        kort={k}
                        travl={travl.has(k.noegle)}
                        fejl={fejl[k.noegle]}
                        valgbar={vaelger && "emne" in k}
                        valgt={valgt.has(k.noegle)}
                        onValg={(til) => setValgt((s) => (til ? med(s, [k.noegle]) : uden(s, [k.noegle])))}
                        modtagere={d.modtagere}
                        modtager={"emne" in k ? (modtager[k.emne.p] ?? "") : ""}
                        onModtager={(id) => { if ("emne" in k) setModtager((m) => ({ ...m, [k.emne.p]: id })); }}
                        onGodkend={() => { if ("emne" in k) godkendEt(k); }}
                        onFjern={() => fjernKort(k)}
                        onBesked={() => { if (k.slags === "kunde") setBeskedFor({ noegle: k.noegle, kunde: k.kunde }); }}
                        onVaelgVirksomhed={() => { if (k.slags === "afklares") setAfklarFor({ noegle: k.noegle, uklar: k.uklar }); }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {skjult > 0 && <p className="text-sm text-muted-foreground">{skjult} {skjult === 1 ? "kunde eller fund uden distrikt vises" : "kunder og fund uden distrikt vises"} kun under Alle distrikter.</p>}
            {fane === "hold-oeje" && vist.length > synlige.length && (
              <div className="text-center">
                <Button variant="outline" className={KNAP} onClick={() => setHoldAntal((n) => n + HOLD_SIDE)}>Vis flere ({vist.length - synlige.length} tilbage)</Button>
              </div>
            )}

            {d.uden_kontakt.length > 0 && (
              <Collapsible className="border-t pt-3">
                <h2>
                  <CollapsibleTrigger className={`group flex w-full items-center gap-2 rounded-sm text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${KNAP}`}>
                    <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                    Godkendt, men ikke kontaktet ({d.uden_kontakt.length})
                  </CollapsibleTrigger>
                </h2>
                <CollapsibleContent>
                  <ul className="divide-y text-sm">
                    {d.uden_kontakt.map((e) => (
                      <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-2">
                        <span className="min-w-0 break-words">
                          {e.company_id ? <Link to="/virksomheder/$id" params={{ id: e.company_id }} className="text-primary underline-offset-2 hover:underline">{e.navn}</Link> : e.navn}
                          <span className="text-muted-foreground"> · {e.modtager ?? "ingen modtager"} · godkendt {dato(e.godkendt_at)}</span>
                        </span>
                        <Badge variant={e.overskredet ? "destructive" : "outline"} className="shrink-0">{e.overskredet ? "Frist overskredet" : "5 arbejdsdage"}</Badge>
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}

            {vaelger && valgteKort.length > 0 && (
              <div role="region" aria-label="Valgte emner" className="sticky bottom-[68px] z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 shadow-lg md:bottom-4">
                {fane === "klar" && (
                  <Button className={KNAP} disabled={arbejder || godkendbare.length === 0 || mangler.length > 0} onClick={godkendValgte}>
                    {arbejder && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Godkend valgte ({godkendbare.length})
                  </Button>
                )}
                <Button variant="outline" className={KNAP} disabled={arbejder} onClick={() => setFjernFor(valgteKort)}>Fjern valgte ({valgteKort.length})</Button>
                {mangler.length > 0 && <p className="min-w-0 text-sm text-muted-foreground">Vælg en modtager for {mangler.length === 1 ? mangler[0]?.navn : `${mangler.length} emner`}, før du godkender.</p>}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={fjernFor !== null} onOpenChange={(o) => { if (!o) { setFjernFor(null); setStoejTrin(false); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fjern {fjernFor?.length === 1 ? fjernFor[0]?.navn : `${fjernFor?.length ?? 0} emner`}</DialogTitle>
            <DialogDescription>{stoejTrin ? "Hvad var forkert? Svaret bruges til at undgå lignende fund i de næste søgninger." : "Vælg en årsag."}</DialogDescription>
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

      {beskedFor && d && (
        <KundeBeskedDialog
          kunde={beskedFor.kunde} modtagere={d.modtagere} onLuk={() => setBeskedFor(null)}
          onSendt={(r) => { const n = beskedFor.noegle; setBeskedFor(null); void udfoer([n], async () => ({ tekst: `Beskeden er sendt til ${r.modtager_navn}, og opfølgningen står på kundekortet.`, kort: r.company_id })); }}
        />
      )}
      {afklarFor && (
        <AfklarDialog
          u={{ ...afklarFor.uklar, proevet: afklarFor.uklar.proevet ?? [] }} onLuk={() => setAfklarFor(null)}
          onFaerdig={(tekst) => { const n = afklarFor.noegle; const navn = afklarFor.uklar.navn; setAfklarFor(null); void udfoer([n], async () => ({ tekst: `${navn}: ${tekst.charAt(0).toLowerCase()}${tekst.slice(1)}.` })); }}
        />
      )}
    </div>
  );
}
