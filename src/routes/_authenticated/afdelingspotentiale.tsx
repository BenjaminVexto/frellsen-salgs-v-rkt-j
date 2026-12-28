import { Checkbox } from "@/components/ui/checkbox";
import { hentAlle } from "@/lib/hent-alle";
import { PenhedDaekning, hentPenhedDaekning } from "@/components/penhed-daekning";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAfdeling } from "@/contexts/afdeling-context";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Lightbulb,
  Download,
  Loader2,
  Search,
  TrendingUp,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { cvrSearchTwins } from "@/lib/cvr-lookup.functions";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/afdelingspotentiale")({
  component: SalgsintelligensPage,
});

type Tab = "mersalg" | "tvillinger";

function SalgsintelligensPage() {
  const auth = useAuth();
  const [tab, setTab] = useState<Tab>("mersalg");
  if (auth.loading) return null;
  if (!auth.maaSeAfdelingspotentiale) {
    return (
      <div className="p-6 text-sm text-muted-foreground">Du har ikke adgang til Afdelingspotentiale.</div>
    );
  }

  const tabs: { key: Tab; label: string }[] = [
    { key: "mersalg", label: "Flere afdelinger" },
    { key: "tvillinger", label: "Tvillinger" },
  ];

  return (
    <div className="px-4 md:px-6 py-6 max-w-[1400px] mx-auto pb-24 md:pb-6">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <span className="relative inline-flex h-6 w-6 items-center justify-center">
            <span className="absolute inset-0 rounded-full bg-warning/30 blur-md animate-pulse" aria-hidden="true" />
            <Lightbulb className="relative h-6 w-6 text-warning drop-shadow-[0_0_6px_var(--warning)]" />
          </span>
          Afdelingspotentiale
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Find skjulte salgsmuligheder i din portefølje.
        </p>
      </div>

      <div className="flex overflow-x-auto scrollbar-hide border-b border-border mb-4">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex-shrink-0 px-4 py-2 text-sm whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.key
                ? "border-primary text-primary font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "mersalg" && <HorisontalMersalg />}
      {tab === "tvillinger" && <Tvillinger />}
    </div>
  );
}

/* ---------- shared helpers ---------- */

function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [header.map(esc).join(";")];
  for (const r of rows) lines.push(r.map(esc).join(";"));
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

type Profile = { id: string; full_name: string };
function useProfiles() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  useEffect(() => {
    supabase
      .from("profiles")
      .select("id, full_name")
      .eq("is_active", true)
      .then(({ data }) => setProfiles((data ?? []) as Profile[]));
  }, []);
  const map = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of profiles) m.set(p.id, p.full_name);
    return m;
  }, [profiles]);
  return { profiles, map };
}

/* ---------- TAB 1: Horisontal mersalg ---------- */

type MersalgRow = {
  company_id: string;
  cvr: string;
  name: string;
  city: string | null;
  potential: number;
  daekket: number;
  penheder_total: number;
  assigned_to: string | null;
  antal_kundenumre: number;
  afdeling_nr: number;
  ansatte_ikke_daekket: number | null;
  ansatte_total: number | null;
  max_ansatte_ikke_daekket: number | null;
  uden_tal_ikke_daekket: number;
  uden_tal_total: number;
  offentlig: boolean;
};

function AnsatteCelle({ sum, udenTal }: { sum: number | null; udenTal: number }) {
  if (sum == null) return <>–</>;
  return (
    <>
      ~{sum.toLocaleString("da-DK")} ansatte
      {udenTal > 0 && (
        <div className="text-xs text-muted-foreground font-normal">({udenTal} uden tal)</div>
      )}
    </>
  );
}

/** Flammen vises når en ikke-dækket, aktiv P-enhed har mindst så mange ansatte. */
const FLAMME_MIN_ANSATTE_PR_ENHED = 25;

type PenhedRow = {
  p_number: string;
  penhed_navn: string | null;
  address: string | null;
  zip: string | null;
  city: string | null;
  match_status: string;
};

function HorisontalMersalg() {
  const { profiles, map: profileMap } = useProfiles();
  const { afdelingFilter } = useAfdeling();
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<MersalgRow[]>([]);
  const [seller, setSeller] = useState<string>("__all");
  const [minPot, setMinPot] = useState<number>(0);
  const [visUdenTal, setVisUdenTal] = useState(true);
  const [visOffentlige, setVisOffentlige] = useState(false);
  const [didAnalyze, setDidAnalyze] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, PenhedRow[]>>({});
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [ansvarlig, setAnsvarlig] = useState<string>("__all");
  const [visIkkeRelevante, setVisIkkeRelevante] = useState(false);
  const [aabneOpp, setAabneOpp] = useState<Map<string, Set<string>>>(new Map());
  const [aabneAntal, setAabneAntal] = useState<Map<string, number>>(new Map());

  async function hentAabne() {
    const data = await hentAlle((f, t) =>
      (supabase as any)
        .from("sales_opportunities")
        .select("company_id, assigned_to, p_nummer")
        .not("p_nummer", "is", null)
        .not("status_v2", "in", "(vundet,tabt)")
        .order("id")
        .range(f, t),
    ).catch(() => [] as any[]);
    const s = new Map<string, Set<string>>();
    const n = new Map<string, number>();
    for (const o of (data ?? []) as any[]) {
      n.set(o.company_id, (n.get(o.company_id) ?? 0) + 1);
      if (!s.has(o.company_id)) s.set(o.company_id, new Set());
      if (o.assigned_to) s.get(o.company_id)!.add(o.assigned_to);
    }
    setAabneOpp(s);
    setAabneAntal(n);
  }

  async function analyse() {
    setLoading(true);
    try {
      const { data, error } = await hentAlle((f, t) =>
        supabase
          .from("salgsintelligens_mersalg_v2" as any)
          .select(
            "company_id, cvr, name, city, potential, daekket, penheder_total, assigned_to, antal_kundenumre, afdeling_nr, ansatte_ikke_daekket, ansatte_total, max_ansatte_ikke_daekket, uden_tal_ikke_daekket, uden_tal_total, offentlig",
          )
          .order("ansatte_ikke_daekket", { ascending: false, nullsFirst: false })
          .order("potential", { ascending: false })
          .order("company_id")
          .range(f, t) as any,
        2000,
      ).then((rows) => ({ data: rows, error: null as any }), (error) => ({ data: null, error }));

      if (error) {
        toast.error("Kunne ikke hente data: " + error.message);
        return;
      }

      const mapped = ((data ?? []) as any[]) as MersalgRow[];
      setRows(mapped);
      await hentAabne();
      setDidAnalyze(true);
      if (mapped.length === 0) {
        toast.warning(
          "Ingen P-enheder med potentiale fundet. Kør 'Synkronisér CVR P-enheder' på admin-overblikket først.",
          { duration: 8000 },
        );
      } else {
        toast.success(`Fandt ${mapped.length} virksomheder med ubearbejdede adresser.`);
      }
    } catch (e: any) {
      toast.error("Fejl ved analyse: " + (e?.message ?? String(e)));
    } finally {
      setLoading(false);
    }
  }

  async function fetchMissing(cvr: string): Promise<PenhedRow[]> {
    const { data, error } = await supabase
      .from("salgsintelligens_penhed_status_v2" as any)
      .select("p_number, penhed_navn, address, zip, city, match_status")
      .eq("cvr", cvr)
      .eq("match_status", "none");
    if (error) throw new Error(error.message);
    return ((data ?? []) as any[]) as PenhedRow[];
  }

  function toggleRow(key: string) {
    setExpanded((cur) => (cur === key ? null : key));
  }

  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (afdelingFilter != null && r.afdeling_nr !== afdelingFilter) return false;
        if (!visOffentlige && r.offentlig) return false;
        if (r.ansatte_ikke_daekket == null) {
          if (!visUdenTal) return false;
        } else if (r.ansatte_ikke_daekket < minPot) return false;
        if (ansvarlig === "__none" && (aabneAntal.get(r.company_id) ?? 0) > 0) return false;
        if (ansvarlig !== "__all" && ansvarlig !== "__none" && !aabneOpp.get(r.company_id)?.has(ansvarlig)) return false;
        if (seller !== "__all") {
          if (seller === "__none" && r.assigned_to) return false;
          if (seller !== "__none" && r.assigned_to !== seller) return false;
        }
        return true;
      }),
    [rows, seller, minPot, visUdenTal, visOffentlige, ansvarlig, aabneOpp, aabneAntal, afdelingFilter],
  );

  async function exportCsv() {
    setExporting(true);
    try {
      const out: (string | number | null)[][] = [];
      for (const r of filtered) {
        const list = await hentPenhedDaekning(r.cvr, r.afdeling_nr);
        const saelger = r.assigned_to ? profileMap.get(r.assigned_to) ?? "" : "";
        for (const p of list) {
          out.push([
            r.name,
            r.cvr,
            saelger,
            p.p_number,
            p.address ?? "",
            p.zip ?? "",
            p.city ?? "",
            p.ansatte_interval ?? "",
            p.ansatte_estimat ?? "",
            p.daekket ? "ja" : "nej",
            p.link_delivery_no ?? "",
          ]);
        }
      }
      downloadCsv(
        "horisontal-mersalg",
        ["Virksomhed", "CVR", "Sælger", "P-nummer", "Adresse", "Postnr", "By", "Ansatte interval", "Ansatte estimat", "Dækket", "Visma-kundenr"],
        out,
      );
    } catch (e: any) {
      toast.error("Kunne ikke eksportere: " + (e?.message ?? String(e)));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 bg-muted/30">
        <p className="text-sm">
          Find aktive CVR-produktionsenheder hos eksisterende kunder, som vi ikke
          leverer til. Offentlige myndigheder (CVR-virksomhedsform eller udbudskunde),
          interne selskaber og personaleforeninger er skjult som standard.
        </p>
      </Card>

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[200px]">
            <Label className="text-xs mb-1.5 block">Sælger</Label>
            <Select value={seller} onValueChange={setSeller}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">Alle sælgere</SelectItem>
                <SelectItem value="__none">Ikke tildelt</SelectItem>
                {profiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[200px]">
            <Label className="text-xs mb-1.5 block">Ansvarlig</Label>
            <Select value={ansvarlig} onValueChange={setAnsvarlig}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">Alle</SelectItem>
                <SelectItem value="__none">Uden ansvarlig</SelectItem>
                {profiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="w-[160px]">
            <Label className="text-xs mb-1.5 block">Min. potentiale</Label>
            <Select value={String(minPot)} onValueChange={(v) => setMinPot(Number(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {[0, 10, 25, 50, 100, 200].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n === 0 ? "Alle" : `${n}+ ansatte`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
            <Checkbox checked={visUdenTal} onCheckedChange={(v) => setVisUdenTal(v === true)} />
            Vis også uden ansattetal
          </label>
          <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
            <Checkbox checked={visOffentlige} onCheckedChange={(v) => setVisOffentlige(v === true)} />
            Vis offentlige
          </label>
          <label className="flex items-center gap-2 text-sm pb-2">
            <Checkbox checked={visIkkeRelevante} onCheckedChange={(v) => setVisIkkeRelevante(v === true)} />
            Vis ikke relevante
          </label>
          <Button onClick={analyse} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <TrendingUp className="h-4 w-4 mr-1.5" />}
            Analysér
          </Button>
        </div>
      </Card>

      {didAnalyze && (
        <>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-sm text-muted-foreground">
              {filtered.length} virksomheder med potentiale
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={exportCsv}
              disabled={!filtered.length || exporting}
            >
              {exporting ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <Download className="h-4 w-4 mr-1.5" />
              )}
              Eksportér CSV
            </Button>
          </div>

          <Card>
            {filtered.length === 0 ? (
              <div className="p-8 text-sm text-muted-foreground text-center">
                Ingen virksomheder matcher.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="w-8" />
                      <th className="text-left px-4 py-2.5">Virksomhed</th>
                      <th className="text-left px-4 py-2.5">By</th>
                      <th className="text-right px-4 py-2.5">Dækket</th>
                      <th className="text-right px-4 py-2.5">P-enheder</th>
                      <th className="text-right px-4 py-2.5">Ansatte i alt</th>
                      <th className="text-right px-4 py-2.5">Potentiale</th>
                      <th className="text-left px-4 py-2.5">Sælger</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => {
                      const rowKey = `${r.afdeling_nr}:${r.cvr}`;
                      const isOpen = expanded === rowKey;
                      return (
                        <Fragment key={r.cvr + r.company_id}>
                          <tr
                            className="border-t hover:bg-muted/30 cursor-pointer"
                            onClick={() => toggleRow(rowKey)}
                          >
                            <td className="pl-3 text-muted-foreground">
                              {isOpen ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <Link
                                to="/virksomheder/$id"
                                params={{ id: r.company_id }}
                                hash="lokationer"
                                className="font-medium hover:text-primary hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {r.name}
                              </Link>
                              {r.antal_kundenumre > 1 && (
                                <Badge variant="secondary" className="ml-2 text-[10px]">
                                  {r.antal_kundenumre} kundenumre
                                </Badge>
                              )}
                              <div className="text-xs text-muted-foreground">CVR {r.cvr}</div>
                            </td>
                            <td className="px-4 py-2.5 text-muted-foreground">{r.city ?? "—"}</td>
                            <td className="px-4 py-2.5 text-right">{r.daekket}</td>
                            <td className="px-4 py-2.5 text-right">{r.penheder_total}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                              {r.ansatte_total == null ? "–" : (
                                <>
                                  {r.ansatte_total.toLocaleString("da-DK")}
                                  {r.uden_tal_total > 0 && (
                                    <div className="text-xs text-muted-foreground">({r.uden_tal_total} uden tal)</div>
                                  )}
                                </>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <div className="font-medium tabular-nums">
                                {(r.max_ansatte_ikke_daekket ?? 0) >= FLAMME_MIN_ANSATTE_PR_ENHED ? "🔥 " : ""}
                                <AnsatteCelle sum={r.ansatte_ikke_daekket} udenTal={r.uden_tal_ikke_daekket} />
                              </div>
                              <div className="text-xs text-muted-foreground">{r.potential} afd.</div>
                              {(aabneAntal.get(r.company_id) ?? 0) > 0 && (
                                <div className="text-xs text-muted-foreground">{aabneAntal.get(r.company_id)} i gang</div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-muted-foreground">
                              {r.assigned_to ? profileMap.get(r.assigned_to) ?? "Ukendt" : (
                                <span className="italic">Ikke tildelt</span>
                              )}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="border-t bg-muted/20">
                              <td />
                              <td colSpan={7} className="px-4 py-3">
                                <PenhedDaekning
                                  cvr={r.cvr}
                                  afdelingNr={r.afdeling_nr}
                                  companyId={r.company_id}
                                  companyName={r.name}
                                  assignedTo={r.assigned_to}
                                  visIkkeRelevante={visIkkeRelevante}
                                  onChanged={hentAabne}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

/* ---------- TAB 2: Tvillinger ---------- */

type RefCompany = {
  id: string;
  name: string;
  cvr: string | null;
  city: string | null;
  employees: number | null;
  main_branch_code: string | null;
  main_branch_text: string | null;
  municipality: string | null;
};

type TwinResult = {
  cvr: string;
  name: string;
  city: string | null;
  employees: number | null;
  main_branch_code: string | null;
  main_branch_text: string | null;
  municipality: string | null;
  source: "intern-kunde" | "intern-ikke-kunde" | "cvr";
};

function Tvillinger() {
  const cvrSearch = useServerFn(cvrSearchTwins);
  const [hasAnyEnriched, setHasAnyEnriched] = useState<boolean | null>(null);
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<RefCompany[]>([]);
  const [ref, setRef] = useState<RefCompany | null>(null);

  const [usePrefix, setUsePrefix] = useState(true);
  const [includeBi, setIncludeBi] = useState(false);
  const [useMin, setUseMin] = useState(true);
  const [useMax, setUseMax] = useState(true);
  const [useMunicipality, setUseMunicipality] = useState(false);
  const [minEmp, setMinEmp] = useState<number>(0);
  const [maxEmp, setMaxEmp] = useState<number>(0);
  const [prefix, setPrefix] = useState<string>("");

  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<TwinResult[]>([]);
  const [didSearch, setDidSearch] = useState(false);

  useEffect(() => {
    supabase
      .from("companies")
      .select("id", { count: "exact", head: true })
      .not("main_branch_code", "is", null)
      .then(({ count }) => setHasAnyEnriched((count ?? 0) > 0));
  }, []);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from("companies")
        .select("id, name, cvr, city, employees, main_branch_code, main_branch_text, municipality")
        .contains("sources", ["visma"])
        .not("main_branch_code", "is", null)
        .ilike("name", `%${q}%`)
        .limit(10);
      if (!cancelled) setOptions((data ?? []) as RefCompany[]);
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [search]);

  function selectRef(c: RefCompany) {
    setRef(c);
    setSearch(c.name);
    setOptions([]);
    const p = (c.main_branch_code ?? "").slice(0, 2);
    setPrefix(p);
    const emp = c.employees ?? 0;
    setMinEmp(Math.max(1, Math.floor(emp * 0.5)));
    setMaxEmp(Math.max(emp * 2, emp + 5));
  }

  async function findTwins() {
    if (!ref) return;
    setLoading(true);
    setDidSearch(true);

    const min = useMin ? minEmp : undefined;
    const max = useMax ? maxEmp : undefined;
    const pfx = usePrefix ? prefix : "";

    // Source A: internal database
    let query = supabase
      .from("companies")
      .select("id, name, cvr, city, employees, main_branch_code, main_branch_text, municipality, sources")
      .not("id", "eq", ref.id)
      .limit(100);
    if (pfx) {
      if (includeBi) {
        query = query.or(
          [
            `main_branch_code.like.${pfx}%`,
            `bi_branch_1_code.like.${pfx}%`,
            `bi_branch_2_code.like.${pfx}%`,
            `bi_branch_3_code.like.${pfx}%`,
          ].join(","),
        );
      } else {
        query = query.like("main_branch_code", `${pfx}%`);
      }
    }
    if (min != null) query = query.gte("employees", min);
    if (max != null) query = query.lte("employees", max);
    if (useMunicipality && ref.municipality) query = query.eq("municipality", ref.municipality);

    const { data: internal } = await query;

    const intern: TwinResult[] = ((internal ?? []) as any[]).map((c) => ({
      cvr: c.cvr ?? "",
      name: c.name,
      city: c.city,
      employees: c.employees,
      main_branch_code: c.main_branch_code,
      main_branch_text: c.main_branch_text,
      municipality: c.municipality,
      source: Array.isArray(c.sources) && c.sources.includes("visma")
        ? "intern-kunde"
        : "intern-ikke-kunde",
    }));

    // Source B: CVR
    let cvrResults: TwinResult[] = [];
    if (pfx) {
      try {
        const excludeCvr = [
          ...(ref.cvr ? [ref.cvr] : []),
          ...intern.map((i) => i.cvr).filter((c): c is string => /^\d{8}$/.test(c)),
        ];
        const res = await cvrSearch({
          data: {
            branch_prefix: pfx,
            min_employees: min,
            max_employees: max,
            municipality: useMunicipality && ref.municipality ? ref.municipality : undefined,
            exclude_cvr: excludeCvr.slice(0, 500),
            size: 50,
          },
        });
        if (res.success && Array.isArray(res.data)) {
          cvrResults = res.data.map((c) => ({
            cvr: c.cvr,
            name: c.name ?? "(uden navn)",
            city: c.city,
            employees: null,
            main_branch_code: c.main_branch_code,
            main_branch_text: c.main_branch_text,
            municipality: c.municipality,
            source: "cvr",
          }));
        }
      } catch (e) {
        console.error("CVR twins fejl:", e);
      }
    }

    // Dedup by CVR (prefer internal)
    const seen = new Set<string>();
    const combined: TwinResult[] = [];
    for (const r of [...intern, ...cvrResults]) {
      const key = r.cvr || `name:${r.name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(r);
    }

    // Sort by closeness to ref employees
    const refEmp = ref.employees ?? 0;
    combined.sort((a, b) => {
      const da = a.employees == null ? 9999 : Math.abs((a.employees ?? 0) - refEmp);
      const db = b.employees == null ? 9999 : Math.abs((b.employees ?? 0) - refEmp);
      return da - db;
    });

    setResults(combined);
    setLoading(false);
  }

  function exportCsv() {
    downloadCsv(
      "tvillinger",
      ["Navn", "CVR", "By", "Ansatte", "Branchekode", "Branchetekst", "Kilde"],
      results.map((r) => [
        r.name,
        r.cvr,
        r.city ?? "",
        r.employees ?? "",
        r.main_branch_code ?? "",
        r.main_branch_text ?? "",
        r.source === "intern-kunde" ? "Aktiv kunde" : r.source === "intern-ikke-kunde" ? "Ikke kunde" : "Fra CVR",
      ]),
    );
  }

  if (hasAnyEnriched === false) {
    return (
      <Card className="p-6 flex items-start gap-3 bg-amber-50 dark:bg-amber-950/20 border-amber-300">
        <AlertTriangle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
        <div>
          <p className="font-medium">CVR-data mangler</p>
          <p className="text-sm text-muted-foreground mt-1">
            Kør en Visma-import for at berige virksomhederne med branchekoder og ansatte-tal.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <Label className="text-xs mb-1.5 block">Vælg reference-virksomhed</Label>
        <div className="relative">
          <Input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setRef(null); }}
            placeholder="Søg på navn..."
          />
          {options.length > 0 && (
            <div className="absolute z-10 left-0 right-0 mt-1 bg-popover border border-border rounded-md shadow-md max-h-72 overflow-auto">
              {options.map((o) => (
                <button
                  key={o.id}
                  onClick={() => selectRef(o)}
                  className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b border-border last:border-0"
                >
                  <div className="font-medium">{o.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {o.city ?? ""} · {o.main_branch_code} · {o.employees ?? "?"} ansatte
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {ref && (
          <div className="mt-3 p-3 rounded-md bg-muted/40 text-sm">
            <div className="font-medium">{ref.name}</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {ref.main_branch_code} · {ref.main_branch_text} · {ref.employees ?? "?"} ansatte · {ref.municipality ?? "—"}
            </div>
          </div>
        )}
      </Card>

      {ref && (
        <Card className="p-4 space-y-3">
          <div className="text-xs font-medium uppercase text-muted-foreground tracking-wide">
            Søgeparametre
          </div>

          <div className="flex items-center gap-3">
            <input type="checkbox" checked={usePrefix} onChange={(e) => setUsePrefix(e.target.checked)} />
            <Label className="flex-1">Hoved-branche prefix</Label>
            <Input className="w-24" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
          </div>

          <div className="flex items-center gap-3">
            <input type="checkbox" checked={includeBi} onChange={(e) => setIncludeBi(e.target.checked)} />
            <Label>Inkluder bibranche-matches (kun internt)</Label>
          </div>

          <div className="flex items-center gap-3">
            <input type="checkbox" checked={useMin} onChange={(e) => setUseMin(e.target.checked)} />
            <Label className="flex-1">Min. ansatte</Label>
            <Input
              type="number"
              className="w-24"
              value={minEmp}
              onChange={(e) => setMinEmp(Number(e.target.value))}
            />
          </div>

          <div className="flex items-center gap-3">
            <input type="checkbox" checked={useMax} onChange={(e) => setUseMax(e.target.checked)} />
            <Label className="flex-1">Max. ansatte</Label>
            <Input
              type="number"
              className="w-24"
              value={maxEmp}
              onChange={(e) => setMaxEmp(Number(e.target.value))}
            />
          </div>

          <div className="flex items-center gap-3">
            <input type="checkbox" checked={useMunicipality} onChange={(e) => setUseMunicipality(e.target.checked)} />
            <Label>Samme kommune ({ref.municipality ?? "—"})</Label>
          </div>

          <Button onClick={findTwins} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Search className="h-4 w-4 mr-1.5" />}
            Find tvillinger
          </Button>
        </Card>
      )}

      {didSearch && (
        <>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-sm text-muted-foreground">{results.length} tvillinger fundet</p>
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={!results.length}>
              <Download className="h-4 w-4 mr-1.5" /> Eksportér CSV
            </Button>
          </div>
          <Card>
            {results.length === 0 ? (
              <div className="p-8 text-sm text-muted-foreground text-center">Ingen tvillinger fundet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="text-left px-4 py-2.5">Virksomhed</th>
                      <th className="text-left px-4 py-2.5">By</th>
                      <th className="text-right px-4 py-2.5">Ansatte</th>
                      <th className="text-left px-4 py-2.5">Branche</th>
                      <th className="text-left px-4 py-2.5">Kilde</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((r, i) => (
                      <tr key={`${r.cvr}-${i}`} className="border-t hover:bg-muted/30">
                        <td className="px-4 py-2.5">
                          <div className="font-medium">{r.name}</div>
                          {r.cvr && <div className="text-xs text-muted-foreground">CVR {r.cvr}</div>}
                        </td>
                        <td className="px-4 py-2.5 text-muted-foreground">{r.city ?? "—"}</td>
                        <td className="px-4 py-2.5 text-right">
                          {r.employees ?? <span className="text-muted-foreground">—</span>}
                        </td>
                        <td className="px-4 py-2.5 text-muted-foreground">
                          <span className="font-mono text-xs">{r.main_branch_code}</span>{" "}
                          {r.main_branch_text}
                        </td>
                        <td className="px-4 py-2.5">
                          {r.source === "intern-kunde" && (
                            <Badge className="bg-blue-100 text-blue-700 hover:bg-blue-100">Aktiv kunde</Badge>
                          )}
                          {r.source === "intern-ikke-kunde" && (
                            <Badge className="bg-green-100 text-green-700 hover:bg-green-100">Ikke kunde</Badge>
                          )}
                          {r.source === "cvr" && (
                            <Badge variant="secondary">Fra CVR</Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

