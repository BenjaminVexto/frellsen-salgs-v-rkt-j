import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getAdminAktivitet, getAdminOverblik } from "@/lib/admin-overblik.functions";
import { AKTIVITET_KOLONNER, TRAGT, periodeFor, type HandlingGruppe, type PeriodeValg } from "@/lib/admin-overblik";
import { koebenhavnDato } from "@/lib/ugens-fem";

export const Route = createFileRoute("/_authenticated/admin/overblik")({
  component: AdminOverblikPage,
  head: () => ({ meta: [{ title: "Admin-overblik — Frellsen" }] }),
});

const datoTekst = (iso: string | null) =>
  iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("da-DK", { day: "numeric", month: "short", year: "numeric" }) : "–";

const dageTekst = (n: number) => (n === 0 ? "i dag" : `${n} ${n === 1 ? "dag" : "dage"} siden`);

const DATO_ORD = { møde: "Møde", opfølgning: "Opfølgning", oprettet: "Oprettet" } as const;
const VIS_FOERST = 10;

function HandlingLinje({ g }: { g: HandlingGruppe }) {
  const [aaben, setAaben] = useState(false);
  const [alle, setAlle] = useState(false);
  const id = `handling-${g.noegle}`;
  const viste = alle ? g.sager : g.sager.slice(0, VIS_FOERST);
  const Pil = aaben ? ChevronDown : ChevronRight;
  return (
    <li className="border-b border-border last:border-0">
      <button
        type="button"
        aria-expanded={aaben}
        aria-controls={id}
        disabled={g.antal === 0}
        onClick={() => setAaben((v) => !v)}
        className="w-full grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 items-start text-left py-3 enabled:hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring rounded-sm"
      >
        <span className="min-w-0">
          <span className="font-medium">{g.titel}</span>
          {g.antal > 0 ? (
            <span className="block text-sm text-muted-foreground">
              Ældste {datoTekst(g.aeldste)} · {g.fordeling.map((f) => `${f.saelger} ${f.antal}`).join(" · ")}
            </span>
          ) : (
            <span className="block text-sm text-muted-foreground">Ingen</span>
          )}
        </span>
        <span className="flex items-center gap-1 tabular-nums font-semibold">
          {g.antal}
          {g.antal > 0 && <Pil className="h-4 w-4 text-muted-foreground" aria-hidden />}
        </span>
      </button>
      {aaben && (
        <div id={id} className="pb-3">
          <ul className="text-sm">
            {viste.map((s) => (
              <li key={s.id} className="grid grid-cols-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_auto] gap-x-4 py-1.5 border-t border-border/60">
                <Link to="/virksomheder/$id" params={{ id: s.companyId }} className="min-w-0 truncate hover:underline">
                  {s.virksomhed}
                </Link>
                <span className="min-w-0 truncate text-muted-foreground">{s.saelger}</span>
                <span className="text-muted-foreground tabular-nums sm:text-right">
                  {DATO_ORD[s.datoType]} {datoTekst(s.dato)} · {dageTekst(s.dage)}
                </span>
              </li>
            ))}
          </ul>
          {g.sager.length > VIS_FOERST && !alle && (
            <Button variant="link" size="sm" className="px-0 mt-1" onClick={() => setAlle(true)}>
              Vis alle {g.sager.length}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

const PERIODER: [PeriodeValg, string][] = [
  ["uge", "Denne uge"],
  ["maaned", "Denne måned"],
  ["30d", "Sidste 30 dage"],
  ["custom", "Brugerdefineret"],
];

function AdminOverblikPage() {
  const { role, loading: authLoading } = useAuth();
  const erAdmin = !authLoading && role === "admin";
  const [valg, setValg] = useState<PeriodeValg>("maaned");
  const [fra, setFra] = useState("");
  const [til, setTil] = useState("");
  const hentOverblik = useServerFn(getAdminOverblik);
  const hentAktivitet = useServerFn(getAdminAktivitet);

  const periode = useMemo(() => periodeFor(valg, koebenhavnDato(new Date()), fra, til), [valg, fra, til]);
  const overblik = useQuery({ queryKey: ["admin-overblik"], queryFn: () => hentOverblik(), enabled: erAdmin });
  const aktivitet = useQuery({
    queryKey: ["admin-aktivitet", periode.fra, periode.til],
    queryFn: () => hentAktivitet({ data: periode }),
    enabled: erAdmin,
    placeholderData: (forrige) => forrige,
  });

  if (!authLoading && role !== "admin") return <Navigate to="/dashboard" />;

  const o = overblik.data;
  const intetAtGoere = !!o && o.handling.every((g) => g.antal === 0);
  const hjul = (
    <div className="flex justify-center py-8">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );
  const fejl = (e: unknown) => <p className="text-sm text-destructive py-3">Kunne ikke hentes: {e instanceof Error ? e.message : "ukendt fejl"}</p>;

  return (
    <div className="px-4 md:px-8 py-6 pb-24 md:pb-8 max-w-4xl space-y-10">
      <h1 className="text-2xl md:text-3xl font-semibold">Admin-overblik</h1>

      <section aria-labelledby="kraever-handling">
        <h2 id="kraever-handling" className="text-lg font-medium mb-1">Kræver handling</h2>
        {overblik.isLoading ? hjul : overblik.error ? fejl(overblik.error) : intetAtGoere ? (
          <p className="text-sm text-muted-foreground py-2">Intet kræver handling lige nu.</p>
        ) : (
          <ul className="border-t border-border">{o?.handling.map((g) => <HandlingLinje key={g.noegle} g={g} />)}</ul>
        )}
      </section>

      <section aria-labelledby="aktivitet">
        <h2 id="aktivitet" className="text-lg font-medium mb-3">Aktivitet pr. sælger</h2>
        <div className="flex flex-wrap gap-2 items-end mb-3">
          {PERIODER.map(([k, label]) => (
            <Button key={k} size="sm" variant={valg === k ? "default" : "outline"} aria-pressed={valg === k} onClick={() => setValg(k)}>
              {label}
            </Button>
          ))}
          {valg === "custom" && (
            <div className="flex gap-2 items-end">
              <div>
                <Label htmlFor="ao-fra" className="text-xs">Fra</Label>
                <Input id="ao-fra" type="date" value={fra} onChange={(e) => setFra(e.target.value)} className="h-9" />
              </div>
              <div>
                <Label htmlFor="ao-til" className="text-xs">Til</Label>
                <Input id="ao-til" type="date" value={til} onChange={(e) => setTil(e.target.value)} className="h-9" />
              </div>
            </div>
          )}
        </div>
        {aktivitet.isLoading ? hjul : aktivitet.error ? fejl(aktivitet.error) : !aktivitet.data?.length ? (
          <p className="text-sm text-muted-foreground py-2">Ingen sælgere at vise.</p>
        ) : (
          <>
            {/* Computer: tabel */}
            <table className="hidden sm:table w-full text-sm" data-testid="aktivitet-tabel">
              <thead className="text-xs text-muted-foreground border-b border-border">
                <tr>
                  <th className="text-left font-medium py-2">Sælger</th>
                  {AKTIVITET_KOLONNER.map((k) => <th key={k.noegle} className="text-right font-medium py-2 pl-4">{k.titel}</th>)}
                  <th className="text-right font-medium py-2 pl-4">Seneste aktivitet</th>
                </tr>
              </thead>
              <tbody>
                {aktivitet.data.map((r) => (
                  <tr key={r.id} className="border-b border-border/60">
                    <td className="py-2">{r.navn}</td>
                    {AKTIVITET_KOLONNER.map((k) => (
                      <td key={k.noegle} className={`py-2 pl-4 text-right tabular-nums ${r.tal[k.noegle] === 0 ? "text-muted-foreground" : ""}`}>{r.tal[k.noegle]}</td>
                    ))}
                    <td className="py-2 pl-4 text-right tabular-nums text-muted-foreground">{datoTekst(r.seneste)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Mobil: linjer */}
            <ul className="sm:hidden border-t border-border text-sm" data-testid="aktivitet-linjer">
              {aktivitet.data.map((r) => (
                <li key={r.id} className="py-2.5 border-b border-border/60">
                  <div className="font-medium">{r.navn}</div>
                  <div className="text-muted-foreground">
                    {AKTIVITET_KOLONNER.map((k) => `${k.titel} ${r.tal[k.noegle]}`).join(" · ")}
                  </div>
                  <div className="text-muted-foreground">Seneste aktivitet {datoTekst(r.seneste)}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-labelledby="fra-moede">
        <h2 id="fra-moede" className="text-lg font-medium mb-3">Fra møde til kunde</h2>
        {overblik.isLoading ? hjul : overblik.error ? fejl(overblik.error) : o && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
            {TRAGT.map((t) => (
              <Link key={t.noegle} to="/salgsmuligheder" className="block rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                <span className="block text-sm text-muted-foreground">{t.titel}</span>
                <span className="block text-2xl font-semibold tabular-nums">{o.tragt[t.noegle]}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {!!o?.drift.length && (
        <section aria-labelledby="drift">
          <h2 id="drift" className="text-lg font-medium mb-1">Drift</h2>
          <ul className="border-t border-border text-sm">
            {o.drift.map((d) => (
              <li key={d.noegle} className="py-2.5 border-b border-border/60">
                {d.til ? <Link to={d.til} className="hover:underline">{d.tekst}</Link> : d.tekst}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
