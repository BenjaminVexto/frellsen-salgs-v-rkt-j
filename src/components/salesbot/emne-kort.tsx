import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { REKLAME_TEKST } from "@/lib/salesbot/emner";
import { tidligereKundeTekst } from "@/lib/salesbot/oplagte";
import { SLAGS_TEKST, fornavn, synligeMaerker, tidspunktOverskrift, type Kort, type Slags } from "@/lib/salesbot/godkend-visning";

/**
 * Ét kort pr. emne på "Godkend emner". Kun visning: kortet beregner intet og kalder ingen funktioner selv;
 * siden får besked om, hvad der blev trykket på.
 */

const dag = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "short", year: "numeric" });
const link = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
// Farven står aldrig alene: slagsen står altid som tekst ved siden af prikken.
const FARVE: Record<Slags, { tekst: string; prik: string }> = {
  oplagt: { tekst: "text-primary", prik: "bg-primary" },
  kunde: { tekst: "text-[color-mix(in_oklab,var(--success),black_30%)]", prik: "bg-success" },
  afklares: { tekst: "text-[color-mix(in_oklab,var(--warning),black_50%)]", prik: "bg-warning" },
  senere: { tekst: "text-muted-foreground", prik: "bg-muted-foreground" },
  hold: { tekst: "text-muted-foreground", prik: "bg-muted-foreground" },
};
/** Mindst 44 px høje på mobil. */
export const KNAP = "min-h-11 md:min-h-9";

function Kilde({ url, dato }: { url: string | null; dato: string | null }) {
  const u = link(url);
  return (
    <span>
      {u ? <a href={u} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">Kilde</a> : "Ingen kilde"}
      {dato ? ` ${dag(dato)}` : ""}
    </span>
  );
}

export type KortProps = {
  kort: Kort;
  travl: boolean;
  fejl?: string | undefined;
  /** "Vælg flere" er slået til, og kortet kan vælges. */
  valgbar: boolean;
  valgt: boolean;
  onValg: (til: boolean) => void;
  modtagere: { id: string; navn: string }[];
  modtager: string;
  onModtager: (id: string) => void;
  onGodkend: () => void;
  onFjern: () => void;
  onBesked: () => void;
  onVaelgVirksomhed: () => void;
};

export function EmneKort(p: KortProps) {
  const { kort: k } = p;
  const [flere, setFlere] = useState(false);
  const farve = FARVE[k.slags];
  const emne = "emne" in k ? k.emne : null;
  const kunde = k.slags === "kunde" ? k.kunde : null;
  const uklar = k.slags === "afklares" ? k.uklar : null;
  const konto = kunde?.konti.find((x) => x.id === kunde.foreslaaet) ?? kunde?.konti[0] ?? null;
  const maerker = emne ? synligeMaerker(emne) : { synlige: [...(kunde?.maerker ?? []), ...(k.slags !== "oplagt" && !(kunde ?? uklar)?.kilde_dato ? ["Kilden har ingen dato"] : [])], oevrige: [] };
  const manglerModtager = k.slags === "oplagt" && !!emne && !emne.saelger_aktiv;
  const prik = <span aria-hidden className="text-muted-foreground"> · </span>;

  return (
    <article aria-label={k.navn} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-lg border bg-card p-4 md:p-5">
      {p.valgbar ? (
        <Checkbox className="mt-1" checked={p.valgt} disabled={p.travl} aria-label={`Vælg ${k.navn}`} onCheckedChange={(v) => p.onValg(v === true)} />
      ) : <span />}
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide ${farve.tekst}`}>
            <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${farve.prik}`} />{SLAGS_TEKST[k.slags]}
          </p>
          <p className={`text-sm font-semibold ${k.tidspunkt ? "text-foreground" : "text-muted-foreground"}`}>{tidspunktOverskrift(k.tidspunkt)}</p>
        </div>

        <h2 className="break-words text-lg font-semibold leading-snug">
          {konto ? <Link to="/virksomheder/$id" params={{ id: konto.id }} className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{k.navn}</Link> : k.navn}
        </h2>
        <p className="break-words text-base">{k.grund.replace(/[.\s]+$/, "")}.</p>

        <p className="text-sm text-muted-foreground md:truncate">
          {emne && <>
            {[emne.by, emne.distrikt_navn].filter(Boolean).join(", ") || "Ukendt by"}{prik}{emne.ansatte_tekst}{prik}<Kilde url={emne.kilde_url} dato={emne.kilde_dato} />
            {emne.saelger_aktiv && emne.saelger_navn && <>{prik}Til {emne.saelger_navn}</>}
          </>}
          {kunde && <>
            {konto?.by ?? "Ukendt by"}{prik}<Kilde url={kunde.kilde_url} dato={kunde.kilde_dato} />
            {prik}Seneste køb {konto?.seneste_koeb ? dag(konto.seneste_koeb) : "ukendt"}
            {prik}{konto?.ansvarlig ? `${konto.ansvarlig.rolle}: ${konto.ansvarlig.navn}${konto.ansvarlig.aktiv ? "" : " (deaktiveret)"}` : "Ingen ansvarlig"}
          </>}
          {uklar && <>{uklar.by ?? "Ukendt by"}{prik}<Kilde url={uklar.kilde_url} dato={uklar.kilde_dato} />{prik}Navn og by passer ikke på præcis én virksomhed</>}
        </p>

        {(maerker.synlige.length > 0 || emne?.tidligere_kunde) && (
          <div className="flex flex-wrap gap-1.5">
            {emne?.tidligere_kunde && <Badge className="bg-warning text-warning-foreground hover:bg-warning">{tidligereKundeTekst(emne.seneste_koeb)}</Badge>}
            {maerker.synlige.map((m) => <Badge key={m} variant="outline" className="whitespace-normal text-left">{m}</Badge>)}
          </div>
        )}
        {emne?.advarsler.map((a) => <p key={a} className="text-sm font-medium text-destructive">Advarsel: {a}</p>)}

        {manglerModtager && emne && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{emne.saelger_navn ? `${emne.saelger_navn} er deaktiveret.` : "Distriktet har ingen sælger."} Vælg en modtager:</span>
            <Select value={p.modtager} onValueChange={p.onModtager}>
              <SelectTrigger className={`w-[220px] max-w-full ${KNAP}`} aria-label={`Modtager for ${k.navn}`}><SelectValue placeholder="Vælg modtager" /></SelectTrigger>
              <SelectContent>{p.modtagere.map((m) => <SelectItem key={m.id} value={m.id}>{m.navn}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}

        {p.fejl && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{p.fejl}</p>}

        <Collapsible open={flere} onOpenChange={setFlere}>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {k.slags === "oplagt" && (
              <Button className={KNAP} disabled={p.travl || (manglerModtager && !p.modtager)} onClick={p.onGodkend}>
                {p.travl && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Godkend
              </Button>
            )}
            {kunde && <Button className={KNAP} disabled={p.travl} onClick={p.onBesked}>Giv besked til {fornavn(konto?.ansvarlig?.aktiv ? konto.ansvarlig.navn : "") || "sælger"}</Button>}
            {uklar && <Button className={KNAP} disabled={p.travl} onClick={p.onVaelgVirksomhed}>Vælg virksomhed</Button>}
            <Button variant="outline" className={KNAP} disabled={p.travl} onClick={p.onFjern}>Fjern</Button>
            <CollapsibleTrigger className={`group ml-auto inline-flex items-center gap-1 rounded-sm px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${KNAP}`}>
              Flere oplysninger<ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-t pt-3 text-sm">
              {emne && <>
                <dt className="text-muted-foreground">Adresse</dt><dd className="break-words">{[emne.adresse, [emne.postnr, emne.by].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "Ukendt"}</dd>
                <dt className="text-muted-foreground">CVR-nummer</dt><dd>{emne.cvr}</dd>
                <dt className="text-muted-foreground">P-nummer</dt><dd>{emne.p}</dd>
                <dt className="text-muted-foreground">Reklamebeskyttet</dt><dd>{REKLAME_TEKST[emne.reklame]}</dd>
                <dt className="text-muted-foreground">Distriktets sælger</dt><dd>{emne.saelger_navn ? `${emne.saelger_navn}${emne.saelger_aktiv ? "" : " (deaktiveret)"}` : "Ingen"}</dd>
                <dt className="text-muted-foreground">Seneste fund</dt><dd>{dag(emne.nyeste)}</dd>
                {maerker.oevrige.length > 0 && <><dt className="text-muted-foreground">Bemærk</dt><dd className="break-words">{maerker.oevrige.join(" · ")}</dd></>}
              </>}
              {kunde && <>
                <dt className="text-muted-foreground">Kundekort</dt>
                <dd>
                  <ul className="space-y-1">
                    {kunde.konti.map((x) => (
                      <li key={x.id} className="break-words">
                        <Link to="/virksomheder/$id" params={{ id: x.id }} className="text-primary underline-offset-2 hover:underline">{x.navn}</Link>
                        <span className="text-muted-foreground">{x.by ? `, ${x.by}` : ""} · {x.kundetype} · seneste køb {x.seneste_koeb ? dag(x.seneste_koeb) : "ukendt"} · {x.ansvarlig ? `${x.ansvarlig.rolle}: ${x.ansvarlig.navn}` : "ingen ansvarlig"}</span>
                        {x.id === kunde.foreslaaet && kunde.konti.length > 1 && <Badge variant="outline" className="ml-2">Foreslået</Badge>}
                        {x.udbud && <Badge variant="outline" className="ml-2">Udbud</Badge>}
                      </li>
                    ))}
                  </ul>
                </dd>
                <dt className="text-muted-foreground">Fundet</dt><dd>{dag(kunde.fundet_at)}</dd>
              </>}
              {uklar && <>
                <dt className="text-muted-foreground">Mulige virksomheder</dt>
                <dd className="break-words">{uklar.forslag.length ? uklar.forslag.map((f) => `${f.navn}${f.by ? `, ${f.by}` : ""} (CVR ${f.cvr})`).join(" · ") : "Ingen forslag – skriv CVR-nummeret under Vælg virksomhed"}</dd>
                {uklar.proevet?.length ? (<><dt className="text-muted-foreground">SalesBot har prøvet</dt><dd className="break-words">{uklar.proevet.join(" · ")}</dd></>) : null}
                <dt className="text-muted-foreground">Fundet</dt><dd>{dag(uklar.oprettet_at)}</dd>
              </>}
            </dl>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </article>
  );
}
