import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { afklarFund, gemKildegruppe, gemSoegeemne, gemSoegeomraade, hentNyhedssoegning, sletSoegning, startNyhedssoegning } from "@/lib/nyheds-soegning.functions";
import { SAMMENLIGN_MODELLER } from "@/lib/salesbot/typer";
import { FUND_TYPE_TEKST, KOERSEL_TEKST, SOEG_FRAFALD_TEKST, TILSTAND_TEKST, distriktTilstandTekst, erFundType, frafaldLinje, fundUdfaldTekst, senesteSoegning, type DistriktLog, type FundLog, type KoerselLog } from "@/lib/salesbot/soegning";
import { danskDato } from "@/lib/salesbot/emner";
import { GODKEND_EMNER_KEY } from "@/components/admin-side-menu";

/** Agent 1B på siden Oplagte emner: "Skal afklares", knapperne "Søg nu" og "Sammenlign modeller", loggen og søgeområderne. Kun administrator. */

export const SOEG_KEY = ["nyhedssoegning"];
type Data = Awaited<ReturnType<typeof hentNyhedssoegning>>;
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const usd = (n: number) => `${n.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} USD`;
const dag = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const tid = (v: string) => new Date(v).toLocaleString("da-DK", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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

function useKoer(opdater: readonly (readonly string[])[]) {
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

/** Fund, koden ikke kunne koble til præcis én virksomhed. Administratoren vælger – koden gætter aldrig. */
export function SkalAfklares({ d, listeKey }: { d: Data; listeKey: readonly string[] }) {
  const afklar = useServerFn(afklarFund);
  const { travl, koer } = useKoer([SOEG_KEY, listeKey]);
  const [cvr, setCvr] = useState<Record<string, string>>({});
  if (!d.uklare.length) return null;
  const vaelg = (id: string, nr: string | null) =>
    void koer(async () => {
      const r = await afklar({ data: { id, cvr: nr } });
      return r.udfald === "koblet" ? "Fundet er koblet til virksomheden" : r.udfald === "fjernet" ? "Fundet er fjernet" : `Fundet faldt fra: ${SOEG_FRAFALD_TEKST[r.grund ?? ""] ?? r.grund ?? "ikke relevant"}`;
    });
  return (
    <Card className="p-4">
      <h2 className="font-semibold">Skal afklares ({d.uklare.length})</h2>
      <p className="text-sm text-muted-foreground">Nyheder, hvor navn og by ikke passer på præcis én virksomhed. Vælg den rigtige, eller fjern fundet.</p>
      <ul className="mt-2 divide-y">
        {d.uklare.map((u) => (
          <li key={u.id} className="space-y-2 py-3 text-sm">
            <div className="min-w-0">
              <span className="font-medium">{u.navn}</span>
              {u.by && <span className="text-muted-foreground"> · {u.by}</span>}
              <p>{u.tekst}.</p>
              <p className="text-xs text-muted-foreground">
                {link(u.kilde_url) ? <a href={link(u.kilde_url) ?? ""} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">Kilde</a> : "Ingen kilde"}
                {" · "}{u.kilde_dato ? dag(u.kilde_dato) : "dato ukendt"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {u.forslag.map((f) => (
                <Button key={f.cvr} size="sm" variant="outline" className="h-auto whitespace-normal py-1.5 text-left" disabled={travl} onClick={() => vaelg(u.id, f.cvr)}>
                  {f.navn}{f.by ? `, ${f.by}` : ""} · CVR {f.cvr}
                </Button>
              ))}
              <div className="flex items-center gap-1">
                <Input
                  aria-label={`CVR-nummer for ${u.navn}`} placeholder="CVR-nummer" inputMode="numeric" className="h-8 w-[130px]"
                  value={cvr[u.id] ?? ""} onChange={(e) => setCvr((c) => ({ ...c, [u.id]: e.target.value.replace(/\D/g, "").slice(0, 8) }))}
                />
                <Button size="sm" variant="outline" disabled={travl || (cvr[u.id] ?? "").length !== 8} onClick={() => vaelg(u.id, cvr[u.id] ?? null)}>Kobl</Button>
              </div>
              <Button size="sm" variant="ghost" disabled={travl} onClick={() => vaelg(u.id, null)}>Ingen af dem</Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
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
    <Card className="p-4 text-sm">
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
                    <p className={x.tilstand === "fejl" ? "text-destructive" : "text-muted-foreground"}>{tilstand}</p>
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
    </Card>
  );
}

function Fundlinje({ f }: { f: FundLog }) {
  const udfald = f.udfald === "kunde" ? (f.klasse === "senere" ? "Kunde på vej (kommer senere)" : "Kunde på vej")
    : f.udfald === "nyt" ? (f.klasse === "senere" ? "Kommer senere" : f.klasse ? `Nyt ${f.klasse}-emne` : (f.aarsag ?? "Nyt signal"))
    : f.udfald === "uklar" ? "Skal afklares" : (SOEG_FRAFALD_TEKST[f.aarsag ?? ""] ?? f.aarsag ?? "Faldt fra");
  return (
    <li className="py-1.5">
      <span className="font-medium">{f.navn ?? "Uden navn"}</span>
      <span className="text-muted-foreground">{f.by ? ` · ${f.by}` : ""}{erFundType(f.type) ? ` · ${FUND_TYPE_TEKST[f.type]}` : ""}</span>
      {f.tekst && <span className="block">{f.tekst}</span>}
      <span className="block text-xs text-muted-foreground">
        {udfald} · {link(f.kilde_url) ? <a href={link(f.kilde_url) ?? ""} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">Kilde</a> : "intet gyldigt link"}
        {" · "}{f.kilde_dato ? dag(f.kilde_dato) : f.dato_ubekraeftet ? "dato ikke bekræftet" : "dato ukendt"}
      </span>
    </li>
  );
}

function Distriktlinje({ x, visModel }: { x: DistriktLog; visModel: boolean }) {
  const t = x.taelling;
  const tal = [`${x.soegninger} søgninger`, `${t.fund} fund`, `${t.koblede} koblede`, `${t.uklare} uklare`, `${t.nye_a} nye A`, `${t.nye_b} nye B`, `${t.senere ?? 0} senere`, `${t.kunder ?? 0} kunder på vej`, usd(x.pris_usd)];
  return (
    <div className="min-w-0 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">{x.distrikt}{visModel && x.model ? ` · ${x.model}` : ""}</span>
        <Badge variant={x.tilstand === "fejl" ? "destructive" : "outline"}>{TILSTAND_TEKST[x.tilstand]}</Badge>
      </div>
      {x.forklaring && <p className="text-muted-foreground">{x.forklaring}</p>}
      {(x.tilstand === "fund" || x.tilstand === "intet_fundet") && <p className="text-muted-foreground">{tal.join(" · ")}</p>}
      {frafaldLinje(t.frafald) && <p className="text-muted-foreground">Faldt fra: {frafaldLinje(t.frafald)}</p>}
      {x.soegetekster.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Søgt på: {x.soegetekster.join(" | ")}</p>}
      {x.fund.length > 0 && <ul className="mt-1 divide-y">{x.fund.map((f, i) => <Fundlinje key={i} f={f} />)}</ul>}
    </div>
  );
}

function Koersel({ k }: { k: KoerselLog }) {
  const t = k.taelling;
  const ikke = k.distrikter.filter((d) => d.tilstand === "ikke_soegt").length;
  const fejl = k.distrikter.filter((d) => d.tilstand === "fejl").length;
  const kort = [
    `${k.soegninger} søgninger`, `${t.fund} fund`, `${t.koblede} koblede`, `${t.uklare} uklare`, `${t.nye_a} nye A`, `${t.nye_b} nye B`, `${t.senere ?? 0} senere`, `${t.kunder ?? 0} kunder på vej`,
    ...(ikke ? [`${ikke} ikke søgt`] : []), ...(fejl ? [`${fejl} fejl`] : []), usd(k.pris_usd),
  ].join(" · ");
  const sammenlign = k.type === "sammenlign";
  return (
    <Collapsible className="py-2">
      <CollapsibleTrigger className="group flex w-full min-w-0 items-start gap-2 rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        <span className="min-w-0">
          <span className="block font-medium">{tid(k.tidspunkt)} · {KOERSEL_TEKST[k.type]}</span>
          <span className="block text-muted-foreground">{kort}</span>
          {frafaldLinje(t.frafald) && <span className="block text-muted-foreground">Faldt fra: {frafaldLinje(t.frafald)}</span>}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className={`mt-2 grid gap-2 pl-6 ${sammenlign ? "md:grid-cols-2" : ""}`}>
        {k.distrikter.map((x) => <Distriktlinje key={x.job_id} x={x} visModel={sammenlign} />)}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Nyhedssoegning({ d }: { d: Data }) {
  const start = useServerFn(startNyhedssoegning);
  const gemOmraade = useServerFn(gemSoegeomraade);
  const gemEmne = useServerFn(gemSoegeemne);
  const gemGruppe = useServerFn(gemKildegruppe);
  const slet = useServerFn(sletSoegning);
  const { travl, koer } = useKoer([SOEG_KEY]);
  const [dialog, setDialog] = useState<"soeg" | "sammenlign" | null>(null);
  const [distrikt, setDistrikt] = useState(d.distrikter[0]?.id ?? "");
  const [ny, setNy] = useState({ distrikt: d.distrikter[0]?.id ?? "", byer: "", emne: "", omfang: "land" as "by" | "land", gruppe: "", domaener: "" });
  const [ret, setRet] = useState<Record<string, string>>({});
  const [retNavn, setRetNavn] = useState<Record<string, string>>({});
  const iGang = d.log.some((k) => k.distrikter.some((x) => x.tilstand === "i_gang"));
  const a = d.agent;
  const navn = new Map(d.distrikter.map((x) => [x.id, x.navn]));
  const modeller = SAMMENLIGN_MODELLER.filter((m) => m in d.sammenlign_usd);
  const aktive = d.plan.filter((p) => !p.stop);
  const antal = aktive.reduce((n, p) => n + p.soegninger.length, 0);
  const status = !d.hoved_aktiv ? "SalesBot er slukket: der søges ikke, og knapperne virker ikke." : a?.aktiv ? "Agent 1B er tændt: der søges natten før hverdage mellem kl. 05.00 og 05.59." : "Agent 1B er slukket: der søges kun, når du trykker Søg nu.";

  return (
    <Card className="p-4">
      <Collapsible>
        <h2>
          <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            <span className="min-w-0">
              <span className="block font-semibold">Søgning efter nyheder</span>
              <span className="block truncate text-sm font-normal text-muted-foreground">{iGang ? "En søgning er i gang …" : d.log[0] ? `Seneste: ${tid(d.log[0].tidspunkt)}` : "Der er ikke søgt endnu"}</span>
            </span>
          </CollapsibleTrigger>
        </h2>
        <CollapsibleContent className="space-y-4 pt-3 text-sm">
          <p className="text-muted-foreground">
            {status} Først søges der i hele landet: højst {a?.max_soegninger ?? 0} søgninger pr. kildegruppe. Derefter én søgning pr. distrikt. Højst {a?.max_soegninger_nat ?? 0} søgninger pr. nat i alt; de to tal rettes på{" "}
            <Link to="/admin/salesbot" className="text-primary underline underline-offset-2">agent 1B</Link>. Ingen bliver kontaktet.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={travl || iGang || !d.hoved_aktiv} onClick={() => setDialog("soeg")}>Søg nu</Button>
            <Button size="sm" variant="outline" disabled={travl || iGang || !d.hoved_aktiv || modeller.length < 2} onClick={() => setDialog("sammenlign")}>Sammenlign modeller</Button>
          </div>

          <div>
            <h3 className="font-medium">Log</h3>
            {d.log.length === 0 ? <p className="text-muted-foreground">Der er ikke søgt endnu.</p> : <div className="divide-y">{d.log.map((k) => <Koersel key={k.id} k={k} />)}</div>}
          </div>

          <div>
            <h3 className="font-medium">Kildegrupper (hele landet)</h3>
            <p className="text-muted-foreground">Hver nat laves op til to søgninger pr. kildegruppe, og den holdes til gruppens domæner. Ret domænerne, og tryk Gem.</p>
            <ul className="mt-1 divide-y">
              {d.kildegrupper.map((g) => {
                const tekst = ret[g.id] ?? g.domaener.join(", ");
                const gruppenavn = retNavn[g.id] ?? g.navn;
                const aendret = tekst.trim() !== g.domaener.join(", ") || gruppenavn !== g.navn;
                const dele = (t: string) => t.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
                return (
                  <li key={g.id} className="space-y-1 py-2">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                      <Input aria-label={`Navn på kildegruppe ${g.navn}`} className="min-w-0 font-medium" value={gruppenavn} onChange={(e) => setRetNavn((r) => ({ ...r, [g.id]: e.target.value }))} />
                      <span className="flex shrink-0 items-center gap-2">
                        <Switch aria-label={`Kildegruppe ${g.navn} ${g.aktiv ? "til" : "fra"}`} checked={g.aktiv} disabled={travl}
                          onCheckedChange={(v) => void koer(async () => { await gemGruppe({ data: { id: g.id, navn: g.navn, domaener: g.domaener, aktiv: v } }); return v ? "Kildegruppen er slået til" : "Kildegruppen er slået fra"; })} />
                        <Button variant="ghost" size="icon" aria-label={`Slet kildegruppe ${g.navn}`} disabled={travl} onClick={() => void koer(async () => { await slet({ data: { slags: "kildegruppe", id: g.id } }); return "Kildegruppen er slettet"; })}><Trash2 className="h-4 w-4" /></Button>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input aria-label={`Domæner for ${g.navn}`} className="min-w-0 grow basis-[240px]" value={tekst} onChange={(e) => setRet((r) => ({ ...r, [g.id]: e.target.value }))} />
                      <Button size="sm" variant="outline" disabled={travl || !aendret || dele(tekst).length === 0 || gruppenavn.trim().length < 2}
                        onClick={() => void koer(async () => { await gemGruppe({ data: { id: g.id, navn: gruppenavn.trim(), domaener: dele(tekst), aktiv: g.aktiv } }); setRet((r) => { const n = { ...r }; delete n[g.id]; return n; }); return "Domænerne er gemt"; })}>Gem</Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs" htmlFor="kg-navn">Ny kildegruppe</Label>
                <Input id="kg-navn" className="w-[220px]" value={ny.gruppe} onChange={(e) => setNy({ ...ny, gruppe: e.target.value })} />
              </div>
              <div className="min-w-0 grow">
                <Label className="text-xs" htmlFor="kg-dom">Domæner, adskilt med komma</Label>
                <Input id="kg-dom" value={ny.domaener} onChange={(e) => setNy({ ...ny, domaener: e.target.value })} />
              </div>
              <Button size="sm" disabled={travl || ny.gruppe.trim().length < 2 || ny.domaener.trim().length < 4} onClick={() => void koer(async () => {
                await gemGruppe({ data: { navn: ny.gruppe.trim(), domaener: ny.domaener.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean), aktiv: true } });
                setNy({ ...ny, gruppe: "", domaener: "" });
                return "Kildegruppen er tilføjet";
              })}><Plus className="mr-1 h-4 w-4" />Tilføj kildegruppe</Button>
            </div>
          </div>

          <div>
            <h3 className="font-medium">Søgeområder</h3>
            <p className="text-muted-foreground">3-4 byer pr. gruppe. Hver nat søges ét område pr. distrikt, højst 2 byer ad gangen: det, det er længst tid siden der er søgt på.</p>
            <ul className="mt-1 divide-y">
              {d.omraader.map((o) => (
                <li key={o.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-1.5">
                  <span className="min-w-0"><span className="font-medium">{navn.get(o.distrikt_id) ?? "Ikke aktivt distrikt"}</span> <span className="text-muted-foreground">{o.byer.join(", ")}</span></span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Switch aria-label={`Søgeområde ${o.byer.join(", ")} ${o.aktiv ? "til" : "fra"}`} checked={o.aktiv} disabled={travl}
                      onCheckedChange={(v) => void koer(async () => { await gemOmraade({ data: { id: o.id, distrikt_id: o.distrikt_id, byer: o.byer, aktiv: v } }); return v ? "Området er slået til" : "Området er slået fra"; })} />
                    <Button variant="ghost" size="icon" aria-label={`Slet søgeområde ${o.byer.join(", ")}`} disabled={travl} onClick={() => void koer(async () => { await slet({ data: { slags: "omraade", id: o.id } }); return "Området er slettet"; })}><Trash2 className="h-4 w-4" /></Button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs" htmlFor="so-distrikt">Distrikt</Label>
                <Select value={ny.distrikt} onValueChange={(v) => setNy({ ...ny, distrikt: v })}>
                  <SelectTrigger id="so-distrikt" className="w-[220px]"><SelectValue placeholder="Vælg distrikt" /></SelectTrigger>
                  <SelectContent>{d.distrikter.map((x) => <SelectItem key={x.id} value={x.id}>{x.navn}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-w-0 grow">
                <Label className="text-xs" htmlFor="so-byer">Byer, adskilt med komma</Label>
                <Input id="so-byer" value={ny.byer} onChange={(e) => setNy({ ...ny, byer: e.target.value })} />
              </div>
              <Button size="sm" disabled={travl || !ny.distrikt || ny.byer.trim().length < 2} onClick={() => void koer(async () => {
                await gemOmraade({ data: { distrikt_id: ny.distrikt, byer: ny.byer.split(",").map((b) => b.trim()).filter((b) => b.length >= 2).slice(0, 6), aktiv: true } });
                setNy({ ...ny, byer: "" });
                return "Området er tilføjet";
              })}><Plus className="mr-1 h-4 w-4" />Tilføj område</Button>
            </div>
          </div>

          <div>
            <h3 className="font-medium">Søgeemner</h3>
            <p className="text-muted-foreground">Året sættes selv ind i søgningen: det år, indflytningen ventes. Emner for hele landet bruges i kildegrupperne, de øvrige sammen med byerne.</p>
            <ul className="mt-1 divide-y">
              {d.emner.map((e) => (
                <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-1.5">
                  <span className="min-w-0">{e.tekst} <Badge variant="outline" className="ml-1">{e.omfang === "land" ? "Hele landet" : "Byer"}</Badge></span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Switch aria-label={`Søgeemne ${e.tekst} ${e.aktiv ? "til" : "fra"}`} checked={e.aktiv} disabled={travl}
                      onCheckedChange={(v) => void koer(async () => { await gemEmne({ data: { id: e.id, tekst: e.tekst, aktiv: v, omfang: e.omfang } }); return v ? "Emnet er slået til" : "Emnet er slået fra"; })} />
                    <Button variant="ghost" size="icon" aria-label={`Slet søgeemne ${e.tekst}`} disabled={travl} onClick={() => void koer(async () => { await slet({ data: { slags: "emne", id: e.id } }); return "Emnet er slettet"; })}><Trash2 className="h-4 w-4" /></Button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <div className="min-w-0 grow">
                <Label className="text-xs" htmlFor="so-emne">Nyt søgeemne</Label>
                <Input id="so-emne" value={ny.emne} onChange={(e) => setNy({ ...ny, emne: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs" htmlFor="so-omfang">Bruges til</Label>
                <Select value={ny.omfang} onValueChange={(v) => setNy({ ...ny, omfang: v as "by" | "land" })}>
                  <SelectTrigger id="so-omfang" className="w-[150px]"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="land">Hele landet</SelectItem><SelectItem value="by">Byer</SelectItem></SelectContent>
                </Select>
              </div>
              <Button size="sm" disabled={travl || ny.emne.trim().length < 3} onClick={() => void koer(async () => { await gemEmne({ data: { tekst: ny.emne.trim(), aktiv: true, omfang: ny.omfang } }); setNy({ ...ny, emne: "" }); return "Emnet er tilføjet"; })}><Plus className="mr-1 h-4 w-4" />Tilføj emne</Button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>

      <Dialog open={dialog !== null} onOpenChange={(o) => { if (!o) setDialog(null); }}>
        <DialogContent>
          {dialog === "soeg" ? (
            <>
              <DialogHeader>
                <DialogTitle>Søg nu</DialogTitle>
                <DialogDescription>
                  {antal} søgninger ({aktive.length} søgejob: hele landet og distrikter) med {a?.model ?? "agentens model"}.{" "}
                  {d.hoejst_usd != null ? `Forventet pris: højst ${usd(d.hoejst_usd)}.` : "Agentens model mangler en pris, så der kan ikke søges."}
                </DialogDescription>
              </DialogHeader>
              <ul className="max-h-[40vh] space-y-2 overflow-y-auto text-sm">
                {d.plan.map((p) => (
                  <li key={p.distrikt}>
                    <span className="font-medium">{p.distrikt}</span>
                    {p.stop ? <span className="block text-muted-foreground">Ikke søgt: {p.stop}</span> : p.soegninger.map((s) => <span key={s} className="block text-muted-foreground">{s}</span>)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Sammenlign modeller</DialogTitle>
                <DialogDescription>
                  De samme søgninger for ét distrikt køres på begge modeller som prøvekørsel. Fundene vises side om side i loggen; der oprettes ingen signaler.
                </DialogDescription>
              </DialogHeader>
              <div>
                <Label className="text-xs" htmlFor="sm-distrikt">Distrikt</Label>
                <Select value={distrikt} onValueChange={setDistrikt}>
                  <SelectTrigger id="sm-distrikt"><SelectValue placeholder="Vælg distrikt" /></SelectTrigger>
                  <SelectContent>{d.distrikter.map((x) => <SelectItem key={x.id} value={x.id}>{x.navn}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <p className="text-sm text-muted-foreground">Forventet pris: højst {modeller.map((m) => `${usd(d.sammenlign_usd[m] ?? 0)} på ${m}`).join(" og ")}.</p>
            </>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)}>Fortryd</Button>
            <Button
              disabled={travl || (dialog === "soeg" ? d.hoejst_usd == null || antal === 0 : !distrikt)}
              onClick={() => void koer(async () => {
                const type = dialog === "sammenlign" ? "sammenlign" : "manuel";
                await start({ data: { type, noegle: crypto.randomUUID(), ...(type === "sammenlign" ? { distriktId: distrikt } : {}) } });
                setDialog(null);
                return "Søgningen er startet. Loggen opdateres, når den er færdig";
              })}
            >
              {travl && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{dialog === "soeg" ? "Søg nu" : "Start sammenligning"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
