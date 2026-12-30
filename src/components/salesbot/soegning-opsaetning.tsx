import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { behandlKendteFund, gemKildegruppe, gemSoegeemne, gemSoegeomraade, sletSoegning, startNyhedssoegning } from "@/lib/nyheds-soegning.functions";
import { gemBrancheregel, hentCvrSignalerNu, hentOplagteEmner, saetEmneGenopfriskning, sletBrancheregel } from "@/lib/oplagte-emner.functions";
import { SAMMENLIGN_MODELLER } from "@/lib/salesbot/typer";
import { FUND_TYPE_TEKST, KOERSEL_TEKST, SOEG_FRAFALD_TEKST, TILSTAND_TEKST, erFundType, frafaldLinje, type DistriktLog, type FundLog, type KoerselLog } from "@/lib/salesbot/soegning";
import { frafaldTekst } from "@/lib/salesbot/emner";
import { SOEG_KEY, useKoer, type SoegData } from "@/components/salesbot/nyheds-soegning";

/**
 * Siden "Søgning og regler": opsætningen bag Overblik, delt i fanerne Søgning, Kilder og byer, Brancheregler og CVR.
 * Kun visning er ændret; alle kald er de samme som før. "Tilføj …" åbner felterne, og Slet kræver bekræftelse.
 */

export const OPLAGTE_KEY = ["oplagte-emner"];
export type OplagteData = Awaited<ReturnType<typeof hentOplagteEmner>>;
type Regel = OplagteData["regler"][number];
type Data = SoegData;
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const usd = (n: number) => `${n.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} USD`;
const dag = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const tid = (v: string) => new Date(v).toLocaleString("da-DK", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const link = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
const KNAP = "min-h-11 md:min-h-9";

/** "Tilføj …" er en knap, der åbner felterne; de står ikke åbne hele tiden. */
function Tilfoej({ tekst, children }: { tekst: string; children: (luk: () => void) => ReactNode }) {
  const [aaben, setAaben] = useState(false);
  if (!aaben) return <Button variant="outline" size="sm" className={KNAP} onClick={() => setAaben(true)}><Plus className="mr-1 h-4 w-4" />{tekst}</Button>;
  return (
    <div className="space-y-3 rounded-md bg-muted/50 p-3">
      {children(() => setAaben(false))}
    </div>
  );
}

/** Slet kræver altid en bekræftelse. */
function SletKnap({ hvad, disabled, onSlet }: { hvad: string; disabled: boolean; onSlet: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon" className="h-11 w-11 md:h-9 md:w-9" aria-label={`Slet ${hvad}`} disabled={disabled}><Trash2 className="h-4 w-4" /></Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Slet {hvad}?</AlertDialogTitle>
          <AlertDialogDescription>Det kan ikke fortrydes. Vil du kun holde pause, så slå det fra i stedet.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Behold</AlertDialogCancel>
          <AlertDialogAction onClick={onSlet}>Slet</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Afsnit({ titel, hjaelp, children }: { titel: string; hjaelp?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">{titel}</h2>
        {hjaelp && <p className="text-sm text-muted-foreground">{hjaelp}</p>}
      </div>
      {children}
    </section>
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

/** Fanen Søgning: status, "Søg nu", "Sammenlign modeller" og loggen. */
export function SoegningFane({ d }: { d: Data }) {
  const start = useServerFn(startNyhedssoegning);
  const behandl = useServerFn(behandlKendteFund);
  const { travl, koer } = useKoer([SOEG_KEY]);
  const [dialog, setDialog] = useState<"soeg" | "sammenlign" | null>(null);
  const [distrikt, setDistrikt] = useState(d.distrikter[0]?.id ?? "");
  const iGang = d.log.some((k) => k.distrikter.some((x) => x.tilstand === "i_gang"));
  const a = d.agent;
  const modeller = SAMMENLIGN_MODELLER.filter((m) => m in d.sammenlign_usd);
  const aktive = d.plan.filter((p) => !p.stop);
  const antal = aktive.reduce((n, p) => n + p.soegninger.length, 0);
  const status = !d.hoved_aktiv ? "SalesBot er slukket: der søges ikke, og knapperne virker ikke." : a?.aktiv ? "Agent 1B er tændt: der søges natten før hverdage mellem kl. 05.00 og 05.59." : "Agent 1B er slukket: der søges kun, når du trykker Søg nu.";
  return (
    <div className="space-y-8 text-sm">
      <Afsnit titel="Status">
        <p className="text-muted-foreground">
          {iGang ? "En søgning er i gang … " : ""}{status} Først søges der i hele landet: højst {a?.max_soegninger ?? 0} søgninger pr. kildegruppe. Derefter én søgning pr. distrikt. Højst {a?.max_soegninger_nat ?? 0} søgninger pr. nat i alt; de to tal rettes under{" "}
          <Link to="/admin/salesbot" className="text-primary underline underline-offset-2">Agenter og forbrug</Link>. Ingen bliver kontaktet.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button className={KNAP} disabled={travl || iGang || !d.hoved_aktiv} onClick={() => setDialog("soeg")}>Søg nu</Button>
          <Button variant="outline" className={KNAP} disabled={travl || iGang || !d.hoved_aktiv || modeller.length < 2} onClick={() => setDialog("sammenlign")}>Sammenlign modeller</Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" className={KNAP} disabled={travl || iGang || !d.hoved_aktiv}>Behandl kendte fund igen</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Behandl kendte fund igen?</AlertDialogTitle>
                <AlertDialogDescription>
                  De gemte fund gennemgås igen: nye fund kontrolleres mod kilden, virksomheden findes, dubletter samles, og tidspunkter vurderes på ny. Der laves ingen nye nyhedssøgninger, og intet afleveres til sælgerne.{" "}
                  {d.kontrol.venter === 0
                    ? "Alle fund er kontrolleret."
                    : `${d.kontrol.naeste} af ${d.kontrol.venter} fund, der ikke er kontrolleret, tages nu${d.kontrol.venter > d.kontrol.naeste ? " (tryk igen for resten)" : ""}. ${d.kontrol.hoejst_usd != null ? `Kontrollen koster højst ${usd(d.kontrol.hoejst_usd)}.` : "Kontrollantens model mangler en pris, så der kan ikke kontrolleres."}`}{" "}
                  {d.loes.uloeste === 0 && d.loes.bekraeft === 0
                    ? "Der er ingen uløste fund at slå op."
                    : `${d.loes.kan_soeges} af ${d.loes.uloeste} uløste fund kan slås op på virksomhedens hjemmeside${d.loes.bekraeft ? `, og ${d.loes.bekraeft} planer bekræftes` : ""}. ${d.loes.hoejst_usd != null ? `Det koster højst ${usd(d.loes.hoejst_usd)}.` : "Agentens model mangler en pris, så der kan ikke slås op."}`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Fortryd</AlertDialogCancel>
                <AlertDialogAction onClick={() => void koer(async () => { await behandl({ data: { noegle: crypto.randomUUID() } }); return "Behandlingen er startet. Resultatet står på Overblik om lidt."; })}>Behandl</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {d.loes.uloeste > 0 && <p className="text-muted-foreground">SalesBot arbejder selv på {d.loes.uloeste} fund, hvor virksomheden ikke er fundet endnu. Efter 3 nætter uden held lægges fundet til side og står på Overblik.</p>}
        {d.kontrol.venter > 0 && <p className="text-muted-foreground">{d.kontrol.venter} fund er ikke kontrolleret mod kilden endnu. Et fund afleveres aldrig, før det er kontrolleret.</p>}
      </Afsnit>

      <Afsnit titel="Log" hjaelp="De seneste søgninger, nyeste først. Fold en linje ud for at se, hvad der blev søgt på og fundet.">
        {d.log.length === 0 ? <p className="text-muted-foreground">Der er ikke søgt endnu.</p> : <div className="divide-y">{d.log.map((k) => <Koersel key={k.id} k={k} />)}</div>}
      </Afsnit>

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
    </div>
  );
}

const dele = (t: string) => t.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
const RAEKKE = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2";

/** Fanen Kilder og byer: kildegrupper (hele landet), søgeområder samlet pr. distrikt og søgeemner delt i Hele landet og Byer. */
export function KilderFane({ d }: { d: Data }) {
  const gemOmraade = useServerFn(gemSoegeomraade);
  const gemEmne = useServerFn(gemSoegeemne);
  const gemGruppe = useServerFn(gemKildegruppe);
  const slet = useServerFn(sletSoegning);
  const { travl, koer } = useKoer([SOEG_KEY]);
  const [ny, setNy] = useState({ byer: "", emne: "", gruppe: "", domaener: "" });
  const [ret, setRet] = useState<Record<string, string>>({});
  const [retNavn, setRetNavn] = useState<Record<string, string>>({});
  const kendte = new Set(d.distrikter.map((x) => x.id));
  const grupper = [
    ...d.distrikter.map((x) => ({ id: x.id, navn: x.navn, omraader: d.omraader.filter((o) => o.distrikt_id === x.id), kanTilfoeje: true })),
    ...(d.omraader.some((o) => !kendte.has(o.distrikt_id)) ? [{ id: "ukendt", navn: "Ikke aktivt distrikt", omraader: d.omraader.filter((o) => !kendte.has(o.distrikt_id)), kanTilfoeje: false }] : []),
  ];
  const emneliste = (omfang: "land" | "by") => (
    <div className="space-y-2">
      <h3 className="font-medium">{omfang === "land" ? "Hele landet" : "Byer"}</h3>
      <ul className="divide-y">
        {d.emner.filter((e) => e.omfang === omfang).map((e) => (
          <li key={e.id} className={RAEKKE}>
            <span className="min-w-0 break-words">{e.tekst}</span>
            <span className="flex shrink-0 items-center gap-2">
              <Switch aria-label={`Søgeemne ${e.tekst} ${e.aktiv ? "til" : "fra"}`} checked={e.aktiv} disabled={travl}
                onCheckedChange={(v) => void koer(async () => { await gemEmne({ data: { id: e.id, tekst: e.tekst, aktiv: v, omfang: e.omfang } }); return v ? "Emnet er slået til" : "Emnet er slået fra"; })} />
              <SletKnap hvad={`søgeemne ${e.tekst}`} disabled={travl} onSlet={() => void koer(async () => { await slet({ data: { slags: "emne", id: e.id } }); return "Emnet er slettet"; })} />
            </span>
          </li>
        ))}
      </ul>
      <Tilfoej tekst="Tilføj søgeemne">
        {(luk) => (
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 grow">
              <Label className="text-xs" htmlFor={`so-emne-${omfang}`}>Nyt søgeemne ({omfang === "land" ? "hele landet" : "byer"})</Label>
              <Input id={`so-emne-${omfang}`} value={ny.emne} onChange={(e) => setNy({ ...ny, emne: e.target.value })} />
            </div>
            <Button size="sm" className={KNAP} disabled={travl || ny.emne.trim().length < 3} onClick={() => void koer(async () => { await gemEmne({ data: { tekst: ny.emne.trim(), aktiv: true, omfang } }); setNy({ ...ny, emne: "" }); luk(); return "Emnet er tilføjet"; })}>Gem</Button>
            <Button size="sm" variant="ghost" className={KNAP} onClick={luk}>Fortryd</Button>
          </div>
        )}
      </Tilfoej>
    </div>
  );
  return (
    <div className="space-y-8 text-sm">
      <Afsnit titel="Kildegrupper (hele landet)" hjaelp="Hver nat laves op til to søgninger pr. kildegruppe, og den holdes til gruppens domæner. Ret domænerne, og tryk Gem.">
        <ul className="divide-y">
          {d.kildegrupper.map((g) => {
            const tekst = ret[g.id] ?? g.domaener.join(", ");
            const gruppenavn = retNavn[g.id] ?? g.navn;
            const aendret = tekst.trim() !== g.domaener.join(", ") || gruppenavn !== g.navn;
            return (
              <li key={g.id} className="space-y-2 py-3">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                  <Input aria-label={`Navn på kildegruppe ${g.navn}`} className="min-w-0 font-medium" value={gruppenavn} onChange={(e) => setRetNavn((r) => ({ ...r, [g.id]: e.target.value }))} />
                  <span className="flex shrink-0 items-center gap-2">
                    <Switch aria-label={`Kildegruppe ${g.navn} ${g.aktiv ? "til" : "fra"}`} checked={g.aktiv} disabled={travl}
                      onCheckedChange={(v) => void koer(async () => { await gemGruppe({ data: { id: g.id, navn: g.navn, domaener: g.domaener, aktiv: v } }); return v ? "Kildegruppen er slået til" : "Kildegruppen er slået fra"; })} />
                    <SletKnap hvad={`kildegruppe ${g.navn}`} disabled={travl} onSlet={() => void koer(async () => { await slet({ data: { slags: "kildegruppe", id: g.id } }); return "Kildegruppen er slettet"; })} />
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Domæner for ${g.navn}`} className="min-w-0 grow basis-[240px]" value={tekst} onChange={(e) => setRet((r) => ({ ...r, [g.id]: e.target.value }))} />
                  <Button size="sm" variant="outline" className={KNAP} disabled={travl || !aendret || dele(tekst).length === 0 || gruppenavn.trim().length < 2}
                    onClick={() => void koer(async () => { await gemGruppe({ data: { id: g.id, navn: gruppenavn.trim(), domaener: dele(tekst), aktiv: g.aktiv } }); setRet((r) => { const n = { ...r }; delete n[g.id]; return n; }); return "Domænerne er gemt"; })}>Gem</Button>
                </div>
              </li>
            );
          })}
        </ul>
        <Tilfoej tekst="Tilføj kildegruppe">
          {(luk) => (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs" htmlFor="kg-navn">Navn</Label>
                <Input id="kg-navn" className="w-[220px] max-w-full" value={ny.gruppe} onChange={(e) => setNy({ ...ny, gruppe: e.target.value })} />
              </div>
              <div className="min-w-0 grow">
                <Label className="text-xs" htmlFor="kg-dom">Domæner, adskilt med komma</Label>
                <Input id="kg-dom" value={ny.domaener} onChange={(e) => setNy({ ...ny, domaener: e.target.value })} />
              </div>
              <Button size="sm" className={KNAP} disabled={travl || ny.gruppe.trim().length < 2 || ny.domaener.trim().length < 4} onClick={() => void koer(async () => {
                await gemGruppe({ data: { navn: ny.gruppe.trim(), domaener: dele(ny.domaener), aktiv: true } });
                setNy({ ...ny, gruppe: "", domaener: "" }); luk();
                return "Kildegruppen er tilføjet";
              })}>Gem</Button>
              <Button size="sm" variant="ghost" className={KNAP} onClick={luk}>Fortryd</Button>
            </div>
          )}
        </Tilfoej>
      </Afsnit>

      <Afsnit titel="Søgeområder" hjaelp="3-4 byer pr. gruppe. Hver nat søges ét område pr. distrikt, højst 2 byer ad gangen: det, det er længst tid siden der er søgt på.">
        <div className="divide-y">
          {grupper.map((g) => {
            const til = g.omraader.filter((o) => o.aktiv).length;
            return (
              <Collapsible key={g.id} className="py-1">
                <CollapsibleTrigger className={`group flex w-full min-w-0 items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${KNAP}`}>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                  <span className="min-w-0 grow truncate font-medium">{g.navn}</span>
                  <span className="shrink-0 text-muted-foreground">{g.omraader.length} {g.omraader.length === 1 ? "område" : "områder"}{til !== g.omraader.length ? ` · ${til} slået til` : ""}</span>
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-2 pb-3 pl-6">
                  {g.omraader.length === 0 && <p className="text-muted-foreground">Ingen søgeområder endnu.</p>}
                  <ul className="divide-y">
                    {g.omraader.map((o) => (
                      <li key={o.id} className={RAEKKE}>
                        <span className="min-w-0 break-words">{o.byer.join(", ")}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          <Switch aria-label={`Søgeområde ${o.byer.join(", ")} ${o.aktiv ? "til" : "fra"}`} checked={o.aktiv} disabled={travl}
                            onCheckedChange={(v) => void koer(async () => { await gemOmraade({ data: { id: o.id, distrikt_id: o.distrikt_id, byer: o.byer, aktiv: v } }); return v ? "Området er slået til" : "Området er slået fra"; })} />
                          <SletKnap hvad={`søgeområde ${o.byer.join(", ")}`} disabled={travl} onSlet={() => void koer(async () => { await slet({ data: { slags: "omraade", id: o.id } }); return "Området er slettet"; })} />
                        </span>
                      </li>
                    ))}
                  </ul>
                  {g.kanTilfoeje && (
                    <Tilfoej tekst="Tilføj område">
                      {(luk) => (
                        <div className="flex flex-wrap items-end gap-3">
                          <div className="min-w-0 grow">
                            <Label className="text-xs" htmlFor={`so-byer-${g.id}`}>Byer i {g.navn}, adskilt med komma</Label>
                            <Input id={`so-byer-${g.id}`} value={ny.byer} onChange={(e) => setNy({ ...ny, byer: e.target.value })} />
                          </div>
                          <Button size="sm" className={KNAP} disabled={travl || ny.byer.trim().length < 2} onClick={() => void koer(async () => {
                            await gemOmraade({ data: { distrikt_id: g.id, byer: ny.byer.split(",").map((b) => b.trim()).filter((b) => b.length >= 2).slice(0, 6), aktiv: true } });
                            setNy({ ...ny, byer: "" }); luk();
                            return "Området er tilføjet";
                          })}>Gem</Button>
                          <Button size="sm" variant="ghost" className={KNAP} onClick={luk}>Fortryd</Button>
                        </div>
                      )}
                    </Tilfoej>
                  )}
                </CollapsibleContent>
              </Collapsible>
            );
          })}
        </div>
      </Afsnit>

      <Afsnit titel="Søgeemner" hjaelp="Året sættes selv ind i søgningen: det år, indflytningen ventes. Emner for hele landet bruges i kildegrupperne, de øvrige sammen med byerne.">
        <div className="grid gap-8 md:grid-cols-2">
          {emneliste("land")}
          {emneliste("by")}
        </div>
      </Afsnit>
    </div>
  );
}

type Handling = "fravaelg" | "marker" | "uden_vaekst";
const TOM_REGEL = { type: "kode" as "kode" | "ord", vaerdi: "", maerke: "" };
const REGELGRUPPER: { handling: Handling; titel: string; hjaelp: string }[] = [
  { handling: "fravaelg", titel: "Fravælges", hjaelp: "Kommer aldrig med på listen." },
  { handling: "marker", titel: "Markeres", hjaelp: "Kommer med, men får et mærke. Vækst i antal ansatte tæller ikke som grund." },
  { handling: "uden_vaekst", titel: "Vækst tæller ikke", hjaelp: "Vækst i antal ansatte er ikke en grund til at ringe. De kan stadig komme med på en nyhed." },
];

/** Fanen Brancheregler: samlet i Fravælges, Markeres og Vækst tæller ikke. */
export function ReglerFane({ d }: { d: OplagteData }) {
  const qc = useQueryClient();
  const gem = useServerFn(gemBrancheregel);
  const slet = useServerFn(sletBrancheregel);
  const [ny, setNy] = useState(TOM_REGEL);
  const [travl, setTravl] = useState(false);
  const koer = async (f: () => Promise<unknown>, ok: string) => {
    setTravl(true);
    try {
      await f();
      toast.success(ok);
      await qc.invalidateQueries({ queryKey: OPLAGTE_KEY });
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  const navn = (r: Regel) => (r.type === "kode" ? `Branchekode ${r.vaerdi}…` : `Navn med "${r.vaerdi}"`);
  return (
    <div className="space-y-8 text-sm">
      <p className="text-muted-foreground">Reglerne tjekker både adressens branche og virksomhedens hovedbranche. Ændringer gælder med det samme for listen. Økonomi: ikke tjekket. Reklamebeskyttede fjernes ikke, men er mærket.</p>
      {REGELGRUPPER.map((g) => {
        const regler = d.regler.filter((r) => r.handling === g.handling);
        return (
          <Afsnit key={g.handling} titel={`${g.titel} (${regler.length})`} hjaelp={g.hjaelp}>
            {regler.length === 0 && <p className="text-muted-foreground">Ingen regler endnu.</p>}
            <ul className="divide-y">
              {regler.map((r) => (
                <li key={r.id} className={RAEKKE}>
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{navn(r)}</span>
                    {(r.maerke || r.note) && <span className="text-muted-foreground"> · {[r.handling === "marker" && r.maerke ? `"${r.maerke}"` : null, r.note].filter(Boolean).join(" · ")}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Switch aria-label={`Regel ${r.vaerdi} ${r.aktiv ? "til" : "fra"}`} checked={r.aktiv} disabled={travl}
                      onCheckedChange={(v) => void koer(() => gem({ data: { id: r.id, type: r.type, vaerdi: r.vaerdi, handling: r.handling, maerke: r.maerke, note: r.note, aktiv: v } }), v ? "Reglen er slået til" : "Reglen er slået fra")} />
                    <SletKnap hvad={`regel ${r.vaerdi}`} disabled={travl} onSlet={() => void koer(() => slet({ data: { id: r.id } }), "Reglen er slettet")} />
                  </span>
                </li>
              ))}
            </ul>
            <Tilfoej tekst="Tilføj regel">
              {(luk) => (
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <Label className="text-xs" htmlFor={`r-type-${g.handling}`}>Type</Label>
                    <Select value={ny.type} onValueChange={(v) => setNy({ ...ny, type: v as "kode" | "ord" })}>
                      <SelectTrigger id={`r-type-${g.handling}`} className="w-[200px] max-w-full"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="kode">Branchekode starter med</SelectItem><SelectItem value="ord">Ord i navnet</SelectItem></SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs" htmlFor={`r-vaerdi-${g.handling}`}>{ny.type === "kode" ? "Kode (2-6 cifre)" : "Ord"}</Label>
                    <Input id={`r-vaerdi-${g.handling}`} className="w-[140px]" value={ny.vaerdi} onChange={(e) => setNy({ ...ny, vaerdi: e.target.value })} />
                  </div>
                  {g.handling === "marker" && (
                    <div className="min-w-0 grow">
                      <Label className="text-xs" htmlFor="r-maerke">Mærketekst</Label>
                      <Input id="r-maerke" value={ny.maerke} onChange={(e) => setNy({ ...ny, maerke: e.target.value })} />
                    </div>
                  )}
                  <Button size="sm" className={KNAP} disabled={travl || ny.vaerdi.trim().length < 2} onClick={() => void koer(async () => {
                    await gem({ data: { type: ny.type, vaerdi: ny.vaerdi.trim(), handling: g.handling, maerke: g.handling === "marker" ? ny.maerke.trim() || null : null, aktiv: true } });
                    setNy(TOM_REGEL); luk();
                  }, "Reglen er tilføjet")}>Gem</Button>
                  <Button size="sm" variant="ghost" className={KNAP} onClick={luk}>Fortryd</Button>
                </div>
              )}
            </Tilfoej>
          </Afsnit>
        );
      })}
    </div>
  );
}

/** Fanen CVR: genopfriskning af emner, signaler fra CVR og hvor mange der faldt fra i filteret. */
export function CvrFane({ d }: { d: OplagteData }) {
  const qc = useQueryClient();
  const saet = useServerFn(saetEmneGenopfriskning);
  const hentSignaler = useServerFn(hentCvrSignalerNu);
  const [travl, setTravl] = useState(false);
  const startet = !!d.emne_sync_fra;
  const koer = async (f: () => Promise<string>) => {
    setTravl(true);
    try {
      toast.success(await f());
      await qc.invalidateQueries({ queryKey: OPLAGTE_KEY });
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  const skift = () => {
    if (!startet && !window.confirm("Start kun genopfriskningen, når CRM'et er publiceret med denne ændring. Ellers hentes de nye CVR-felter ikke. Start nu?")) return;
    void koer(async () => { await saet({ data: { start: !startet } }); return startet ? "Genopfriskningen er stoppet" : "Genopfriskningen er startet"; });
  };
  return (
    <div className="space-y-8 text-sm">
      <Afsnit titel="Emner fra CVR" hjaelp={startet ? `Genopfriskes løbende siden ${dag(d.emne_sync_fra ?? "")}.` : "Genopfriskning af emner er ikke startet."}>
        <p className="text-muted-foreground">
          Kunder genopfriskes som hidtil. Når genopfriskningen er startet, hentes emner også: de ældste først, få ad gangen efter kunderne, så alle er opdateret inden for 30 dage.
          Startdato, flytning, vækst og reklamebeskyttelse findes først på en adresse, når den er hentet igen ({d.adresser_med_nye_felter.toLocaleString("da-DK")} adresser har dem nu).
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant={startet ? "outline" : "default"} className={KNAP} disabled={travl} onClick={skift}>
            {startet ? "Stop genopfriskning af emner" : "Start genopfriskning af emner"}
          </Button>
          <Button variant="outline" className={KNAP} disabled={travl} onClick={() => void koer(async () => { const r = await hentSignaler(); return r.nye ? `${r.nye} nye signaler fra CVR` : "Ingen nye signaler fra CVR"; })}>Hent signaler fra CVR nu</Button>
        </div>
        <p className="text-muted-foreground">Signaler fra CVR hentes ellers hver morgen, når SalesBot er tændt. De koster ingenting og kontakter ingen.</p>
      </Afsnit>
      <Afsnit titel="Frafald i filteret" hjaelp="Hvor mange emner med en grund til at ringe, filteret har sorteret fra – og hvorfor.">
        <p>{frafaldTekst(d.frafald)}</p>
      </Afsnit>
    </div>
  );
}
