import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { gemSalesbotAgent, gemSalesbotIndstillinger, gemSalesbotModelpris, gemSalesbotProfil, hentSalesbot, opdaterSalesbotModeller } from "@/lib/salesbot.functions";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MODEL_STATUS_TEKST, agentModelStatus, findModel, laesTal, modelOverskriftFra, prisFejl, prisTal, type ModelValg } from "@/lib/salesbot-modeller";
import { INDGANG_TEKST, JOB_STATUS_TEKST, SIKKERHED_NAVN, type JobStatus } from "@/lib/salesbot/typer";

export const Route = createFileRoute("/_authenticated/admin/salesbot")({
  component: SalesbotSide,
  head: () => ({
    meta: [
      { title: "Agenter og forbrug | Frellsen CRM" },
      { name: "description", content: "Tænd og sluk SalesBot, sæt månedsloft og redigér agenternes instrukser og profilen." },
      { property: "og:title", content: "Agenter og forbrug" },
      { property: "og:description", content: "Tænd og sluk SalesBot, sæt månedsloft og redigér agenternes instrukser og profilen." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const usd = (v: number) => `${v.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;
const KEY = ["salesbot-admin"];
const MODELLER_ID = "modeller-og-priser";
type Data = Awaited<ReturnType<typeof hentSalesbot>>;
type AgentRaekke = Data["agenter"][number];

const PROFILFELTER: { felt: keyof NonNullable<Data["profil"]>; label: string }[] = [
  { felt: "firma", label: "Firma" },
  { felt: "maalgruppe", label: "Målgruppe" },
  { felt: "roller", label: "Roller" },
  { felt: "budskaber", label: "Budskaber" },
  { felt: "maa_ikke_loves", label: "Må ikke loves" },
  { felt: "tone", label: "Tone" },
  { felt: "naeste_skridt", label: "Næste skridt" },
  { felt: "afsender", label: "Afsender" },
];

function SalesbotSide() {
  const auth = useAuth();
  const hent = useServerFn(hentSalesbot);
  const erAdmin = auth.role === "admin";
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => hent(),
    enabled: erAdmin,
    refetchInterval: (s) => ((s.state.data?.i_koe ?? 0) > 0 ? 5000 : false),
  });
  const [modellerAabne, setModellerAabne] = useState(false);
  // Fra advarslen på en agent: fold "Modeller og priser" ud, rul derned og flyt fokus dertil.
  const visModeller = () => {
    setModellerAabne(true);
    requestAnimationFrame(() => {
      const el = document.getElementById(MODELLER_ID);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      el?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    });
  };

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til SalesBot.</div>;

  return (
    <div className="px-4 md:px-6 py-6 max-w-[1100px] mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Agenter og forbrug</h1>
        <p className="text-sm text-muted-foreground">Finder kontaktpersoner og skriver oplæg til egne emner. SalesBot sender aldrig mail eller sms og kontakter ingen.</p>
      </div>
      {q.isLoading ? (
        <Card className="p-6 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</Card>
      ) : q.isError || !q.data ? (
        <Card className="p-6 text-sm text-destructive">SalesBot kunne ikke hentes: {q.error instanceof Error ? q.error.message : "ukendt fejl"}</Card>
      ) : (
        <>
          <Hovedkort d={q.data} />
          <Card className="p-4">
            <h2 className="font-semibold mb-3">Agenter</h2>
            <div className="space-y-3">
              {q.data.agenter.map((a) => a.kode_agent
                ? <KodeAgentKort key={a.kode} a={a} />
                : <AgentKort key={a.kode} a={a} modeller={q.data.modeller} visModeller={visModeller} />)}
            </div>
          </Card>
          <Logkort d={q.data} />
          <ProfilKort d={q.data} />
          <ModelKort m={q.data.modeller} aaben={modellerAabne} setAaben={setModellerAabne} />
        </>
      )}
    </div>
  );
}

function useGem<T>(fn: (i: { data: T }) => Promise<unknown>) {
  const qc = useQueryClient();
  const [gemmer, setGemmer] = useState(false);
  const gem = async (data: T, ok?: string) => {
    setGemmer(true);
    try {
      await fn({ data });
      if (ok) toast.success(ok);
      await qc.invalidateQueries({ queryKey: KEY });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme");
      return false;
    } finally {
      setGemmer(false);
    }
  };
  return { gem, gemmer };
}

function Hovedkort({ d }: { d: Data }) {
  const { gem, gemmer } = useGem(useServerFn(gemSalesbotIndstillinger));
  const i = d.indstillinger;
  const [loft, setLoft] = useState(String(i.maanedsloft_usd));
  const [kvote, setKvote] = useState(String(i.max_emner_pr_doegn));
  const [mdr, setMdr] = useState(String(i.handl_maaneder));
  useEffect(() => { setLoft(String(i.maanedsloft_usd)); setKvote(String(i.max_emner_pr_doegn)); setMdr(String(i.handl_maaneder)); }, [i.maanedsloft_usd, i.max_emner_pr_doegn, i.handl_maaneder]);
  const loftTal = Number(loft.replace(",", "."));
  const kvoteTal = Number(kvote);
  const mdrTal = Number(mdr);
  const gyldig = Number.isFinite(loftTal) && loftTal >= 0 && Number.isInteger(kvoteTal) && kvoteTal >= 0 && Number.isInteger(mdrTal) && mdrTal >= 1 && mdrTal <= 24;
  const aendret = loftTal !== i.maanedsloft_usd || kvoteTal !== i.max_emner_pr_doegn || mdrTal !== i.handl_maaneder;
  const pct = i.maanedsloft_usd > 0 ? Math.min(100, Math.round((d.forbrug_usd / i.maanedsloft_usd) * 100)) : 100;

  return (
    <Card className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-semibold">Hovedafbryder</h2>
            <Badge variant={i.aktiv ? "default" : "secondary"}>{i.aktiv ? "Tændt" : "Slukket"}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {i.aktiv ? "SalesBot kører de job, der bestilles på egne lister." : "Når SalesBot er slukket, foretages ingen kald, og der kan ikke bestilles job."}
          </p>
        </div>
        <Switch
          aria-label="Tænd eller sluk SalesBot"
          checked={i.aktiv}
          disabled={gemmer}
          onCheckedChange={(v) => void gem({ aktiv: v }, v ? "SalesBot er tændt" : "SalesBot er slukket")}
        />
      </div>
      {i.stop_aarsag && <p className="text-sm text-destructive">{i.stop_aarsag}. SalesBot er slukket, indtil den tændes igen.</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-semibold">Aflever direkte til sælgerne</h2>
            <Badge variant={i.aflever_direkte ? "default" : "secondary"}>{i.aflever_direkte ? "Tændt" : "Slukket"}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {i.aflever_direkte
              ? "Efter nattens søgning og kontrol lægges nye emner på listen hos sælgeren i distriktet, og KAM eller kontoens sælger får opgaven om kunder, der flytter. Ingen kunde eller emne bliver kontaktet."
              : "Slukket: hele forløbet køres til og med beslutningen, men intet oprettes, lægges på lister eller sendes. Resultatet vises som \"Ville være sendt til …\" på Overblik."}
          </p>
        </div>
        <Switch
          aria-label="Aflever direkte til sælgerne"
          checked={i.aflever_direkte}
          disabled={gemmer}
          onCheckedChange={(v) => void gem({ aflever_direkte: v }, v ? "Emner afleveres nu direkte til sælgerne" : "Emner afleveres ikke længere direkte")}
        />
      </div>
      {!d.noegle_findes && <p className="text-sm text-destructive">API-nøglen mangler. SalesBot kan ikke foretage kald.</p>}

      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span>Forbrug denne måned</span>
          <span className="font-medium tabular-nums">{usd(d.forbrug_usd)} af {usd(i.maanedsloft_usd)}</span>
        </div>
        <Progress value={pct} className="h-2 mt-1" />
        <p className="mt-1 text-xs text-muted-foreground">
          {d.emner_i_dag} af {i.max_emner_pr_doegn} emner brugt i dag · {d.i_koe} job i kø eller i gang
          {i.liste_navn ? <> · Liste: {i.liste_id ? <Link to="/kontaktlister/$id" params={{ id: i.liste_id }} className="text-primary hover:underline">{i.liste_navn}</Link> : i.liste_navn}</> : null}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="sb-loft" className="text-xs">Månedsloft (USD)</Label>
          <Input id="sb-loft" inputMode="decimal" className="w-[140px]" value={loft} onChange={(e) => setLoft(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="sb-kvote" className="text-xs">Højst emner pr. døgn</Label>
          <Input id="sb-kvote" inputMode="numeric" className="w-[140px]" value={kvote} onChange={(e) => setKvote(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="sb-mdr" className="text-xs">Handl, når indflytning er inden for (måneder)</Label>
          <Input id="sb-mdr" inputMode="numeric" className="w-[140px]" value={mdr} onChange={(e) => setMdr(e.target.value)} />
        </div>
        <Button size="sm" disabled={!gyldig || !aendret || gemmer} onClick={() => void gem({ maanedsloft_usd: loftTal, max_emner_pr_doegn: kvoteTal, handl_maaneder: mdrTal }, "Grænserne er gemt")}>
          Gem grænser
        </Button>
      </div>
    </Card>
  );
}

/** Agent 1A er et filter i ren kode: ingen model, ingen kald og ingen afbryder. Det kører sammen med 1B. */
function KodeAgentKort({ a }: { a: AgentRaekke }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border p-3">
      <div className="min-w-0">
        <span className="block truncate text-sm font-medium">Agent {a.kode} · {a.navn}</span>
        <span className="block text-xs text-muted-foreground">
          Ren kode: ingen kald til Claude, 0 USD. Afgør, hvem der er relevant.{" "}
          <Link to="/admin/oplagte-emner" className="text-primary underline underline-offset-2">Overblik</Link>
        </span>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">Filter, kører sammen med 1B</span>
    </div>
  );
}

function AgentKort({ a, modeller, visModeller }: { a: AgentRaekke; modeller: Data["modeller"]; visModeller: () => void }) {
  const { gem, gemmer } = useGem(useServerFn(gemSalesbotAgent));
  const [f, setF] = useState({ model: a.model, soeg: String(a.max_soegninger), hent: String(a.max_hentninger), tokens: String(a.max_tokens), nat: String(a.max_soegninger_nat), instruks: a.instruks });
  useEffect(() => {
    setF({ model: a.model, soeg: String(a.max_soegninger), hent: String(a.max_hentninger), tokens: String(a.max_tokens), nat: String(a.max_soegninger_nat), instruks: a.instruks });
  }, [a.model, a.max_soegninger, a.max_hentninger, a.max_tokens, a.max_soegninger_nat, a.instruks]);
  const tal = { soeg: Number(f.soeg), hent: Number(f.hent), tokens: Number(f.tokens), nat: Number(f.nat) };
  // Agent 1B søger pr. distrikt: "Højst søgninger" gælder hvert kald, og der er et loft for hele natten.
  const erSoeger = a.kode === "1B";
  const valgt = findModel(modeller.klar, f.model);
  // Status for den gemte model. Modellen skiftes aldrig automatisk – admin vælger selv en ny.
  const gemtStatus = agentModelStatus(modeller, a.model);
  const status = agentModelStatus(modeller, f.model);
  const gyldig =
    status === "ok" &&
    Number.isInteger(tal.soeg) && tal.soeg >= 0 && tal.soeg <= 20 &&
    Number.isInteger(tal.hent) && tal.hent >= 0 && tal.hent <= 20 &&
    Number.isInteger(tal.tokens) && tal.tokens >= 100 && tal.tokens <= 16000 &&
    Number.isInteger(tal.nat) && tal.nat >= 0 && tal.nat <= 100;
  const aendret = tal.nat !== a.max_soegninger_nat || f.model.trim() !== a.model || tal.soeg !== a.max_soegninger || tal.hent !== a.max_hentninger || tal.tokens !== a.max_tokens || f.instruks !== a.instruks;

  return (
    <Collapsible className="rounded-md border">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3">
        <div className="min-w-0">
          <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 text-left">
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">Agent {a.kode} · {a.navn}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {a.bygget ? `${modelOverskriftFra(modeller, a.model)} · ${a.max_soegninger} søgninger · ${a.max_hentninger} hentninger` : "Ikke bygget endnu"}
              </span>
            </span>
          </CollapsibleTrigger>
          {a.bygget && gemtStatus !== "ok" && (
            <p role="alert" className="ml-6 mt-1 text-xs font-medium text-destructive">
              {MODEL_STATUS_TEKST[gemtStatus]}{" "}
              <button type="button" className="underline underline-offset-2 font-normal" onClick={visModeller}>Se modeller og priser</button>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-muted-foreground">{a.bygget ? (a.aktiv ? "Tændt" : "Slukket") : "Ikke bygget endnu"}</span>
          <Switch
            aria-label={`Tænd eller sluk agent ${a.kode}`}
            checked={a.aktiv}
            disabled={!a.bygget || gemmer}
            onCheckedChange={(v) => void gem({ kode: a.kode as "2", aktiv: v }, `Agent ${a.kode} er ${v ? "tændt" : "slukket"}`)}
          />
        </div>
      </div>
      <CollapsibleContent className="border-t p-3 space-y-3">
        <div className="flex flex-wrap gap-3">
          <div>
            <Label htmlFor={`m-${a.kode}`} className="text-xs">Model</Label>
            <Select value={valgt ? valgt.id : ""} onValueChange={(v) => setF({ ...f, model: v })}>
              <SelectTrigger id={`m-${a.kode}`} className="w-[min(100%,380px)] min-w-[240px]" aria-invalid={!valgt} aria-describedby={`mh-${a.kode}`}>
                <SelectValue placeholder={modelOverskriftFra(modeller, f.model)} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>Klar til brug</SelectLabel>
                  {modeller.klar.map((m) => (
                    <SelectItem key={m.id} value={m.id}>{m.tekst}</SelectItem>
                  ))}
                </SelectGroup>
                {modeller.manglerPris.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Mangler pris</SelectLabel>
                    {modeller.manglerPris.map((m) => (
                      <SelectItem key={m.id} value={m.id} disabled>{m.navn}</SelectItem>
                    ))}
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
            <div id={`mh-${a.kode}`} className="mt-1 max-w-[380px] text-xs text-muted-foreground">
              <p>{valgt ? valgt.id : f.model.trim()}</p>
              {status !== "ok" && <p role="alert" className="text-destructive">{MODEL_STATUS_TEKST[status]}</p>}
              {valgt?.hjaelp && <p>{valgt.hjaelp}</p>}
            </div>
          </div>
          <div>
            <Label htmlFor={`s-${a.kode}`} className="text-xs">{erSoeger ? "Højst søgninger pr. distrikt" : "Højst søgninger"}</Label>
            <Input id={`s-${a.kode}`} inputMode="numeric" className="w-[120px]" value={f.soeg} onChange={(e) => setF({ ...f, soeg: e.target.value })} />
          </div>
          {erSoeger && (
            <div>
              <Label htmlFor={`n-${a.kode}`} className="text-xs">Højst søgninger pr. nat</Label>
              <Input id={`n-${a.kode}`} inputMode="numeric" className="w-[120px]" value={f.nat} onChange={(e) => setF({ ...f, nat: e.target.value })} />
            </div>
          )}
          <div>
            <Label htmlFor={`h-${a.kode}`} className="text-xs">Højst hentninger</Label>
            <Input id={`h-${a.kode}`} inputMode="numeric" className="w-[120px]" value={f.hent} onChange={(e) => setF({ ...f, hent: e.target.value })} />
          </div>
          <div>
            <Label htmlFor={`t-${a.kode}`} className="text-xs">Højst tokens i svar</Label>
            <Input id={`t-${a.kode}`} inputMode="numeric" className="w-[120px]" value={f.tokens} onChange={(e) => setF({ ...f, tokens: e.target.value })} />
          </div>
        </div>
        <div>
          <Label htmlFor={`i-${a.kode}`} className="text-xs">Instruks</Label>
          <Textarea id={`i-${a.kode}`} rows={a.instruks ? 12 : 4} value={f.instruks} onChange={(e) => setF({ ...f, instruks: e.target.value })} />
          <p className="mt-1 text-xs text-muted-foreground">
            Den tidligere instruks gemmes, hver gang du ændrer den.
            {erSoeger && <> Søgeområder, "Søg nu" og loggen findes under <Link to="/admin/salesbot-soegning" className="text-primary underline underline-offset-2">Søgning og regler</Link>.</>}
          </p>
        </div>
        <Button
          size="sm"
          disabled={!gyldig || !aendret || gemmer}
          onClick={() => void gem({ kode: a.kode as "2", model: f.model.trim(), max_soegninger: tal.soeg, max_hentninger: tal.hent, max_tokens: tal.tokens, ...(erSoeger ? { max_soegninger_nat: tal.nat } : {}), instruks: f.instruks }, `Agent ${a.kode} er gemt`)}
        >
          Gem agent {a.kode}
        </Button>
      </CollapsibleContent>
    </Collapsible>
  );
}

const tid = (iso: string | null) => (iso ? new Date(iso).toLocaleString("da-DK", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null);
const PRISSIDE = "https://platform.claude.com/docs/en/about-claude/pricing";

type PrisMaal = { id: string; navn: string; priser: ModelValg["priser"] | null };

function ModelKort({ m, aaben, setAaben }: { m: Data["modeller"]; aaben: boolean; setAaben: (v: boolean) => void }) {
  const hentIgen = useServerFn(opdaterSalesbotModeller);
  const qc = useQueryClient();
  const [gemmer, setGemmer] = useState(false);
  const [maal, setMaal] = useState<PrisMaal | null>(null);
  const opdater = async () => {
    setGemmer(true);
    try {
      const r = await hentIgen();
      await qc.invalidateQueries({ queryKey: KEY });
      if (r.besked) toast.error(r.besked);
      else toast.success("Listen over modeller er opdateret");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Listen over modeller kunne ikke opdateres");
    } finally {
      setGemmer(false);
    }
  };
  const medPris = (v: ModelValg, udgaaet: boolean) => (
    <li key={v.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2 border-t">
      <span className="min-w-0">
        <span className="block text-sm">{v.navn}{udgaaet && <span className="text-destructive"> · findes ikke længere hos Claude</span>}</span>
        <span className="block text-xs text-muted-foreground break-all">{v.id}</span>
        <span className="block text-xs text-muted-foreground">
          {v.pris}{v.priser.max_prompt_tokens ? ` · gælder op til ${v.priser.max_prompt_tokens.toLocaleString("da-DK")} tokens` : ""} · {v.aendret ? `pris ændret ${tid(v.aendret)}` : "ændringsdato ikke registreret"}
        </span>
      </span>
      <Button size="sm" variant="outline" onClick={() => setMaal({ id: v.id, navn: v.navn, priser: v.priser })}>Ret pris</Button>
    </li>
  );
  return (
    <Card id={MODELLER_ID} className="p-4 scroll-mt-4">
     <Collapsible open={aaben} onOpenChange={setAaben}>
      <Foldehoved
        titel="Modeller og priser"
        kort={`${m.klar.length} klar til brug · ${m.manglerPris.length} mangler pris${m.udgaaede.length ? ` · ${m.udgaaede.length} findes ikke længere` : ""}`}
      />
      <CollapsibleContent className="pt-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">
            {m.kendt ? `Modellerne er hentet fra Claude ${tid(m.hentet) ?? ""}.` : "Viser modellerne med pris."} Priserne indtaster du selv – de hentes ikke fra Claude.
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={gemmer} onClick={() => void opdater()}>
          {gemmer ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Opdatér modeller
        </Button>
      </div>
      {m.besked && <p role="status" className="mt-2 text-sm text-destructive">{m.besked} Modellerne med pris vises som før, og SalesBot er ikke slukket.</p>}
      <h3 className="mt-4 text-xs font-medium text-muted-foreground">Klar til brug</h3>
      <ul>
        {m.klar.map((v) => medPris(v, false))}
        {m.udgaaede.map((v) => medPris(v, true))}
        {m.klar.length + m.udgaaede.length === 0 && <li className="py-2 border-t text-sm text-muted-foreground">Ingen modeller har en pris endnu.</li>}
      </ul>
      {m.manglerPris.length > 0 && (
        <Collapsible className="mt-4">
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
            Mangler pris ({m.manglerPris.length})
          </CollapsibleTrigger>
          <CollapsibleContent>
          <ul className="mt-2">
            {m.manglerPris.map((v) => (
              <li key={v.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2 border-t">
                <span className="min-w-0">
                  <span className="block text-sm">{v.navn}</span>
                  <span className="block text-xs text-muted-foreground break-all">{v.id}</span>
                </span>
                <Button size="sm" variant="outline" onClick={() => setMaal({ id: v.id, navn: v.navn, priser: null })}>Tilføj pris</Button>
              </li>
            ))}
          </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      </CollapsibleContent>
     </Collapsible>
      {maal && <PrisDialog key={maal.id} maal={maal} luk={() => setMaal(null)} />}
    </Card>
  );
}

const PRISFELTER = [
  { felt: "input_usd", label: "Input" },
  { felt: "output_usd", label: "Output" },
  { felt: "cache_read_usd", label: "Cache-læsning" },
  { felt: "cache_write_usd", label: "Cache-skrivning" },
] as const;

function PrisDialog({ maal, luk }: { maal: PrisMaal; luk: () => void }) {
  const { gem, gemmer } = useGem(useServerFn(gemSalesbotModelpris));
  const start = (v: number | null | undefined, forslag = "") => (v != null ? prisTal(v) : forslag);
  const p = maal.priser;
  const [f, setF] = useState({
    input_usd: start(p?.input_usd), output_usd: start(p?.output_usd), cache_read_usd: start(p?.cache_read_usd), cache_write_usd: start(p?.cache_write_usd),
    // Forslag til pris pr. søgning; alle andre priser skal indtastes.
    soegning_usd: start(p?.soegning_usd, p ? "" : "0,01"),
    max_prompt_tokens: p?.max_prompt_tokens ? String(p.max_prompt_tokens) : "",
  });
  const graenseTom = f.max_prompt_tokens.trim() === "";
  const tal = {
    input_usd: laesTal(f.input_usd), output_usd: laesTal(f.output_usd), cache_read_usd: laesTal(f.cache_read_usd), cache_write_usd: laesTal(f.cache_write_usd),
    soegning_usd: laesTal(f.soegning_usd), max_prompt_tokens: graenseTom ? null : (laesTal(f.max_prompt_tokens) ?? Number.NaN),
  };
  const fejl = prisFejl(tal);
  const felt = (k: keyof typeof f, label: string, hjaelp?: string) => (
    <div>
      <Label htmlFor={`pris-${k}`} className="text-xs">{label}</Label>
      <Input id={`pris-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      {hjaelp && <p className="mt-1 text-xs text-muted-foreground">{hjaelp}</p>}
    </div>
  );
  const gemPris = async () => {
    if (fejl) return;
    const ok = await gem(
      { model: maal.id, input_usd: tal.input_usd!, output_usd: tal.output_usd!, cache_read_usd: tal.cache_read_usd!, cache_write_usd: tal.cache_write_usd!, soegning_usd: tal.soegning_usd!, max_prompt_tokens: tal.max_prompt_tokens },
      `Prisen på ${maal.navn} er gemt`,
    );
    if (ok) luk();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && luk()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p ? "Ret pris" : "Tilføj pris"} · {maal.navn}</DialogTitle>
          <DialogDescription>
            USD pr. mio. tokens. Find priserne på{" "}
            <a href={PRISSIDE} target="_blank" rel="noreferrer" className="underline">Claudes prisside</a>. <span className="break-all">{maal.id}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {PRISFELTER.map((x) => <div key={x.felt}>{felt(x.felt, x.label)}</div>)}
          {felt("soegning_usd", "Pris pr. søgning (USD)")}
          {felt("max_prompt_tokens", "Tokengrænse for prisen (valgfri)", "Udfyld kun, hvis prisen kun gælder op til et antal tokens pr. kald.")}
        </div>
        {fejl && <p role="alert" className="text-sm text-destructive">{fejl}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={luk}>Annullér</Button>
          <Button disabled={!!fejl || gemmer} onClick={() => void gemPris()}>Gem pris</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Overskrift for et foldet afsnit: en rigtig knap, så det kan betjenes med Tab, Enter og mellemrum. */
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

function ProfilKort({ d }: { d: Data }) {
  const { gem, gemmer } = useGem(useServerFn(gemSalesbotProfil));
  const tom = { firma: "", maalgruppe: "", roller: "", budskaber: "", maa_ikke_loves: "", tone: "", naeste_skridt: "", afsender: "" };
  const fra = d.profil ? { ...tom, ...Object.fromEntries(PROFILFELTER.map((p) => [p.felt, d.profil![p.felt]])) } : tom;
  const [f, setF] = useState(fra);
  const noegle = JSON.stringify(fra);
  useEffect(() => { setF(JSON.parse(noegle)); }, [noegle]);
  const aendret = JSON.stringify(f) !== noegle;
  return (
    <Card className="p-4">
     <Collapsible>
      <Foldehoved titel="Profil" kort={(d.profil?.firma ?? "").split("\n")[0]?.trim() || "Ingen profil endnu"} />
      <CollapsibleContent className="pt-3 space-y-3">
      <p className="text-sm text-muted-foreground">Profilen sendes med til alle agenter.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {PROFILFELTER.map((p) => (
          <div key={p.felt}>
            <Label htmlFor={`p-${p.felt}`} className="text-xs">{p.label}</Label>
            <Textarea id={`p-${p.felt}`} rows={3} value={f[p.felt as keyof typeof tom]} onChange={(e) => setF({ ...f, [p.felt]: e.target.value })} />
          </div>
        ))}
      </div>
      <Button size="sm" disabled={!aendret || gemmer} onClick={() => void gem(f, "Profilen er gemt")}>Gem profil</Button>
      </CollapsibleContent>
     </Collapsible>
    </Card>
  );
}

type Logjob = Data["log"][number];

function Logkort({ d }: { d: Data }) {
  const [aaben, setAaben] = useState<string | null>(null);
  return (
    <Card className="p-4">
      <h2 className="font-semibold mb-1">Seneste 50 job</h2>
      <p className="text-sm text-muted-foreground mb-3">Klik på et job for at se hele resultatet.</p>
      {d.log.length === 0 ? (
        <p className="text-sm text-muted-foreground">Der er ikke kørt nogen job endnu.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tidspunkt</TableHead>
                <TableHead>Virksomhed</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Pris</TableHead>
                <TableHead>Fejl / resultat</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.log.map((j) => {
                const erAaben = aaben === j.id;
                return (
                  <Fragment key={j.id}>
                    <TableRow className="cursor-pointer" onClick={() => setAaben(erAaben ? null : j.id)}>
                      <TableCell className="whitespace-nowrap text-sm">
                        <button
                          type="button"
                          aria-expanded={erAaben}
                          aria-label={`${erAaben ? "Skjul" : "Vis"} resultatet for ${j.virksomhed ?? "jobbet"}`}
                          className="inline-flex items-center gap-1 rounded-sm text-left hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                          onClick={(e) => { e.stopPropagation(); setAaben(erAaben ? null : j.id); }}
                        >
                          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${erAaben ? "rotate-180" : ""}`} />
                          {new Date(j.oprettet_at).toLocaleString("da-DK", { dateStyle: "short", timeStyle: "short" })}
                        </button>
                      </TableCell>
                      <TableCell className="text-sm">
                        {j.company_id ? (
                          <Link to="/virksomheder/$id" params={{ id: j.company_id }} className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{j.virksomhed ?? "Ukendt"}</Link>
                        ) : (j.virksomhed ?? "—")}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        {j.agent_kode}
                        {j.proeve && <Badge variant="outline" className="ml-2">Prøve</Badge>}
                      </TableCell>
                      <TableCell className="text-sm">{JOB_STATUS_TEKST[j.status as JobStatus] ?? j.status}</TableCell>
                      <TableCell className="text-right text-sm tabular-nums whitespace-nowrap">{usd(j.pris_usd)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground max-w-[340px]">
                        <span className="line-clamp-2 break-words">{j.fejltekst ?? j.resultat_tekst}</span>
                      </TableCell>
                    </TableRow>
                    {erAaben && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={6} className="bg-muted/40 whitespace-normal">
                          <Jobdetaljer j={j} />
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

function Felt({ navn, children }: { navn: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{navn}</div>
      <div className="text-sm break-words">{children || "—"}</div>
    </div>
  );
}

const Kilde = ({ url }: { url: string | null }) =>
  url ? <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline break-all">{url}</a> : null;

/** Hele det gemte resultat for ét job. */
function Jobdetaljer({ j }: { j: Logjob }) {
  const r = j.detaljer;
  const tal = (v: number) => v.toLocaleString("da-DK");
  const fundet = r?.navn ? [r.navn, r.titel].filter(Boolean).join(", ") : null;
  return (
    <div className="space-y-3 py-1">
      {j.fejltekst && <p className="text-sm text-destructive">{j.fejltekst}</p>}
      {j.agent_kode === "2" && r && (
        <>
          {r.proeve && (
            <div className="grid gap-3 sm:grid-cols-2 rounded-md border bg-background p-3">
              <Felt navn="Prøve: fundet af SalesBot">{fundet ?? "Ingen kontaktperson fundet"}</Felt>
              <Felt navn="Kendt primær kontakt">
                {r.kendt?.navn ? [r.kendt.navn, r.kendt.titel, r.kendt.telefon, r.kendt.mail].filter(Boolean).join(" · ") : "Ingen primær kontakt"}
              </Felt>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Felt navn="Kontakt">{r.navn}</Felt>
            <Felt navn="Titel">{r.titel}</Felt>
            <Felt navn="Telefon">{r.telefon}</Felt>
            <Felt navn="Mail">{r.mail}</Felt>
            <Felt navn="Sikkerhed">
              {r.sikkerhed ? `${SIKKERHED_NAVN[r.sikkerhed] ?? r.sikkerhed}${r.indgang && r.navn ? ` · ${INDGANG_TEKST}` : ""}` : null}
            </Felt>
            <Felt navn="Kilde">
              {r.kilde_url ? <><Kilde url={r.kilde_url} />{r.kilde_dato ? ` (${r.kilde_dato})` : ""}</> : null}
            </Felt>
            <Felt navn="Oplysning">
              {r.oplysning ? (
                <>
                  {r.oplysning}
                  {r.oplysning_dato ? ` (${r.oplysning_dato})` : ""}
                  {r.oplysning_url && <span className="block"><Kilde url={r.oplysning_url} /></span>}
                </>
              ) : null}
            </Felt>
            <Felt navn="Advarsel">{r.advarsel}</Felt>
            <Felt navn="Hjemmeside">
              {r.hjemmeside ? `${r.hjemmeside}${r.hjemmeside_gemt ? " · gemt på virksomheden" : r.hjemmeside_bekraeftet ? " · bekræftet" : " · ikke bekræftet"}` : null}
            </Felt>
          </div>
          {r.bemaerkning && <p className="text-sm text-muted-foreground">{r.bemaerkning}</p>}
        </>
      )}
      {j.agent_kode === "3" && r?.oplaeg && <pre className="whitespace-pre-wrap break-words font-sans text-sm">{r.oplaeg}</pre>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 border-t pt-3">
        <Felt navn="Model">{j.model}</Felt>
        <Felt navn="Tokens (ind / ud)">{`${tal(j.input_tokens)} / ${tal(j.output_tokens)}`}</Felt>
        <Felt navn="Søgninger">{`${tal(j.soegninger)}${r?.runder ? ` · ${r.runder} ${r.runder === 1 ? "runde" : "runder"}` : ""}`}</Felt>
        <Felt navn="Pris">{usd(j.pris_usd)}</Felt>
      </div>
    </div>
  );
}
