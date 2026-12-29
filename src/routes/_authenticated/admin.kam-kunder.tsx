import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { hentKamKunder, saetKamKunde, soegKamKunde } from "@/lib/kam.functions";
import { filtrerKamKunder, kamKundeAntal, type KamKundeLinje } from "@/lib/kam";

type Soeg = { q?: string; kam?: string; aarsag?: string; kilde?: string; side?: number };
const tekst = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : undefined);

export const Route = createFileRoute("/_authenticated/admin/kam-kunder")({
  component: Side,
  validateSearch: (s: Record<string, unknown>): Soeg => {
    const side = Number(s["side"]);
    return {
      ...(tekst(s["q"]) ? { q: tekst(s["q"]) } : {}),
      ...(tekst(s["kam"]) ? { kam: tekst(s["kam"]) } : {}),
      ...(tekst(s["aarsag"]) ? { aarsag: tekst(s["aarsag"]) } : {}),
      ...(tekst(s["kilde"]) ? { kilde: tekst(s["kilde"]) } : {}),
      ...(Number.isInteger(side) && side > 1 ? { side } : {}),
    };
  },
  head: () => ({
    meta: [
      { title: "KAM-kunder | Frellsen CRM" },
      { name: "description", content: "Kunder med KAM: hvem der har dem, hvorfor, og om det er sat automatisk." },
      { property: "og:title", content: "KAM-kunder | Frellsen CRM" },
      { property: "og:description", content: "Kunder med KAM: hvem der har dem, hvorfor, og om det er sat automatisk." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const PR_SIDE = 50;
const ALLE = "__alle";
const kr = (n: number) => `${Math.round(n).toLocaleString("da-DK")} kr.`;
const KILDE: Record<KamKundeLinje["kilde"], string> = { auto: "Automatisk", os: "Sat af os", aftale: "Fra aftale" };
type Handling = { handling: "kam"; kam_user_id: string } | { handling: "ingen" } | { handling: "system" };

function Side() {
  const soeg = Route.useSearch();
  const navigate = Route.useNavigate();
  const qc = useQueryClient();
  const hent = useServerFn(hentKamKunder);
  const gem = useServerFn(saetKamKunde);
  const q = useQuery({ queryKey: ["kam-kunder"], queryFn: () => hent() });
  const [optaget, setOptaget] = useState<string | null>(null);
  const [tilfoej, setTilfoej] = useState(false);
  const [fritekst, setFritekst] = useState(soeg.q ?? "");
  useEffect(() => {
    const t = setTimeout(() => {
      if ((soeg.q ?? "") !== fritekst.trim()) void navigate({ to: ".", search: (p) => ({ ...p, q: fritekst.trim() || undefined, side: undefined }), replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [fritekst, soeg.q, navigate]);

  const linjer = q.data?.linjer ?? [];
  const kam = q.data?.kam ?? [];
  const navn = (id: string | null) => kam.find((k) => k.id === id)?.navn ?? "Ukendt";
  const valgbare = kam.slice(0, 2);
  const antal = useMemo(() => kamKundeAntal(linjer), [linjer]);
  const aarsager = useMemo(() => [...new Set(linjer.map((l) => l.aarsag).filter(Boolean))].sort((a, b) => a.localeCompare(b, "da")), [linjer]);
  const viste = useMemo(() => filtrerKamKunder(linjer, soeg), [linjer, soeg]);
  const sider = Math.max(1, Math.ceil(viste.length / PR_SIDE));
  const side = Math.min(soeg.side ?? 1, sider);
  const paaSiden = viste.slice((side - 1) * PR_SIDE, side * PR_SIDE);
  const saet = (del: Partial<Soeg>) => void navigate({ to: ".", search: (p) => ({ ...p, ...del, side: del.side }), replace: true });

  const opfrisk = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["kam-kunder"] }), qc.invalidateQueries({ queryKey: ["virksomhed-kam"] }), qc.invalidateQueries({ queryKey: ["kam-liste"] })]);
  };
  const udfoer = async (companyId: string, h: Handling, besked: string, forrige?: KamKundeLinje | null) => {
    setOptaget(companyId);
    try {
      await gem({ data: { company_id: companyId, ...h } });
      await opfrisk();
      toast.success(besked, {
        action: {
          label: "Fortryd",
          onClick: () => {
            const f = forrige && forrige.kilde !== "aftale" ? { kam_user_id: forrige.uden_kam ? null : forrige.kam_id, ingen_kam: forrige.uden_kam, sat_af_os: forrige.kilde === "os" } : null;
            void gem({ data: { company_id: companyId, handling: "gendan", forrige: f } })
              .then(opfrisk)
              .then(() => toast.success("Fortrudt"))
              .catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Kunne ikke fortryde"));
          },
        },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme");
    } finally {
      setOptaget(null);
    }
  };

  const tal = [
    ...valgbare.map((k) => ({ noegle: k.id, label: k.navn, n: antal.pr[k.id] ?? 0 })),
    { noegle: "uden", label: "Uden KAM", n: antal.uden },
  ];

  return (
    <div className="p-4 md:p-6 pb-24 md:pb-6 space-y-4 max-w-6xl">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <h1 className="text-xl font-semibold truncate">KAM-kunder</h1>
        <Button size="sm" onClick={() => setTilfoej(true)}><Plus className="h-4 w-4" />Tilføj kunde</Button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {tal.map((t) => {
          const valgt = soeg.kam === t.noegle;
          return (
            <button
              key={t.noegle}
              type="button"
              aria-pressed={valgt}
              onClick={() => saet({ kam: valgt ? undefined : t.noegle })}
              className={`rounded-lg border p-3 text-left transition-colors ${valgt ? "border-primary bg-accent" : "bg-card hover:bg-accent/50"}`}
            >
              <div className="text-2xl font-semibold tabular-nums">{t.n.toLocaleString("da-DK")}</div>
              <div className="text-xs text-muted-foreground truncate">{t.label}</div>
            </button>
          );
        })}
      </div>

      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_200px_170px]">
        <Input value={fritekst} onChange={(e) => setFritekst(e.target.value)} placeholder="Søg på navn, CVR eller by" aria-label="Søg" />
        <Select value={soeg.aarsag ?? ALLE} onValueChange={(v) => saet({ aarsag: v === ALLE ? undefined : v })}>
          <SelectTrigger aria-label="Årsag"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALLE}>Alle årsager</SelectItem>
            {aarsager.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={soeg.kilde ?? ALLE} onValueChange={(v) => saet({ kilde: v === ALLE ? undefined : v })}>
          <SelectTrigger aria-label="Automatisk eller sat af os"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALLE}>Alle</SelectItem>
            <SelectItem value="auto">Automatisk</SelectItem>
            <SelectItem value="os">Sat af os</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card className="p-0 overflow-hidden">
        {q.isLoading ? (
          <div className="p-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : q.error ? (
          <p className="p-4 text-sm text-destructive">{(q.error as Error).message}</p>
        ) : !paaSiden.length ? (
          <p className="p-4 text-sm text-muted-foreground">Ingen kunder.</p>
        ) : (
          <ul className="divide-y">
            {paaSiden.map((l) => {
              const travl = optaget === l.konto_id;
              return (
                <li key={`${l.niveau}:${l.noegle}`} className="p-3 grid gap-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_auto] md:items-center text-sm">
                  <div className="min-w-0">
                    {l.konto_id ? (
                      <Link to="/virksomheder/$id" params={{ id: l.konto_id }} className="font-medium hover:underline block truncate">{l.navn}</Link>
                    ) : (
                      <span className="font-medium block truncate">{l.navn}</span>
                    )}
                    <div className="text-xs text-muted-foreground truncate">
                      {[l.by, l.niveau === "cvr" ? `CVR ${l.noegle}` : null].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="truncate">{l.uden_kam ? <span className="text-muted-foreground">Uden KAM</span> : navn(l.kam_id)}</div>
                    <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5">
                      <span className="truncate">{l.aarsag || "—"}</span>
                      <Badge variant="outline" className="font-normal text-[10px] py-0 px-1.5">{KILDE[l.kilde]}</Badge>
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="tabular-nums">{kr(l.oms)}</div>
                    <div className="text-xs text-muted-foreground truncate" title={l.saelgere.join(", ")}>{l.saelgere.join(", ") || "Ingen sælger"}</div>
                  </div>
                  {l.konto_id && (
                    <div className="flex flex-wrap gap-1.5 md:justify-end">
                      {valgbare.filter((k) => l.uden_kam || k.id !== l.kam_id || l.kilde === "aftale").map((k) => (
                        <Button key={k.id} size="sm" variant="outline" disabled={travl} onClick={() => udfoer(l.konto_id!, { handling: "kam", kam_user_id: k.id }, `${l.navn}: ${k.navn}`, l)}>
                          {k.navn.split(" ")[0]}
                        </Button>
                      ))}
                      {!l.uden_kam && (
                        <Button size="sm" variant="ghost" disabled={travl} onClick={() => udfoer(l.konto_id!, { handling: "ingen" }, `${l.navn}: uden KAM`, l)}>Fjern KAM</Button>
                      )}
                      {l.kilde === "os" && (
                        <Button size="sm" variant="ghost" disabled={travl} onClick={() => udfoer(l.konto_id!, { handling: "system" }, `${l.navn}: systemet bestemmer`, l)}>Lad systemet bestemme</Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{viste.length.toLocaleString("da-DK")} kunder</span>
        {sider > 1 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={side <= 1} onClick={() => saet({ side: side - 1 })}>Forrige</Button>
            <span>Side {side} af {sider}</span>
            <Button size="sm" variant="outline" disabled={side >= sider} onClick={() => saet({ side: side + 1 })}>Næste</Button>
          </div>
        )}
      </div>

      <TilfoejKunde
        aaben={tilfoej}
        luk={() => setTilfoej(false)}
        kam={valgbare}
        vaelg={(c, k) => {
          setTilfoej(false);
          const forrige = linjer.find((l) => l.konto_id === c.id) ?? null;
          void udfoer(c.id, { handling: "kam", kam_user_id: k.id }, `${c.navn}: ${k.navn}`, forrige);
        }}
      />
    </div>
  );
}

type Fundet = { id: string; navn: string; cvr: string | null; by: string | null; offentlig: boolean };

function TilfoejKunde({ aaben, luk, kam, vaelg }: { aaben: boolean; luk: () => void; kam: { id: string; navn: string }[]; vaelg: (c: Fundet, k: { id: string; navn: string }) => void }) {
  const soeg = useServerFn(soegKamKunde);
  const [q, setQ] = useState("");
  const [fund, setFund] = useState<Fundet[]>([]);
  const [henter, setHenter] = useState(false);
  useEffect(() => {
    if (!aaben) return;
    const s = q.trim();
    if (s.length < 2) {
      setFund([]);
      return;
    }
    let aktiv = true;
    setHenter(true);
    const t = setTimeout(() => {
      soeg({ data: { q: s } })
        .then((r) => { if (aktiv) setFund(r as Fundet[]); })
        .catch((e: unknown) => { if (aktiv) toast.error(e instanceof Error ? e.message : "Søgningen fejlede"); })
        .finally(() => { if (aktiv) setHenter(false); });
    }, 300);
    return () => { aktiv = false; clearTimeout(t); };
  }, [q, aaben, soeg]);
  return (
    <Dialog open={aaben} onOpenChange={(o) => { if (!o) luk(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Tilføj kunde</DialogTitle></DialogHeader>
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Søg på navn, CVR eller by" aria-label="Søg kunde" />
        <ul className="divide-y max-h-[50vh] overflow-y-auto">
          {henter && <li className="p-3 flex justify-center"><Loader2 className="h-4 w-4 animate-spin" /></li>}
          {!henter && q.trim().length >= 2 && !fund.length && <li className="p-3 text-sm text-muted-foreground">Ingen kunder fundet.</li>}
          {fund.map((c) => (
            <li key={c.id} className="py-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-sm">
              <div className="min-w-0">
                <div className="font-medium truncate">{c.navn}</div>
                <div className="text-xs text-muted-foreground truncate">{[c.by, c.cvr ? `CVR ${c.cvr}` : null].filter(Boolean).join(" · ") || "—"}</div>
              </div>
              {c.offentlig ? (
                <span className="text-xs text-muted-foreground">Offentlig</span>
              ) : (
                <div className="flex gap-1.5">
                  {kam.map((k) => <Button key={k.id} size="sm" variant="outline" onClick={() => vaelg(c, k)}>{k.navn.split(" ")[0]}</Button>)}
                </div>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
