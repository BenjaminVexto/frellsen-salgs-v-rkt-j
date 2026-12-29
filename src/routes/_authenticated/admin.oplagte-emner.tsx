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
import { fjernOplagte, gemBrancheregel, godkendOplagte, hentCvrSignalerNu, hentOplagteEmner, saetEmneGenopfriskning, sletBrancheregel, type OplagtEmne } from "@/lib/oplagte-emner.functions";
import { Nyhedssoegning, SenesteSoegning, SkalAfklares, useNyhedssoegning } from "@/components/salesbot/nyheds-soegning";
import { KunderPaaVej } from "@/components/salesbot/kunder-paa-vej";
import { GODKEND_EMNER_KEY } from "@/components/admin-side-menu";
import { STOEJ_AARSAGER, type StoejAarsag } from "@/lib/salesbot/soegning";
import { tidligereKundeTekst } from "@/lib/salesbot/oplagte";
import { AARSAG_FORKLARING, AARSAG_TEKST, REKLAME_TEKST, frafaldTekst, type AfvisAarsag } from "@/lib/salesbot/emner";

type Fane = "oplagte" | "naesten" | "senere" | "kunder";
const FANER: readonly Fane[] = ["naesten", "senere", "kunder"];
type Soeg = { fane?: Fane; distrikt?: string };

export const Route = createFileRoute("/_authenticated/admin/oplagte-emner")({
  component: OplagteEmnerSide,
  validateSearch: (s: Record<string, unknown>): Soeg => ({
    ...(FANER.includes(s["fane"] as Fane) ? { fane: s["fane"] as Fane } : {}),
    ...(typeof s["distrikt"] === "string" && s["distrikt"] ? { distrikt: s["distrikt"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Godkend emner | Frellsen CRM" },
      { name: "description", content: "Løbende liste over emner med en god grund til at ringe. Godkend dem, eller fjern dem med en årsag." },
      { property: "og:title", content: "Godkend emner" },
      { property: "og:description", content: "Løbende liste over emner med en god grund til at ringe. Godkend dem, eller fjern dem med en årsag." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const KEY = ["oplagte-emner"];
type Data = Awaited<ReturnType<typeof hentOplagteEmner>>;
type Regel = Data["regler"][number];
const dato = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const ALLE = "alle";

function OplagteEmnerSide() {
  const auth = useAuth();
  const erAdmin = auth.role === "admin";
  const qc = useQueryClient();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const hent = useServerFn(hentOplagteEmner);
  const godkend = useServerFn(godkendOplagte);
  const fjern = useServerFn(fjernOplagte);
  const q = useQuery({ queryKey: KEY, queryFn: () => hent(), enabled: erAdmin });
  const [arbejder, setArbejder] = useState<string | null>(null);
  const [valgt, setValgt] = useState<Set<string>>(new Set());
  const [modtager, setModtager] = useState<Record<string, string>>({});
  const [fjernAabn, setFjernAabn] = useState(false);
  const [stoejTrin, setStoejTrin] = useState(false);
  const soeg = useNyhedssoegning(erAdmin);
  const [resultat, setResultat] = useState<{ godkendt: number; sprunget: { navn: string; grund: string }[] } | null>(null);

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til Godkend emner.</div>;

  const fane: Fane = search.fane ?? "oplagte";
  const distrikt = search.distrikt ?? ALLE;
  const d = q.data;
  const alle = d ? (fane === "oplagte" ? d.a : fane === "naesten" ? d.b : fane === "senere" ? d.senere : []) : [];
  const distrikter = d ? [...new Map([...d.a, ...d.b, ...d.senere].map((e) => [e.distrikt_id, e.distrikt_navn ?? "Uden navn"])).entries()].sort((x, y) => x[1].localeCompare(y[1], "da")) : [];
  const vist = alle.filter((e) => distrikt === ALLE || e.distrikt_id === distrikt);
  const valgte = vist.filter((e) => valgt.has(e.p));
  const mangler = valgte.filter((e) => !e.saelger_aktiv && !modtager[e.p]);

  const koer = async (navn: string, f: () => Promise<void>) => {
    setArbejder(navn);
    try {
      await f();
      setValgt(new Set());
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: [...GODKEND_EMNER_KEY] })]);
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setArbejder(null);
    }
  };
  const fjernMed = (a: AfvisAarsag, stoej?: StoejAarsag) =>
    void koer("fjern", async () => {
      const r = await fjern({ data: { p: valgte.map((e) => e.p), aarsag: a, ...(stoej ? { stoej_aarsag: stoej } : {}) } });
      setFjernAabn(false); setStoejTrin(false); setResultat(null);
      toast.success(`${r.fjernet} ${r.fjernet === 1 ? "emne" : "emner"} fjernet`);
    });
  const skift = (p: string, til: boolean) => setValgt((s) => { const n = new Set(s); if (til) n.add(p); else n.delete(p); return n; });
  const saet = (ny: Soeg) => { setValgt(new Set()); void navigate({ to: ".", search: ny, replace: true }); };

  return (
    <div className="px-4 md:px-6 py-6 max-w-[1100px] mx-auto space-y-4">
      <div className="min-w-0">
        <p className="text-sm"><Link to="/admin/salesbot" className="text-primary hover:underline">SalesBot</Link></p>
        <h1 className="text-2xl font-semibold">Godkend emner</h1>
        <p className="text-sm text-muted-foreground">
          Virksomheder med en god grund til at ringe netop nu, nyeste først. Intet lægges på en liste, før du godkender, og ingen bliver kontaktet.
        </p>
      </div>

      {q.isLoading ? (
        <Card className="p-6 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</Card>
      ) : q.isError || !d ? (
        <Card className="p-6 text-sm text-destructive">Oplagte emner kunne ikke hentes: {besked(q.error)}</Card>
      ) : (
        <>
          <Card className="p-4 space-y-1 text-sm">
            <p>{frafaldTekst(d.frafald)}</p>
            <p className="text-muted-foreground">Økonomi: ikke tjekket. Reklamebeskyttede fjernes ikke, men er mærket.</p>
            {!d.hoved_aktiv && <p className="text-muted-foreground">SalesBot er slukket: der søges ikke efter nyheder, og der hentes kun nye signaler fra CVR, når du trykker på knappen under "Emner fra CVR".</p>}
          </Card>

          {soeg.data && <SkalAfklares d={soeg.data} listeKey={KEY} />}

          {resultat && (
            <Card className="p-4 text-sm space-y-1" role="status">
              <p>
                {resultat.godkendt} {resultat.godkendt === 1 ? "emne" : "emner"} er lagt på listen.{" "}
                {d.liste && <Link to="/kontaktlister/$id" params={{ id: d.liste.id }} className="text-primary underline underline-offset-2">Åbn {d.liste.navn}</Link>}
              </p>
              {resultat.sprunget.length > 0 && (
                <ul className="text-muted-foreground list-disc pl-5">
                  {resultat.sprunget.map((s, i) => <li key={i}>{s.navn}: {s.grund}</li>)}
                </ul>
              )}
            </Card>
          )}

          {d.uden_kontakt.length > 0 && (
            <Card className="p-4 text-sm">
              <h2 className="font-semibold">Godkendt, men ikke kontaktet</h2>
              <ul className="mt-2 divide-y">
                {d.uden_kontakt.map((e) => (
                  <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-2">
                    <span className="min-w-0 truncate">
                      {e.company_id ? <Link to="/virksomheder/$id" params={{ id: e.company_id }} className="text-primary hover:underline">{e.navn}</Link> : e.navn}
                      <span className="text-muted-foreground"> · {e.modtager ?? "ingen modtager"} · godkendt {dato(e.godkendt_at)}</span>
                    </span>
                    <Badge variant={e.overskredet ? "destructive" : "outline"} className="shrink-0">{e.overskredet ? "Frist overskredet" : "5 arbejdsdage"}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="tablist" aria-label="Vælg liste" className="inline-flex max-w-full flex-wrap rounded-md border p-0.5">
                {([["oplagte", `Oplagte (${d.a.length})`], ["naesten", `Næsten (${d.b.length})`], ["senere", `Kommer senere (${d.senere.length})`], ["kunder", `Kunder på vej (${d.kunder.length})`]] as const).map(([v, tekst]) => (
                  <button
                    key={v}
                    role="tab"
                    type="button"
                    aria-selected={fane === v}
                    className={`rounded px-3 py-1.5 text-sm ${fane === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    onClick={() => saet({ ...(v !== "oplagte" ? { fane: v } : {}), ...(distrikt !== ALLE && v !== "kunder" ? { distrikt } : {}) })}
                  >
                    {tekst}
                  </button>
                ))}
              </div>
              <div className={fane === "kunder" ? "hidden" : "flex items-center gap-2"}>
                <Label htmlFor="distrikt" className="text-sm text-muted-foreground">Distrikt</Label>
                <Select value={distrikt} onValueChange={(v) => saet({ ...(fane !== "oplagte" ? { fane } : {}), ...(v !== ALLE ? { distrikt: v } : {}) })}>
                  <SelectTrigger id="distrikt" className="w-[200px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALLE}>Alle distrikter</SelectItem>
                    {distrikter.map(([id, navn]) => <SelectItem key={id} value={id}>{navn}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {fane === "oplagte"
                ? "Én stærk grund, eller to forskellige. Står emnet på en ringeliste, sættes det på pause dér, når du godkender."
                : fane === "naesten"
                  ? "Én grund, som ikke er stærk nok alene. Emner på en ringeliste bliver dér og kan ikke godkendes herfra."
                  : fane === "senere"
                    ? "Flytninger og byggerier, der ligger mere end 12 måneder ude. De flytter selv til Oplagte, når der er 12 måneder til."
                    : "Nuværende kunder, der skal flytte, bygge om eller åbne en ny afdeling. De lægges aldrig på en liste, og kunden bliver ikke kontaktet herfra."}
            </p>

            {fane === "kunder" ? (
              <KunderPaaVej kunder={d.kunder} modtagere={d.modtagere} listeKey={KEY} />
            ) : vist.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">{fane === "oplagte" ? "Ingen oplagte emner lige nu." : fane === "naesten" ? "Ingen emner under Næsten lige nu." : "Ingen emner under Kommer senere lige nu."}</p>
            ) : (
              <ul className="mt-2 divide-y">
                {vist.map((e) => (
                  <li key={e.p} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-3">
                    <Checkbox className="mt-1" checked={valgt.has(e.p)} disabled={!!arbejder} aria-label={`Vælg ${e.navn}`} onCheckedChange={(v) => skift(e.p, v === true)} />
                    <div className="min-w-0 space-y-1">
                      <Emnelinje e={e} />
                      {fane !== "senere" && !e.saelger_aktiv && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-medium text-destructive">
                            {e.saelger_navn ? `${e.saelger_navn} er deaktiveret.` : "Distriktet har ingen sælger."} Vælg en modtager:
                          </span>
                          <Select value={modtager[e.p] ?? ""} onValueChange={(v) => setModtager((m) => ({ ...m, [e.p]: v }))}>
                            <SelectTrigger className="h-8 w-[220px]" aria-label={`Modtager for ${e.navn}`}><SelectValue placeholder="Vælg modtager" /></SelectTrigger>
                            <SelectContent>{d.modtagere.map((m) => <SelectItem key={m.id} value={m.id}>{m.navn}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className={fane === "kunder" ? "hidden" : "mt-3 flex flex-wrap items-center gap-3 border-t pt-3"}>
              <Button
                className={fane === "senere" ? "hidden" : undefined}
                disabled={!!arbejder || valgte.length === 0 || mangler.length > 0}
                onClick={() => void koer("godkend", async () => {
                  const r = await godkend({ data: { emner: valgte.map((e) => ({ p: e.p, modtager: e.saelger_aktiv ? null : (modtager[e.p] ?? null) })) } });
                  setResultat({ godkendt: r.godkendt, sprunget: r.sprunget });
                })}
              >
                {arbejder === "godkend" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Godkend valgte ({valgte.length})
              </Button>
              <Button variant="outline" disabled={!!arbejder || valgte.length === 0} onClick={() => setFjernAabn(true)}>Fjern valgte …</Button>
              <p className="min-w-0 text-sm text-muted-foreground">
                {fane === "senere"
                  ? "Emnerne kan godkendes, når de står under Oplagte."
                  : mangler.length > 0
                  ? `Vælg en modtager for ${mangler.length === 1 ? mangler[0]?.navn : `${mangler.length} emner`}, før du godkender.`
                  : `Emnerne lægges på ${d.liste?.navn ?? "listen"} hos distriktets sælger. Kontaktpersoner findes ikke automatisk.`}
              </p>
            </div>
          </Card>

          {soeg.data && <SenesteSoegning d={soeg.data} />}
          {soeg.data && <Nyhedssoegning d={soeg.data} />}
          {soeg.isError && <Card className="p-4 text-sm text-destructive">Søgningen efter nyheder kunne ikke hentes: {besked(soeg.error)}</Card>}
          <Regelkort d={d} />
          <Genopfriskning d={d} />
        </>
      )}

      <Dialog open={fjernAabn} onOpenChange={(o) => { if (!o) { setFjernAabn(false); setStoejTrin(false); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fjern {valgte.length === 1 ? valgte[0]?.navn : `${valgte.length} emner`}</DialogTitle>
            <DialogDescription>{stoejTrin ? "Hvad var forkert? Svaret bruges til at undgå lignende fund i de næste søgninger." : "Vælg en årsag."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {stoejTrin
              ? (Object.keys(STOEJ_AARSAGER) as StoejAarsag[]).map((a) => (
                  <Button key={a} variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" disabled={!!arbejder} onClick={() => fjernMed("stoej", a)}>
                    {STOEJ_AARSAGER[a]}
                  </Button>
                ))
              : (Object.keys(AARSAG_TEKST) as AfvisAarsag[]).map((a) => (
                  <Button
                    key={a}
                    variant="outline"
                    className="h-auto justify-start whitespace-normal py-2 text-left"
                    disabled={!!arbejder}
                    onClick={() => (a === "stoej" ? setStoejTrin(true) : fjernMed(a))}
                  >
                    <span>
                      <span className="block font-medium">{AARSAG_TEKST[a]}</span>
                      <span className="block text-xs font-normal text-muted-foreground">{AARSAG_FORKLARING[a]}</span>
                    </span>
                  </Button>
                ))}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setFjernAabn(false); setStoejTrin(false); }}>Behold</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Emnelinje({ e }: { e: OplagtEmne }) {
  const kilde = e.kilde_url && /^https?:\/\//i.test(e.kilde_url) ? e.kilde_url : null;
  return (
    <div className="min-w-0 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="font-medium text-foreground">{e.navn}</span>
        <span className="text-muted-foreground">{[e.by, e.distrikt_navn].filter(Boolean).join(" · ")}</span>
        {e.tidligere_kunde && <Badge className="bg-warning text-warning-foreground hover:bg-warning">{tidligereKundeTekst(e.seneste_koeb)}</Badge>}
      </div>
      <p>{e.grund}</p>
      {e.klasse === "senere" && <p className="text-xs font-medium">Ventes: {e.forventet ?? "tidspunkt ikke oplyst"}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <span>{e.ansatte_tekst}</span>
        <span aria-hidden>·</span>
        {kilde ? <a href={kilde} target="_blank" rel="noreferrer" className="text-primary hover:underline">Kilde</a> : <span>Ingen kilde</span>}
        <span>{e.kilde_dato ? dato(e.kilde_dato) : "dato ukendt"}</span>
        <span aria-hidden>·</span>
        <span>Reklamebeskyttet: {REKLAME_TEKST[e.reklame]}</span>
        {e.saelger_aktiv && e.saelger_navn && <><span aria-hidden>·</span><span>Til {e.saelger_navn}</span></>}
        {e.ringeliste && <Badge variant="outline">Hos bureauet: {e.ringeliste}</Badge>}
        {e.maerker.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
      </div>
      {e.advarsler.map((a) => <p key={a} className="mt-1 text-xs font-medium text-destructive">Advarsel: {a}</p>)}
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

type Handling = "fravaelg" | "marker" | "uden_vaekst";
const TOM_REGEL = { type: "kode" as "kode" | "ord", vaerdi: "", handling: "fravaelg" as Handling, maerke: "" };

function Regelkort({ d }: { d: Data }) {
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
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: [...GODKEND_EMNER_KEY] })]);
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
          {r.handling === "fravaelg" ? "fravælges" : r.handling === "uden_vaekst" ? "vækst tæller ikke" : `markeres "${r.maerke ?? ""}" (vækst tæller ikke)`}{r.note ? ` · ${r.note}` : ""}
          {""}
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
        <Foldehoved titel="Brancheregler" kort={`${fravalg} fravælger · ${d.regler.filter((r) => r.handling === "marker").length} markerer · ${d.regler.filter((r) => r.handling === "uden_vaekst").length} uden vækst`} />
        <CollapsibleContent className="pt-3 space-y-3">
          <p className="text-sm text-muted-foreground">Reglerne tjekker både adressens branche og virksomhedens hovedbranche. Ændringer gælder med det samme for listen. For markerede brancher og "Vækst tæller ikke" er vækst i antal ansatte ikke en grund til at ringe; virksomhederne kan stadig komme med på en nyhed.</p>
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
              <Select value={ny.handling} onValueChange={(v) => setNy({ ...ny, handling: v as Handling })}>
                <SelectTrigger id="r-handling" className="w-[190px]"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="fravaelg">Fravælg</SelectItem><SelectItem value="marker">Markér</SelectItem><SelectItem value="uden_vaekst">Vækst tæller ikke</SelectItem></SelectContent>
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
  const hentSignaler = useServerFn(hentCvrSignalerNu);
  const [travl, setTravl] = useState(false);
  const startet = !!d.emne_sync_fra;
  const hentNu = async () => {
    setTravl(true);
    try {
      const r = await hentSignaler();
      toast.success(r.nye ? `${r.nye} nye signaler fra CVR` : "Ingen nye signaler fra CVR");
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: [...GODKEND_EMNER_KEY] })]);
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  const skift = async () => {
    if (!startet && !window.confirm("Start kun genopfriskningen, når CRM'et er publiceret med denne ændring. Ellers hentes de nye CVR-felter ikke. Start nu?")) return;
    setTravl(true);
    try {
      await saet({ data: { start: !startet } });
      toast.success(startet ? "Genopfriskningen er stoppet" : "Genopfriskningen er startet");
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: [...GODKEND_EMNER_KEY] })]);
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
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={startet ? "outline" : "default"} disabled={travl} onClick={() => void skift()}>
              {startet ? "Stop genopfriskning af emner" : "Start genopfriskning af emner"}
            </Button>
            <Button size="sm" variant="outline" disabled={travl} onClick={() => void hentNu()}>Hent signaler fra CVR nu</Button>
          </div>
          <p className="text-muted-foreground">Signaler fra CVR hentes ellers hver morgen, når SalesBot er tændt. De koster ingenting og kontakter ingen.</p>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
