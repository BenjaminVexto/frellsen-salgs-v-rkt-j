import { dekomprimerJson } from "@/lib/komprimer-json";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { DataOpdateret } from "@/components/data-opdateret";
import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Loader2, ArrowUp, ArrowDown, Minus, ArrowUpDown, Search, ChevronDown, ChevronUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  getMyPortfolio,
  type PortfolioPayload,
  getSellerOptions,
  type PortfolioCompanyRow,
  type RankingRow,
  type ScatterPoint,
  type SignalRow,
  type VindTilbageRow,
} from "@/lib/portfolio.functions";
import {
  getForbrugSignalMap,
  type ForbrugSignalKort,
} from "@/lib/forbrug-signal.functions";
import { klasseLabel, erFaldKlasse } from "@/lib/forbrug-labels";
import { useViewAs } from "@/contexts/view-as-context";
import { ReservedeleListe } from "@/components/reservedele-liste";
import { useAfdeling } from "@/contexts/afdeling-context";
import { fmtKr } from "@/lib/sales-utils";
import { AnalyseFane } from "@/components/analyse/analyse-fane";
import { MaalepunkterFane } from "@/components/maalepunkter/maalepunkter-fane";
import { BonusFane } from "@/components/bonus/bonus-fane";
import { SalgskortFane } from "@/components/salgskort/salgskort-fane";
import { AfregningFane } from "@/components/bonus/afregning-fane";
import { MaskinerService } from "@/components/udstyr/maskiner-service";
import { statistikFaner, type StatistikFane } from "@/lib/hovedmenu";
import { ChurningCustomersCard } from "@/components/sales/churning-customers-card";
import { getPortfolioKontakter } from "@/lib/portfolio-kontakter.functions";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { KUNDEGRUPPE_LABEL, FORHANDLING_HJAELP } from "@/lib/customer-segment-mapping";

const FOERSTE_VISNING = 10;
const SIDE_STR = 25;

const INGEN_SAELGER = "__ingen__";
const slugify = (v: string) =>
  v
    .toLowerCase()
    .replace(/æ/g, "ae").replace(/ø/g, "oe").replace(/å/g, "aa")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");


const SignalMapContext = createContext<Map<string, ForbrugSignalKort>>(new Map());



export const Route = createFileRoute("/_authenticated/min-portefoelje")({
  component: PortfolioPage,
  validateSearch: (s: Record<string, unknown>): { fane?: string } =>
    typeof s.fane === "string" ? { fane: s.fane } : {},
  head: () => ({ meta: [
    { title: "Min salgsstatistik — Frellsen" },
    { name: "description", content: "Din salgsstatistik, portefølje og månedlige bonus hos Frellsen." },
    { property: "og:title", content: "Min salgsstatistik — Frellsen" },
    { property: "og:description", content: "Overblik over din portefølje, salg og bonus hos Frellsen." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

type SortKey =
  | "db12m"
  | "name"
  | "status"
  | "revenue12m"
  | "consumable"
  | string; // "month:<period>"


function PortfolioPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const fn = useServerFn(getMyPortfolio);
  const { viewAsUserId, isImpersonating, effectiveMaaSeDb, effectiveMaaSeAnalyse } = useViewAs();
  const { afdelingFilter, stampAfdelingNr, navnFor } = useAfdeling();
  // Når admin "ser som" sælger, låses sellerId til den sælger.
  const [sellerId, setSellerId] = useState<string | "all">(viewAsUserId ?? "all");
  useEffect(() => {
    if (isImpersonating && viewAsUserId) setSellerId(viewAsUserId);
  }, [isImpersonating, viewAsUserId]);
  const [sortKey, setSortKey] = useState<SortKey>("revenue12m");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  // Filters
  const [search, setSearch] = useState("");
  const [kaffeFilter, setKaffeFilter] = useState<"all" | "green" | "yellow" | "red" | "via">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "aktiv" | "sovende" | "tidligere" | "service" | "paavejvaek" | "stoppet">("all");
  const [omraadeFilter, setOmraadeFilter] = useState("");
  const [kunFalder, setKunFalder] = useState(false);
  const [sektorFilter, setSektorFilter] = useState<"all" | "privat" | "offentlig">("all");
  const [topN, setTopN] = useState<0 | 50 | 100 | 200>(0);
  useEffect(() => {
    if (topN) {
      setSortKey("revenue12m");
      setSortDir("desc");
    }
  }, [topN]);
  const [saelgerFilter, setSaelgerFilter] = useState<string[]>([]);
  useEffect(() => {
    setSaelgerFilter([]);
  }, [sellerId, afdelingFilter]);
  const [downloading, setDownloading] = useState(false);
  const hentKontakter = useServerFn(getPortfolioKontakter);
  const [showDB, setShowDB] = useState(false);
  // Slås Vis DB fra under DB-sortering, falder sorteringen tilbage til 12 hele mdr. faldende.
  useEffect(() => {
    if (!showDB && sortKey === "db12m") {
      setSortKey("revenue12m");
      setSortDir("desc");
    }
  }, [showDB, sortKey]);
  const [visibleCount, setVisibleCount] = useState(FOERSTE_VISNING);
  const [rankingsExpanded, setRankingsExpanded] = useState(false);
  const urlFane = Route.useSearch().fane;
  const [tabState, setTabState] = useState<StatistikFane>(() =>
    auth.afdelinger.includes(11) && (afdelingFilter === 11 || afdelingFilter === null)
      ? "maalepunkter"
      : "portefoelje",
  );
  // Målepunkter er indgangsfanen, når den er tilgængelig — men kun indtil
  // brugeren selv vælger en anden fane.
  const [tabValgt, setTabValgt] = useState(false);



  // Analysefanen dækker hele den valgte afdeling — den vises kun for brugere
  // med rettigheden og kun når de har adgang til afdelingen.
  const analyseAfdeling = afdelingFilter ?? stampAfdelingNr;
  const visAnalyse =
    auth.role !== "salgssupport" &&
    effectiveMaaSeAnalyse &&
    analyseAfdeling != null &&
    auth.afdelinger.includes(analyseAfdeling);
  // Målepunkter og bonus findes kun for afdeling 11.
  const visMaalepunkter =
    auth.afdelinger.includes(11) && (afdelingFilter === 11 || afdelingFilter === null);
  // Salgssupport har ikke bonusordning — skjul bonusfanen for dem.
  const visBonus = visMaalepunkter && auth.role !== "salgssupport";
  const visSalgskort = auth.role === "admin" && !isImpersonating;
  // Fanerne og deres rækkefølge afgøres ét sted (hovedmenu.ts), så de kan testes pr. rolle.
  const faner = statistikFaner({ role: auth.role, seSom: isImpersonating, visMaalepunkter, visAnalyse });
  const tilladte = new Set<string>(faner.map((f) => f.value));
  const visMaskiner = tilladte.has("maskiner");
  const tab = (urlFane && tilladte.has(urlFane) ? urlFane : tilladte.has(tabState) ? tabState : "bonus") as typeof tabState;
  const setTab = (v: typeof tabState) => {
    setTabState(v);
    navigate({ to: "/min-portefoelje", search: { fane: v }, replace: true });
  };
  const erSalgskort = tab === "salgskort";
  const erMaskiner = tab === "maskiner";
  useEffect(() => {
    if (!tabValgt && visMaalepunkter) setTabState("maalepunkter");
  }, [tabValgt, visMaalepunkter]);





  const q = useQuery({
    queryKey: ["portfolio", sellerId, viewAsUserId, afdelingFilter],
    // Portefølje-RPC'en er den tungeste beregning på siden. Vent med den,
    // til Portefølje faktisk er valgt, så Målepunkter ikke starter begge
    // databaselæsninger parallelt ved første visning.
    enabled: tab === "portefoelje" && (tabValgt || !visMaalepunkter),
    // Svaret sendes som én JSON-streng — ellers rammer den store kundeliste
    // serverfunktionernes grænse for antal serialiseringsposter.
    queryFn: async () =>
      dekomprimerJson<PortfolioPayload>(
        await fn({
          data: { sellerId: sellerId === "all" ? null : sellerId, afdelingNr: afdelingFilter },
        }),
      ),
  });

  const data = q.data;
  // Sælgervælgeren hentes for sig, så den aldrig afhænger af, om porteføljen
  // for den valgte sælger er hentet (ellers forsvandt den ved sælgerskift).
  const sellerFn = useServerFn(getSellerOptions);
  const sellerQ = useQuery({
    queryKey: ["seller-options", auth.user?.id],
    enabled: !!auth.user?.id,
    staleTime: 10 * 60 * 1000,
    queryFn: () => sellerFn(),
  });
  const isAdmin = sellerQ.data?.isAdmin ?? data?.isAdmin ?? auth.role === "admin";
  // DB vises kun når den EFFEKTIVE bruger må se dækningsbidrag — under
  // "Se som sælger" er det sælgerens rettighed, ikke administratorens.
  const visDb = effectiveMaaSeDb;
  // Sælgervælgeren må kun bruges af admin og brugere med maa_se_analyse —
  // og aldrig under "Se som sælger", hvor kun den viste sælgers egne tal må vises.
  const maaVaelgeSaelger =
    (isAdmin || auth.role === "salgssupport") && !isImpersonating;
  const maalepunkterSaelgerId = isImpersonating
    ? (viewAsUserId ?? "")
    : maaVaelgeSaelger
      ? (sellerId === "all" ? "" : sellerId)
      : (auth.user?.id ?? "");

  // Sælgerfilter + kolonne kun når siden viser flere sælgeres kunder.
  const visSaelgerFilter = maaVaelgeSaelger && sellerId === "all";
  const saelgerOptions = useMemo(() => {
    const m = new Map<string, { id: string; name: string; antal: number }>();
    let ingen = 0;
    for (const c of data?.companies ?? []) {
      if (!c.assigned_to) { ingen++; continue; }
      const e = m.get(c.assigned_to);
      if (e) e.antal++;
      else m.set(c.assigned_to, { id: c.assigned_to, name: c.saelger_navn || "(Ukendt)", antal: 1 });
    }
    const arr = [...m.values()].sort((a, b) => a.name.localeCompare(b.name, "da"));
    if (ingen) arr.push({ id: INGEN_SAELGER, name: "(ingen sælger)", antal: ingen });
    return arr;
  }, [data]);

  // Forbrugssignalet hentes separat fra forbrug_signal_virksomhed, så tabel og
  // rangeringer viser præcis samme signal som "Faldende forbrug"-kortet.
  const signalFn = useServerFn(getForbrugSignalMap);
  const signalIds = useMemo(() => {
    if (!data) return [] as string[];
    const ids = new Set<string>();
    data.companies.forEach((c) => ids.add(c.id));
    const r = data.rankings as unknown as Record<string, { id: string }[] | null>;
    ["topRevenue", "topDecliners", "topGrowers", "topContribution", "potential"].forEach((k) => {
      (r[k] ?? []).forEach((row) => row?.id && ids.add(row.id));
    });
    return Array.from(ids);
  }, [data]);
  const signalQ = useQuery({
    queryKey: ["forbrug-signal-map", signalIds],
    enabled: signalIds.length > 0,
    queryFn: () => signalFn({ data: { companyIds: signalIds } }),
  });
  const signalMap = useMemo(() => {
    const m = new Map<string, ForbrugSignalKort>();
    (signalQ.data ?? []).forEach((r) => m.set(r.company_id, r));
    return m;
  }, [signalQ.data]);



  const sortedCompanies = useMemo(() => {
    if (!data) return [] as (PortfolioCompanyRow & { rang: number })[];
    const searchLc = search.trim().toLowerCase();
    const omraadeLc = omraadeFilter.trim().toLowerCase();
    const filtered = data.companies.filter((c) => {
      if (
        searchLc &&
        !c.name.toLowerCase().includes(searchLc) &&
        !(c.address ?? "").toLowerCase().includes(searchLc)
      )
        return false;
      if (omraadeLc) {
        const hay = `${c.city ?? ""} ${c.zip ?? ""} ${c.address ?? ""}`.toLowerCase();
        if (!hay.includes(omraadeLc)) return false;
      }
      if (kunFalder && (!c.falder || c.stopSkjult)) return false;
      if (kaffeFilter !== "all") {
        const cls = classifyKaffe(c);
        if (cls !== kaffeFilter) return false;
      }
      if (statusFilter !== "all") {
        const s = classifyStatus(c);
        if (s !== statusFilter) return false;
      }
      if (sektorFilter !== "all" && c.sektor !== sektorFilter) return false;
      if (visSaelgerFilter && saelgerFilter.length && !saelgerFilter.includes(c.assigned_to ?? INGEN_SAELGER)) return false;
      return true;
    });
    const byRev = [...filtered].sort((a, b) => b.revenue12m - a.revenue12m);
    const rank = new Map<string, number>();
    byRev.forEach((c, i) => rank.set(c.id, i + 1));
    const arr = topN ? byRev.slice(0, topN) : byRev;
    const key = sortKey;
    const dir = sortDir === "asc" ? 1 : -1;
    const lastPeriod = data.monthLabels[data.monthLabels.length - 1]?.period;
    if (key === "db12m") {
      // Numerisk; virksomheder uden DB altid sidst uanset retning.
      const v = (c: PortfolioCompanyRow) => {
        const x = Number(c.contribution12m ?? 0);
        return x === 0 || !Number.isFinite(x) ? null : x;
      };
      arr.sort((a, b) => {
        const av = v(a), bv = v(b);
        if (av == null && bv == null) return b.revenue12m - a.revenue12m;
        if (av == null) return 1;
        if (bv == null) return -1;
        return (av - bv) * dir;
      });
      return arr.map((c) => ({ ...c, rang: rank.get(c.id)! }));
    }
    arr.sort((a, b) => {
      let av: any;
      let bv: any;
      if (key === "saelger") {
        av = (a.saelger_navn ?? "").toLowerCase();
        bv = (b.saelger_navn ?? "").toLowerCase();
      } else if (key === "name") {
        av = a.name.toLowerCase();
        bv = b.name.toLowerCase();
      } else if (key === "status") {
        av = a.customer_type ?? "";
        bv = b.customer_type ?? "";
      } else if (key === "revenue12m" && statusFilter === "tidligere") {
        // Tidligere kunder: største tab øverst = forbrugsvarer i de 12 mdr. før
        av = (a as any).forbrug12mPrior ?? 0;
        bv = (b as any).forbrug12mPrior ?? 0;
      } else if (key === "revenue12m") {
        av = a.revenue12m;
        bv = b.revenue12m;
      } else if (key === "consumable") {
        av = a.last_consumable_sales_date ?? "";
        bv = b.last_consumable_sales_date ?? "";
      } else if (key.startsWith("month:")) {
        const p = key === "month:last" ? lastPeriod : key.slice(6);
        const am = a.monthly.find((m) => m.period === p);
        const bm = b.monthly.find((m) => m.period === p);
        av = am?.revenue ?? 0;
        bv = bm?.revenue ?? 0;
      }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
    return arr.map((c) => ({ ...c, rang: rank.get(c.id)! }));
  }, [data, sortKey, sortDir, search, kaffeFilter, statusFilter, sektorFilter, topN, saelgerFilter, visSaelgerFilter, omraadeFilter, kunFalder]);

  const downloadExcel = async () => {
    if (!sortedCompanies.length) return;
    setDownloading(true);
    try {
      const { rows } = await hentKontakter({ data: { companyIds: sortedCompanies.map((c) => c.id) } });
      const km = new Map(rows.map((r) => [r.company_id, r]));
      const statusLabel: Record<string, string> = { aktiv: "Aktiv", sovende: "Sovende", service: "Servicekunde", paavejvaek: "Aktiv (på vej væk)", tidligere: "Tidligere", stoppet: "Stoppet", andet: "Andet" };
      const sektorLabel: Record<string, string> = { privat: "Forhandlingskunder", offentlig: "Udbudskunder", intern: "Intern" };
      const data = sortedCompanies.map((c) => {
        const k = km.get(c.id);
        return {
          Rang: c.rang,
          Kunde: c.name,
          Sælger: c.saelger_navn ?? "",
          Kundenr: k?.visma_id ?? "",
          CVR: k?.cvr ?? "",
          Adresse: k?.address ?? "",
          Postnr: k?.zip ?? "",
          By: k?.city ?? c.city ?? "",
          Afdeling: k?.afdeling ?? "",
          "Kundeprisgruppe 1": k?.kundeprisgruppe1 ?? "",
          Sektor: sektorLabel[c.sektor] ?? c.sektor,
          Status: statusLabel[classifyStatus(c) as string] ?? String(classifyStatus(c) ?? ""),
          "Omsætning 12 hele mdr.": Math.round(c.revenue12m * 100) / 100,
          "Omsætning seneste md.": Math.round((c.monthly[c.monthly.length - 1]?.revenue ?? 0) * 100) / 100,
          ...(visDb && showDB ? { "DB 12 hele mdr.": Math.round((c.contribution12m ?? 0) * 100) / 100 } : {}),
          Kontaktperson: k?.kontaktperson ?? "",
          Titel: k?.titel ?? "",
          Telefon: k?.telefon ?? "",
          "E-mail": k?.email ?? "",
          Kontaktkilde: k?.kontaktkilde ?? "",
          "Mangler kontaktperson": k?.kontaktperson ? "" : "Ja",
          "Visma kontaktfelt": k?.visma_kontaktfelt ?? "",
        };
      });
      const XLSX = await import("xlsx");
      const ws = XLSX.utils.json_to_sheet(data);
      // Kundenr og CVR som tekst-celler.
      const hdr = Object.keys(data[0]);
      for (const col of ["Kundenr", "CVR"]) {
        const ci = hdr.indexOf(col);
        for (let ri = 1; ri <= data.length; ri++) {
          const cell = ws[XLSX.utils.encode_cell({ r: ri, c: ci })];
          if (cell) { cell.t = "s"; cell.v = String(cell.v ?? ""); cell.z = "@"; }
        }
      }
      ws["!cols"] = Object.keys(data[0]).map((h) => ({ wch: Math.max(10, h.length + 2) }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Portefølje");
      const dato = new Date().toISOString().slice(0, 10);
      let saelgerDel = "";
      if (visSaelgerFilter && saelgerFilter.length > 1) saelgerDel = "-flere-saelgere";
      else if (visSaelgerFilter && saelgerFilter.length === 1) {
        const navn = saelgerFilter[0] === INGEN_SAELGER ? "ingen-saelger" : (saelgerOptions.find((o) => o.id === saelgerFilter[0])?.name ?? "");
        if (navn) saelgerDel = "-" + slugify(navn);
      } else if (sellerId !== "all") {
        const navn = (sellerQ.data?.sellerOptions ?? q.data?.sellerOptions ?? []).find((o) => o.id === sellerId)?.name ?? sortedCompanies[0]?.saelger_navn ?? "";
        if (navn) saelgerDel = "-" + slugify(navn);
      }
      XLSX.writeFile(wb, `frellsen-portefoelje-${sektorFilter === "all" ? "alle" : sektorFilter}-${topN ? `top${topN}` : "alle"}${saelgerDel}-${dato}.xlsx`);
    } catch (e: any) {
      toast.error("Download fejlede: " + (e?.message ?? "ukendt fejl"));
    } finally {
      setDownloading(false);
    }
  };

  // Reset pagination when filters/sort change
  useEffect(() => {
    setVisibleCount(FOERSTE_VISNING);
  }, [search, kaffeFilter, statusFilter, sektorFilter, topN, sortKey, sortDir, sellerId, saelgerFilter, omraadeFilter, kunFalder]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const portefoeljeIndhold = (
    <>
        {q.isLoading ? (
          <div className="flex items-center gap-2 text-muted-foreground py-8">
            <Loader2 className="h-4 w-4 animate-spin" /> Henter portefølje…
          </div>
        ) : !data ? (
          <Card className="p-6 text-sm text-muted-foreground">Ingen data.</Card>
        ) : (
          <>
            {/* PULS */}
            <section className="mb-6">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                Porteføljens puls
                <span className="ml-2 normal-case tracking-normal font-normal">
                  {helMaanederTekst(data.totals.ytdLatestPeriod)}
                </span>
              </h2>
              <div className={`grid gap-3 ${visDb ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
                <RevenueCard
                  label="Omsætning i alt inkl. maskiner, leje og service · 12 hele mdr. (Målepunkter viser kun forbrugsvarer)"
                  current={data.totals.revenue12m}
                  prior={data.totals.revenue12mPriorYear}
                />

                <Card className="p-4">
                  <div className="text-xs text-muted-foreground mb-1">Fordeling</div>
                  <div className="text-lg font-semibold mb-2">
                    {data.statusCounts.total}{" "}
                    <span className="text-sm text-muted-foreground font-normal">kunder</span>
                  </div>
                  <div className="space-y-1 text-sm">
                    <Pill color="success" label="aktive" n={data.statusCounts.aktive} prior={data.statusCountsPrior.aktive} hint="Har købt kaffe eller andre forbrugsvarer inden for de seneste 6 måneder. En etableret længere købsrytme kan forlænge perioden." />
                    <Pill color="warning" label="sovende" n={data.statusCounts.sovende} prior={data.statusCountsPrior.sovende} hint="Har ikke købt forbrugsvarer i over 6 måneder, men har købt inden for det seneste år. En etableret længere købsrytme kan forlænge aktivperioden. Tag kontakt." />
                    <Pill color="muted" label="servicekunder" n={data.statusCounts.servicekunder} prior={data.statusCountsPrior.servicekunder} hint="Har vores maskine og betaler for service, men køber ikke kaffe hos os. Mulighed for mersalg." />
                    <Pill color="destructive" label="på vej væk" n={data.statusCounts.paaVejVaek} prior={data.statusCountsPrior.paaVejVaek} hint="Trendsignal, ikke en status: aktiv kunde med udstyr, hvor forventet køb efter kundens egen rytme er overskredet." />
                  </div>
                </Card>
                {visDb && (
                  <Card className="p-4">
                    <div className="text-xs text-muted-foreground mb-1">
                      DB i alt inkl. maskiner og service · 12 hele mdr.
                    </div>
                    <div className="text-2xl font-semibold tabular-nums">
                      {fmtKr(data.totals.contribution12m ?? 0)}
                    </div>

                    <div className="text-xs text-muted-foreground mt-1">
                      DG:{" "}
                      {data.totals.revenue12m > 0
                        ? `${Math.round(
                            ((data.totals.contribution12m ?? 0) / data.totals.revenue12m) * 100,
                          )} %`
                        : "—"}
                    </div>
                  </Card>
                )}
              </div>
            </section>

            {/* FILTRE + TABEL */}
            <Card className="overflow-hidden">
              <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Søg på navn eller adresse…"
                    className="pl-8 h-9"
                  />
                </div>
                <Input
                  value={omraadeFilter}
                  onChange={(e) => setOmraadeFilter(e.target.value)}
                  placeholder="By eller postnr."
                  className="h-9 w-[150px]"
                />
                <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
                  <SelectTrigger className="h-9 w-[170px]">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Status: alle</SelectItem>
                    <SelectItem value="aktiv">Aktiv</SelectItem>
                    <SelectItem value="sovende">Sovende</SelectItem>
                    <SelectItem value="tidligere">Tidligere</SelectItem>
                    <SelectItem value="service">Servicekunde</SelectItem>
                    <SelectItem value="stoppet">Stoppet</SelectItem>
                    <SelectItem value="paavejvaek">På vej væk</SelectItem>
                  </SelectContent>
                </Select>
                {visSaelgerFilter && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm" className="h-9 min-w-[150px] justify-between font-normal">
                        <span className="truncate max-w-[180px]">
                          {saelgerFilter.length === 0
                            ? "Sælger: alle"
                            : saelgerFilter.length === 1
                              ? (saelgerOptions.find((o) => o.id === saelgerFilter[0])?.name ?? "1 valgt")
                              : `Sælger: ${saelgerFilter.length} valgt`}
                        </span>
                        <ChevronDown className="h-4 w-4 ml-2 opacity-60" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-72 p-2" align="start">
                      <div className="max-h-72 overflow-y-auto space-y-1">
                        {saelgerOptions.map((o) => {
                          const checked = saelgerFilter.includes(o.id);
                          return (
                            <label key={o.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent cursor-pointer">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(v) =>
                                  setSaelgerFilter((prev) => (v ? [...prev, o.id] : prev.filter((x) => x !== o.id)))
                                }
                              />
                              <span className="flex-1 truncate">{o.name}</span>
                              <span className="text-xs text-muted-foreground tabular-nums">{o.antal}</span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="border-t border-border mt-2 pt-2 flex justify-end">
                        <Button size="sm" variant="ghost" onClick={() => setSaelgerFilter([])} disabled={!saelgerFilter.length}>
                          Nulstil
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
                <Select value={sektorFilter} onValueChange={(v) => setSektorFilter(v as any)}>
                  <SelectTrigger className="h-9 w-[180px]">
                    <SelectValue placeholder="Sektor" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Kundegruppe: alle</SelectItem>
                    <SelectItem value="privat">Forhandlingskunder</SelectItem>
                    <SelectItem value="offentlig">Udbudskunder</SelectItem>
                  </SelectContent>
                </Select>
                <label className="flex items-center gap-1.5 text-sm h-9 px-2 rounded-md border border-input cursor-pointer">
                  <Checkbox checked={kunFalder} onCheckedChange={(v) => setKunFalder(v === true)} />
                  Falder
                </label>
                <Select value={String(topN)} onValueChange={(v) => setTopN(Number(v) as any)}>
                  <SelectTrigger className="h-9 w-[130px]">
                    <SelectValue placeholder="Vis" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">Vis: alle</SelectItem>
                    <SelectItem value="50">Top 50</SelectItem>
                    <SelectItem value="100">Top 100</SelectItem>
                    <SelectItem value="200">Top 200</SelectItem>
                  </SelectContent>
                </Select>
                <div className="ml-auto flex items-center gap-4">
                  {visDb && (
                    <div className="flex items-center gap-2">
                      <Switch id="show-db" checked={showDB} onCheckedChange={setShowDB} />
                      <Label htmlFor="show-db" className="text-xs text-muted-foreground cursor-pointer">
                        Vis DB
                      </Label>
                    </div>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {sortedCompanies.length.toLocaleString("da-DK")} virksomheder
                    {sortedCompanies.length > 0 &&
                      ` · viser 1–${Math.min(visibleCount, sortedCompanies.length).toLocaleString("da-DK")}`}
                  </span>
                  <Button size="sm" variant="outline" onClick={downloadExcel} disabled={downloading || !sortedCompanies.length}>
                    {downloading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                    Download (Excel)
                  </Button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
                    <tr>
                      {topN > 0 && <th className="px-3 py-2 text-right w-10">#</th>}
                      <Th onClick={() => toggleSort("name")} active={sortKey === "name"} dir={sortDir}>
                        Kunde
                      </Th>
                      {visSaelgerFilter && (
                        <Th onClick={() => toggleSort("saelger")} active={sortKey === "saelger"} dir={sortDir}>
                          Sælger
                        </Th>
                      )}
                      <th className="px-3 py-2 text-left" title="Løbende forbrug (kaffe, drikke m.m.) pr. måned — ekskl. årlig maskinservice/-leje. 5 seneste hele måneder.">
                        Trend · løbende forbrug
                        <div className="text-[10px] font-normal text-muted-foreground">ekskl. maskinservice</div>
                      </th>
                      <Th
                        onClick={() => toggleSort("month:last")}
                        active={sortKey === "month:last"}
                        dir={sortDir}
                        align="right"
                        title="Omsætning i seneste hele kalendermåned (alle produktgrupper)."
                      >
                        Seneste md.
                      </Th>
                      <Th
                        onClick={() => toggleSort("revenue12m")}
                        active={sortKey === "revenue12m"}
                        dir={sortDir}
                        align="right"
                        title="Samlet omsætning de seneste 12 hele måneder (den igangværende måned indgår ikke)."
                      >
                        12 hele mdr.

                      </Th>
                      <Th onClick={() => toggleSort("status")} active={sortKey === "status"} dir={sortDir}>
                        Status
                      </Th>
                      {visDb && showDB && (
                        <Th onClick={() => toggleSort("db12m")} active={sortKey === "db12m"} dir={sortDir} align="right" title="Dækningsbidrag de seneste 12 hele måneder.">
                          DB 12M
                        </Th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedCompanies.slice(0, visibleCount).map((c) => {
                      const lastMonth = c.monthly[c.monthly.length - 1]?.revenue ?? 0;
                      return (
                        <tr key={c.id} className="border-t border-border hover:bg-accent/30">
                          {topN > 0 && <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{c.rang}</td>}
                          <td className="px-3 py-2">
                            <Link
                              to="/virksomheder/$id"
                              params={{ id: c.id }}
                              className="font-medium hover:underline"
                            >
                              {c.name}
                            </Link>
                            {c.lok_total > 1 && c.lok_antal < c.lok_total && (
                              <span className="ml-1 text-xs text-muted-foreground">
                                ({c.lok_antal} af {c.lok_total} afdelinger)
                              </span>
                            )}
                            {c.kreditspaerret && (
                              <Badge variant="destructive" className="ml-2 text-[10px]">Spærret</Badge>
                            )}
                            {c.stoppet && (
                              <Badge variant="outline" className="ml-2 text-[10px]">
                                Stoppet{c.stopAarsag ? ` · ${STOP_AARSAG_KORT[c.stopAarsag] ?? ""}` : ""}
                              </Badge>
                            )}
                            {c.city && (
                              <div className="text-xs text-muted-foreground">{c.city}</div>
                            )}
                          </td>
                          {visSaelgerFilter && (
                            <td className="px-3 py-2 text-sm">{c.saelger_navn ?? <span className="text-muted-foreground">—</span>}</td>
                          )}
                          <td className="px-3 py-2">
                            <Sparkline months={c.monthly} growthPct={c.growthPct} falder={c.falder} vokser={c.vokser} />
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {lastMonth > 0 ? fmtKr(lastMonth) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium">
                            {c.revenue12m > 0 ? fmtKr(c.revenue12m) : "—"}
                          </td>
                          <td className="px-3 py-2">
                            <StatusBadge type={c.customer_type} />
                          </td>
                          {visDb && showDB && (
                            <td className="px-3 py-2 text-right tabular-nums">
                              {(c.contribution12m ?? 0) !== 0 ? fmtKr(c.contribution12m ?? 0) : "—"}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {!sortedCompanies.length && (
                      <tr>
                        <td colSpan={99} className="px-3 py-10 text-center text-muted-foreground">
                          Ingen kunder matcher filtrene.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {sortedCompanies.length > visibleCount && (
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => n + SIDE_STR)}
                  className="w-full px-4 py-3 text-sm text-muted-foreground hover:bg-accent/40 border-t border-border"
                >
                  {`Vis flere (${Math.min(SIDE_STR, sortedCompanies.length - visibleCount).toLocaleString("da-DK")} af ${(sortedCompanies.length - visibleCount).toLocaleString("da-DK")} tilbage)`}
                </button>
              )}
            </Card>

            <div className="mt-8">
              <ReservedeleListe saelgerId={maalepunkterSaelgerId || null} />
            </div>

            {/* RANKINGS — Lag 2 */}
            <section className="mt-8">
              <div className="flex items-center justify-between mb-3 pb-2 border-b border-border">
                <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                  Top &amp; bund — rangeringer
                </h2>
                <button
                  type="button"
                  onClick={() => setRankingsExpanded((v) => !v)}
                  className="text-xs text-primary hover:underline"
                >
                  {rankingsExpanded ? "Vis kun top 5" : "Udvid (vis top 25)"}
                </button>
              </div>
              <Tabs defaultValue="revenue">
                <TabsList>
                  <TabsTrigger value="revenue">Omsætning</TabsTrigger>
                  {visDb && <TabsTrigger value="db">Dækningsbidrag</TabsTrigger>}
                  <TabsTrigger value="potential">Potentiale-ratio</TabsTrigger>
                </TabsList>

                <TabsContent value="revenue" className="mt-4">
                  <Tabs defaultValue="decliners">
                    <TabsList>
                      <TabsTrigger value="decliners">Største fald</TabsTrigger>
                      <TabsTrigger value="growers">Største vækst</TabsTrigger>
                      <TabsTrigger value="top">Højest omsætning</TabsTrigger>
                    </TabsList>
                    <TabsContent value="decliners" className="mt-4">
                      <RankingTable
                        title={rankingsExpanded ? "Top 25 — største fald i forbrugsvarer (12 hele mdr. mod de 12 før)" : "Top 5 — største fald i forbrugsvarer (12 hele mdr. mod de 12 før)"}
                        rows={data.rankings.topDecliners}
                        valueLabel="Forbrugsvarer 12 mdr."
                        valueField="revenue12m"
                        showTrend
                        emptyText="Ingen kunder med fald i porteføljen."
                        limit={rankingsExpanded ? undefined : 5}
                      />
                    </TabsContent>
                    <TabsContent value="growers" className="mt-4">
                      <RankingTable
                        title={rankingsExpanded ? "Top 25 — største vækst i forbrugsvarer (12 hele mdr. mod de 12 før)" : "Top 5 — største vækst i forbrugsvarer (12 hele mdr. mod de 12 før)"}
                        rows={data.rankings.topGrowers}
                        valueLabel="Forbrugsvarer 12 mdr."
                        valueField="revenue12m"
                        showTrend
                        emptyText="Ingen kunder med vækst i porteføljen."
                        limit={rankingsExpanded ? undefined : 5}
                      />
                    </TabsContent>
                    <TabsContent value="top" className="mt-4">
                      <RankingTable
                        title={rankingsExpanded ? "Top 25 — højest omsætning (12 hele mdr.)" : "Top 5 — højest omsætning (12 hele mdr.)"}
                        rows={data.rankings.topRevenue}
                        valueLabel="Omsætning 12 mdr."
                        valueField="revenue12m"
                        showTrend
                        limit={rankingsExpanded ? undefined : 5}
                      />
                    </TabsContent>
                  </Tabs>
                </TabsContent>



                {visDb && data.rankings.topContribution && (
                  <TabsContent value="db" className="mt-4">
                    <RankingTable
                      title={rankingsExpanded ? "Top 25 — mest profitable kunder (DB 12 mdr.)" : "Top 5 — mest profitable kunder (DB 12 mdr.)"}
                      rows={data.rankings.topContribution}
                      valueLabel="DB"
                      valueField="contribution12m"
                      showTrend={false}
                      limit={rankingsExpanded ? undefined : 5}
                    />
                  </TabsContent>
                )}

                <TabsContent value="potential" className="mt-4 space-y-4">
                  <Card className="p-4">
                    <div className="text-sm text-muted-foreground">
                      Potentiale-ratio = omsætning 12 mdr. ÷ antal medarbejdere.
                      Aktive forhandlingskunder med kendt medarbejdertal. Udbudskunder
                      (kundesegment 3 = 40) er udeladt.
                      {data.rankings.potentialMissingEmployees > 0 && (
                        <>
                          {" "}
                          <span className="font-medium text-foreground">
                            {data.rankings.potentialMissingEmployees}
                          </span>{" "}
                          kunder mangler medarbejdertal og indgår ikke.
                        </>
                      )}
                    </div>
                  </Card>
                  <ScatterPlot points={data.rankings.potentialScatter} />
                  <RankingTable
                    title={rankingsExpanded ? "25 kunder med størst uudnyttet potentiale" : "5 kunder med størst uudnyttet potentiale"}
                    rows={data.rankings.potential}
                    valueLabel="kr./ansat"
                    valueField="ratio"
                    showEmployees
                    showTrend={false}
                    limit={rankingsExpanded ? undefined : 5}
                  />
                </TabsContent>
              </Tabs>
            </section>

            {/* MULIGHEDER & TRUSLER — Lag 3 */}
            <section className="mt-8">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3 pb-2 border-b border-border">
                Muligheder &amp; trusler
              </h2>
              <div className="grid gap-4 md:grid-cols-2">
                <SignalList
                  title="Sælg mere – kunde mangler produktgruppe"
                  description="Køber kaffe, men mangler te, chokolade eller drikke/automatvarer."
                  rows={data.signals.whiteSpace}
                  kind="whitespace"
                  sektorFaner
                  initial={5}
                />
                <SignalList
                  title="I vækst — køber mere end sidste år"
                  description={`Forbrugsvarer de seneste 12 hele mdr. er steget mindst ${data.faldGraenser?.minPct ?? 20} % og ${(data.faldGraenser?.minKr ?? 5000).toLocaleString("da-DK")} kr. mod de 12 før. Værd at fastholde.`}
                  rows={data.signals.growing}
                  kind="growth"
                  initial={5}
                />
                <SignalList
                  title="Maskine men ingen kaffe"
                  description="Aktivt udstyr, ingen forbrugsvarekøb 60+ dage. Forsynes_af-kunder er ikke med."
                  rows={data.signals.machineNoCoffee}
                  kind="machine"
                  initial={5}
                />
                <SignalList
                  title="Faldende — køber mindre end sidste år"
                  description="Forbrugsvarer de seneste 12 hele mdr. er lavere end de 12 før (uden maskiner, leje, service, vandfiltre og reservedele)."
                  rows={data.signals.declining}
                  kind="decline"
                  initial={5}
                />
                <VindTilbageListe rows={data.signals.vindTilbage ?? []} />
              </div>
            </section>

          </>
        )}
    </>
  );

  return (
    <SignalMapContext.Provider value={signalMap}>
    <div className={erSalgskort ? "px-4 md:px-6 py-4 md:py-6" : erMaskiner ? "px-4 md:px-6 py-6 md:py-8 max-w-[1600px] mx-auto pb-28 md:pb-8" : "px-4 md:px-8 py-6 md:py-8 max-w-7xl mx-auto pb-24 md:pb-8"}>

      <div className="flex items-end justify-between gap-4 flex-wrap mb-5">
        <div>
          <h1 className="text-2xl font-semibold">Min salgsstatistik</h1>
          <p className="text-sm text-muted-foreground">
            Puls og månedlig udvikling på din portefølje.
          </p>
          <DataOpdateret className="mt-0.5" />
        </div>
        {maaVaelgeSaelger && !erSalgskort && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Sælger:</span>
            <Select value={sellerId} onValueChange={(v) => setSellerId(v as any)}>
              <SelectTrigger className="w-[220px]">
                <SelectValue placeholder="Vælg sælger" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Alle sælgere</SelectItem>
                {(sellerQ.data?.sellerOptions ?? data?.sellerOptions ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

      </div>

      {(
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTabValgt(true);
            setTab(v as typeof tab);
          }}
        >

          <TabsList className="mb-4 h-auto max-w-full flex-wrap justify-start">
            {faner.map((f) => (
              <TabsTrigger key={f.value} value={f.value}>{f.label}</TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="portefoelje">{portefoeljeIndhold}</TabsContent>
          {tab === "fald" && (
            <TabsContent value="fald">
              {/* Følger sidens sælgervalg; under "Se som" vises den valgte sælgers kunder. */}
              <ChurningCustomersCard
                teamScope={maaVaelgeSaelger && sellerId === "all"}
                saelgerId={maaVaelgeSaelger && sellerId !== "all" ? sellerId : null}
              />
            </TabsContent>
          )}
          {/* Hentes først, når fanen åbnes. Følger sidens sælgervalg; under "Se som" den viste sælger. */}
          {visMaskiner && erMaskiner && (
            <TabsContent value="maskiner">
              <MaskinerService saelgerValg={sellerId} />
            </TabsContent>
          )}
          {visAnalyse && (
            <TabsContent value="analyse">
              <AnalyseFane
                afdelingNr={analyseAfdeling!}
                afdelingNavn={navnFor(analyseAfdeling)}
                maaSeDb={effectiveMaaSeDb}
              />
            </TabsContent>
          )}
          {visMaalepunkter && (
            <TabsContent value="maalepunkter">
              <MaalepunkterFane
                saelgerId={maalepunkterSaelgerId}
                alleSaelgere={
                  auth.role === "admin" && maaVaelgeSaelger && sellerId === "all"
                }
              />
            </TabsContent>
          )}
          {visBonus && (
            <TabsContent value="bonus">
              <BonusFane saelgerId={maalepunkterSaelgerId} />
            </TabsContent>
          )}
          {visSalgskort && tab === "salgskort" && (
            <TabsContent value="salgskort">
              <SalgskortFane />
            </TabsContent>
          )}
          {visSalgskort && tab === "afregning" && (
            <TabsContent value="afregning">
              <AfregningFane onVisSaelger={(id) => { setSellerId(id); setTabValgt(true); setTab("bonus"); }} />
            </TabsContent>
          )}
        </Tabs>
      )}


    </div>
    </SignalMapContext.Provider>
  );
}


function SignalList({
  title,
  description,
  rows,
  kind,
  initial = 10,
  sektorFaner = false,
}: {
  title: string;
  description: string;
  rows: SignalRow[];
  kind: "machine" | "whitespace" | "growth" | "decline" | "expiry";
  initial?: number;
  sektorFaner?: boolean;
}) {
  const [sektor, setSektor] = useState<"privat" | "offentlig">("privat");
  const alleRows = rows;
  rows = sektorFaner ? alleRows.filter((r) => (r.sektor === "offentlig") === (sektor === "offentlig")) : alleRows;
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [groupFilter, setGroupFilter] = useState<string | null>(null);

  const groupOptions = useMemo(() => {
    if (kind !== "whitespace") return [] as string[];
    const set = new Set<string>();
    for (const r of rows) for (const g of r.missingGroups) set.add(g);
    return Array.from(set).sort();
  }, [rows, kind]);

  const filteredRows = useMemo(() => {
    if (kind !== "whitespace" || !groupFilter) return rows;
    return rows.filter((r) => r.missingGroups.includes(groupFilter));
  }, [rows, kind, groupFilter]);

  const shown = expanded ? filteredRows : filteredRows.slice(0, initial);

  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full px-4 py-3 border-b border-border bg-muted/60 text-left hover:bg-muted"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-foreground flex items-center gap-2">
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            {title}
          </h3>
          <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
        </div>
        {!collapsed && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      </button>
      {!collapsed && (
        <>
          {sektorFaner && (
            <div className="px-4 pt-2 border-b border-border bg-background">
              <Tabs value={sektor} onValueChange={(v) => setSektor(v as "privat" | "offentlig")}>
                <TabsList className="h-8">
                  {(["privat", "offentlig"] as const).map((k) => (
                    <TabsTrigger key={k} value={k} className="text-xs" title={k === "privat" ? FORHANDLING_HJAELP : undefined}>
                      {KUNDEGRUPPE_LABEL[k]} ({alleRows.filter((r) => (r.sektor === "offentlig") === (k === "offentlig")).length})
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              {sektor === "privat" && (
                <p className="text-[11px] text-muted-foreground py-1">{FORHANDLING_HJAELP}</p>
              )}
            </div>
          )}
          {kind === "whitespace" && groupOptions.length > 0 && (
            <div className="px-4 py-2 border-b border-border flex flex-wrap items-center gap-1.5 bg-background">
              <span className="text-xs text-muted-foreground mr-1">Filtrér:</span>
              <button
                type="button"
                onClick={() => setGroupFilter(null)}
                className={`text-[11px] px-2 py-0.5 rounded border ${
                  groupFilter === null
                    ? "bg-primary text-primary-foreground border-primary"
                    : "border-border text-muted-foreground hover:bg-accent"
                }`}
              >
                alle
              </button>
              {groupOptions.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGroupFilter((cur) => (cur === g ? null : g))}
                  className={`text-[11px] px-2 py-0.5 rounded border ${
                    groupFilter === g
                      ? "bg-primary text-primary-foreground border-primary"
                      : "border-border text-muted-foreground hover:bg-accent"
                  }`}
                >
                  mangler {g}
                </button>
              ))}
            </div>
          )}
          {!filteredRows.length ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">Ingen kunder.</div>
          ) : (
            <ul className="divide-y divide-border">
              {shown.map((r) => (
                <li key={r.id} className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-accent/30">
                  <div className="min-w-0">
                    <Link
                      to="/virksomheder/$id"
                      params={{ id: r.id }}
                      className="font-medium text-sm hover:underline truncate block"
                    >
                      {r.name}
                    </Link>
                    {r.city && <div className="text-xs text-muted-foreground">{r.city}</div>}
                  </div>
                  <div className="text-right text-xs text-muted-foreground shrink-0">
                    <SignalMeta row={r} kind={kind} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {filteredRows.length > initial && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="w-full px-4 py-2 text-xs text-muted-foreground hover:bg-accent/40 border-t border-border"
            >
              {expanded ? "Vis færre" : `Vis alle (${filteredRows.length})`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}



function SignalMeta({ row, kind }: { row: SignalRow; kind: string }) {
  if (kind === "machine") {
    return (
      <div className="flex flex-col items-end gap-0.5">
        <span className="tabular-nums">
          {row.daysSinceConsumable === null ? "ingen køb" : `${row.daysSinceConsumable}d siden`}
        </span>
        {row.consumableAvgPerMonth && row.consumableAvgPerMonth > 0 && (
          <span className="text-[11px]">
            tidl. {fmtKr(row.consumableAvgPerMonth)}/md
          </span>
        )}
      </div>
    );
  }
  if (kind === "whitespace") {
    return (
      <div className="flex flex-wrap justify-end gap-1 max-w-[260px]">
        {row.missingGroups.map((g) => (
          <Badge key={g} variant="outline" className="text-[10px] font-normal">
            mangler {g}
          </Badge>
        ))}
        <div className="w-full text-right tabular-nums">{fmtKr(row.revenue12m)}</div>
      </div>
    );
  }
  if (kind === "growth" || kind === "decline") {
    const pct = row.growthPct ?? 0;
    const up = pct > 0;
    const Icon = up ? ArrowUp : ArrowDown;
    const cls = up ? "text-emerald-600 dark:text-emerald-500" : "text-destructive";
    return (
      <div className="flex flex-col items-end gap-0.5">
        <span className={`inline-flex items-center gap-0.5 ${cls}`}>
          <Icon className="h-3 w-3" />
          {Math.abs(Math.round(pct))} %
        </span>
        <span className="tabular-nums text-[11px]">{fmtKr(row.revenue12m)}</span>
      </div>
    );
  }
  // expiry
  const d = row.expiresAt ? new Date(row.expiresAt + "T00:00:00Z") : null;
  const days = d ? Math.ceil((d.getTime() - Date.now()) / 86400000) : null;
  return (
    <div className="flex flex-col items-end gap-0.5">
      <span className="tabular-nums">
        {d ? d.toLocaleDateString("da-DK", { day: "numeric", month: "short", year: "numeric" }) : "—"}
      </span>
      <span className="text-[11px]">
        {row.expiryLabel}
        {days !== null && ` · om ${days}d`}
      </span>
    </div>
  );
}


function Th({
  children,
  onClick,
  active,
  dir,
  align = "left",
  title,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  dir?: "asc" | "desc";
  align?: "left" | "right";
  title?: string;
}) {
  return (
    <th className={`px-3 py-2 ${align === "right" ? "text-right" : "text-left"}`} title={title}>
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center gap-1 hover:text-foreground ${
          active ? "text-foreground" : ""
        }`}
      >
        {children}
        {active ? (
          dir === "asc" ? (
            <ArrowUp className="h-3 w-3" />
          ) : (
            <ArrowDown className="h-3 w-3" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-40" />
        )}
      </button>
    </th>
  );
}

function Pill({
  color,
  label,
  n,
  prior,
  hint,
}: {
  color: "success" | "warning" | "destructive" | "muted";
  label: string;
  n: number;
  prior?: number;
  hint?: string;
}) {
  const cls =
    color === "success"
      ? "bg-success/15 text-success"
      : color === "warning"
      ? "bg-warning/20 text-warning-foreground"
      : color === "muted"
      ? "bg-muted text-foreground"
      : "bg-destructive/15 text-destructive";
  const delta = typeof prior === "number" ? n - prior : null;
  const deltaUp = delta !== null && delta > 0;
  const deltaDown = delta !== null && delta < 0;
  // For "på vej væk": stigning = dårligere. For aktive: stigning = bedre.
  // Vi viser bare retning + farve neutral (muted) — sælgeren læser konteksten.
  const DeltaIcon = deltaUp ? ArrowUp : deltaDown ? ArrowDown : Minus;
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{label}</span>
        <div className="flex items-center gap-2">
          {delta !== null && delta !== 0 && (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums">
              <DeltaIcon className="h-3 w-3" />
              {Math.abs(delta)} siden sidst
            </span>
          )}
          <span className={`text-xs font-medium px-2 py-0.5 rounded ${cls} tabular-nums`}>{n}</span>
        </div>
      </div>
      {hint && <div className="text-[11px] text-muted-foreground mt-0.5">{hint}</div>}
    </div>
  );
}

function KaffeIndicator({
  companyId,
  suppliedViaName,
  suppliedViaId,
}: {
  companyId: string;
  suppliedViaName: string | null;
  suppliedViaId: string | null;
}) {
  const signalMap = useContext(SignalMapContext);
  if (suppliedViaId && suppliedViaName) {
    return (
      <Link
        to="/virksomheder/$id"
        params={{ id: suppliedViaId }}
        className="inline-flex items-center gap-1.5 text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground hover:bg-muted/80"
        title="Forbrugsvarer leveres via en anden konto"
      >
        <span className="h-2 w-2 rounded-full bg-blue-500" />
        via {suppliedViaName}
      </Link>
    );
  }

  const sig = signalMap.get(companyId);
  const klasse = sig?.klasse_primaer ?? null;

  if (!sig || !klasse) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs" title="Ikke nok forbrugshistorik til et signal">
        <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/50 shrink-0" />
        <span className="text-muted-foreground">Ikke nok historik</span>
      </span>
    );
  }

  const dot =
    klasse === "stoppet" || klasse === "kritisk"
      ? "bg-destructive"
      : klasse === "markant_fald" || klasse === "let_fald"
        ? "bg-warning"
        : klasse === "normal" || klasse === "vaekst"
          ? "bg-success"
          : "bg-muted-foreground/50";
  const textCls = erFaldKlasse(klasse)
    ? klasse === "stoppet" || klasse === "kritisk"
      ? "text-destructive font-medium"
      : "text-warning-foreground font-medium"
    : "text-muted-foreground";
  const pct =
    (klasse === "markant_fald" || klasse === "let_fald") && sig.afvigelse_pct_primaer != null
      ? ` (${sig.afvigelse_pct_primaer > 0 ? "+" : ""}${sig.afvigelse_pct_primaer.toLocaleString("da-DK")} %)`
      : "";
  const visMaerke =
    (klasse === "normal" || klasse === "vaekst") && (sig.grupper_i_fald ?? 0) > 0;

  return (
    <span className="inline-flex flex-col items-start gap-0 text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${dot}`} />
        <span className={textCls}>
          {klasseLabel(klasse)}
          {pct}
        </span>
      </span>
      {visMaerke && (
        <span className="mt-0.5 ml-4 text-[10px] px-1.5 py-0.5 rounded bg-warning/20 text-warning-foreground">
          {sig.grupper_i_fald} {sig.grupper_i_fald === 1 ? "gruppe" : "grupper"} falder
        </span>
      )}
    </span>
  );
}


function StatusBadge({ type }: { type: string | null }) {
  const map: Record<string, { label: string; cls: string }> = {
    aktiv_kunde: { label: "aktiv", cls: "bg-success/15 text-success" },
    sovende_kunde: { label: "sovende", cls: "bg-warning/20 text-warning-foreground" },
    servicekunde: { label: "servicekunde", cls: "bg-muted text-foreground" },
    tidligere_kunde: { label: "tidligere", cls: "bg-destructive/15 text-destructive" },
    nyt_emne: { label: "nyt emne", cls: "bg-muted text-muted-foreground" },
  };
  const m = type ? map[type] : null;
  if (!m) return <span className="text-xs text-muted-foreground">—</span>;
  return <span className={`text-xs font-medium px-2 py-0.5 rounded ${m.cls}`}>{m.label}</span>;
}

// "12 hele mdr. · sep 2025 – aug 2026" ud fra seneste hele måned.
function helMaanederTekst(sidsteHeleMaaned?: string | null): string {
  if (!sidsteHeleMaaned) return "";
  const y = parseInt(sidsteHeleMaaned.slice(0, 4), 10);
  const m = parseInt(sidsteHeleMaaned.slice(5, 7), 10);
  if (!y || !m) return "";
  const slut = new Date(Date.UTC(y, m - 1, 1));
  const start = new Date(Date.UTC(y, m - 12, 1));
  const fmt = (d: Date) =>
    `${d.toLocaleDateString("da-DK", { month: "short", timeZone: "UTC" }).replace(".", "")} ${d.getUTCFullYear()}`;
  return `12 hele mdr. · ${fmt(start)} – ${fmt(slut)}`;
}


function RevenueCard({
  label,
  current,
  prior,
  latestPeriod,
  kgCurrent,
  kgPrior,
}: {
  label: string;
  current: number;
  prior: number;
  latestPeriod?: string | null;
  kgCurrent?: number;
  kgPrior?: number;
}) {
  // Server-side har allerede pro-rateret 'prior' til samme dag-fraktion som
  // den partielle aktuelle måned (refPeriod), så her sammenlignes 1:1.
  const diff = current - prior;
  const pct = prior !== 0 ? Math.round((diff / Math.abs(prior)) * 100) : null;
  const up = diff > 0;
  const down = diff < 0;
  const Icon = up ? ArrowUp : down ? ArrowDown : Minus;
  const colorCls = up
    ? "text-emerald-600 dark:text-emerald-500"
    : down
    ? "text-destructive"
    : "text-muted-foreground";
  // Beskriv perioden — "År-til-Dato (jan–<måned> <år>)"
  let periodText = "mod de 12 mdr. før";
  if (latestPeriod) {
    const y = parseInt(latestPeriod.slice(0, 4), 10);
    const m = parseInt(latestPeriod.slice(5, 7), 10);
    const monthName = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("da-DK", {
      month: "short",
    });
    const today = new Date();
    const isCurMonth = today.getUTCFullYear() === y && today.getUTCMonth() + 1 === m;
    const day = isCurMonth ? today.getUTCDate() : null;
    periodText = day
      ? `jan–${day}. ${monthName} ${y} vs. samme periode ${y - 1}`
      : `jan–${monthName} ${y} vs. samme periode ${y - 1}`;
  }

  const hasKg = kgCurrent != null && kgPrior != null;
  const kgDiff = hasKg ? kgCurrent! - kgPrior! : 0;
  const kgPct = hasKg && kgPrior !== 0 ? Math.round((kgDiff / Math.abs(kgPrior!)) * 100) : null;
  const kgUp = kgDiff > 0;
  const kgDown = kgDiff < 0;
  const KgIcon = kgUp ? ArrowUp : kgDown ? ArrowDown : Minus;
  const kgColorCls = kgUp
    ? "text-emerald-600 dark:text-emerald-500"
    : kgDown
    ? "text-destructive"
    : "text-muted-foreground";
  const fmtKgVal = (n: number) => Math.round(n).toLocaleString("da-DK") + " kg";

  return (
    <Card className="p-4">
      <div className="text-xs text-muted-foreground mb-1">{label}</div>
      <div className="text-2xl font-semibold tabular-nums">{fmtKr(current)}</div>
      <div className="text-xs text-muted-foreground mt-1 flex items-center gap-1 flex-wrap">
        <span className={`inline-flex items-center gap-0.5 ${colorCls}`}>
          <Icon className="h-3 w-3" />
          {pct === null ? "—" : `${Math.abs(pct)} %`}
        </span>
        <span>· {periodText} (~{fmtKr(Math.round(prior))})</span>
      </div>
      {hasKg && (
        <div className="text-xs text-muted-foreground mt-2 pt-2 border-t flex items-center gap-1 flex-wrap">
          <span className="font-medium text-foreground tabular-nums">{fmtKgVal(kgCurrent!)}</span>
          <span className={`inline-flex items-center gap-0.5 ${kgColorCls}`}>
            <KgIcon className="h-3 w-3" />
            {kgPct === null ? "—" : `${Math.abs(kgPct)} %`}
          </span>
          <span>kg kaffe/te/choko/drikke · {periodText} (~{fmtKgVal(kgPrior!)})</span>
        </div>
      )}
    </Card>
  );
}


function RankingTable({
  title,
  rows,
  valueLabel,
  valueField = "revenue12m",
  showTrend = true,
  showEmployees = false,
  emptyText = "Ingen data.",
  limit,
}: {
  title: string;
  rows: RankingRow[];
  valueLabel: string;
  valueField?: "revenue12m" | "revenueYtd" | "contribution12m" | "ratio";
  showTrend?: boolean;
  showEmployees?: boolean;
  emptyText?: string;
  limit?: number;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const shown = typeof limit === "number" ? rows.slice(0, limit) : rows;
  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full px-4 py-3 border-b border-border bg-muted/60 text-left hover:bg-muted flex items-center justify-between gap-2"
      >
        <h3 className="text-base font-bold text-foreground flex items-center gap-2">
          {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          {title}
        </h3>
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </button>
      {collapsed ? null : !rows.length ? (
        <div className="px-4 py-10 text-center text-sm text-muted-foreground">{emptyText}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left">#</th>
                <th className="px-3 py-2 text-left">Kunde</th>
                {showEmployees && <th className="px-3 py-2 text-right">Ansatte</th>}
                <th className="px-3 py-2 text-right">{valueLabel}</th>
                {showTrend && <th className="px-3 py-2 text-right">Mod 12 mdr. før</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const value =
                  valueField === "contribution12m"
                    ? r.contribution12m ?? 0
                    : valueField === "ratio"
                    ? r.ratio ?? 0
                    : valueField === "revenueYtd"
                    ? r.revenueYtd
                    : r.revenue12m;

                return (
                  <tr key={r.id} className="border-t border-border hover:bg-accent/30">
                    <td className="px-3 py-2 text-muted-foreground tabular-nums">{i + 1}</td>
                    <td className="px-3 py-2">
                      <Link
                        to="/virksomheder/$id"
                        params={{ id: r.id }}
                        className="font-medium hover:underline"
                      >
                        {r.name}
                      </Link>
                      {r.city && <div className="text-xs text-muted-foreground">{r.city}</div>}
                    </td>
                    {showEmployees && (
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.employees?.toLocaleString("da-DK") ?? "—"}
                      </td>
                    )}
                    <td className="px-3 py-2 text-right tabular-nums font-medium">
                      {valueField === "ratio"
                        ? `${fmtKr(value)} / ansat`
                        : value > 0
                        ? fmtKr(value)
                        : "—"}
                    </td>
                    {showTrend && (
                      <td className="px-3 py-2 text-right">
                        <Trend
                          current={r.revenue12m}
                          prior={r.revenue12mPrior}
                        />

                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Trend({ current, prior }: { current: number; prior: number }) {
  if (prior <= 0 && current <= 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const diff = current - prior;
  const pct = prior !== 0 ? Math.round((diff / Math.abs(prior)) * 100) : null;
  const up = diff > 0;
  const down = diff < 0;
  const Icon = up ? ArrowUp : down ? ArrowDown : Minus;
  const cls = up
    ? "text-emerald-600 dark:text-emerald-500"
    : down
    ? "text-destructive"
    : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs ${cls}`}>
      <Icon className="h-3 w-3" />
      {pct === null ? "ny" : `${Math.abs(pct)} %`}
    </span>
  );
}

function ScatterPlot({ points }: { points: ScatterPoint[] }) {
  const width = 760;
  const height = 360;
  const pad = { top: 16, right: 16, bottom: 36, left: 64 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  if (!points.length) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">
        Ingen datapunkter at vise — kræver aktive forhandlingskunder med medarbejdertal.
      </Card>
    );
  }

  // Log-scale for both axes (employees and revenue span many orders of magnitude)
  const xs = points.map((p) => Math.max(1, p.employees));
  const ys = points.map((p) => Math.max(1, p.revenue12m));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const lx = (v: number) =>
    pad.left + ((Math.log10(v) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin) || 1)) * innerW;
  const ly = (v: number) =>
    pad.top + innerH - ((Math.log10(v) - Math.log10(yMin)) / (Math.log10(yMax) - Math.log10(yMin) || 1)) * innerH;

  // Median split — "potentiale-zonen" = nedre højre kvadrant (mange ansatte, lav omsætning)
  const sortedX = [...xs].sort((a, b) => a - b);
  const sortedY = [...ys].sort((a, b) => a - b);
  const xMed = sortedX[Math.floor(sortedX.length / 2)];
  const yMed = sortedY[Math.floor(sortedY.length / 2)];
  const xMedPx = lx(xMed);
  const yMedPx = ly(yMed);

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold">
          Omsætning vs. medarbejdere ({points.length} kunder)
        </h3>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span className="h-3 w-3 rounded-sm bg-warning/30" /> Potentiale-zone
          </span>
        </div>
      </div>
      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" preserveAspectRatio="xMidYMid meet">
          {/* Potentiale-zone: nedre højre */}
          <rect
            x={xMedPx}
            y={yMedPx}
            width={pad.left + innerW - xMedPx}
            height={pad.top + innerH - yMedPx}
            className="fill-warning/20"
          />
          <text x={pad.left + innerW - 8} y={pad.top + innerH - 8} textAnchor="end" className="fill-warning-foreground text-[10px] font-medium">
            Potentiale
          </text>

          {/* Axes */}
          <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + innerH} className="stroke-border" />
          <line x1={pad.left} y1={pad.top + innerH} x2={pad.left + innerW} y2={pad.top + innerH} className="stroke-border" />

          {/* Axis labels */}
          <text x={pad.left + innerW / 2} y={height - 6} textAnchor="middle" className="fill-muted-foreground text-[11px]">
            Antal medarbejdere (log)
          </text>
          <text
            x={14}
            y={pad.top + innerH / 2}
            textAnchor="middle"
            transform={`rotate(-90 14 ${pad.top + innerH / 2})`}
            className="fill-muted-foreground text-[11px]"
          >
            Omsætning 12 mdr. (log)
          </text>

          {/* Ticks */}
          <text x={pad.left} y={pad.top + innerH + 14} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {xMin}
          </text>
          <text x={pad.left + innerW} y={pad.top + innerH + 14} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {xMax.toLocaleString("da-DK")}
          </text>
          <text x={pad.left - 6} y={pad.top + innerH} textAnchor="end" className="fill-muted-foreground text-[10px]">
            {fmtKr(yMin)}
          </text>
          <text x={pad.left - 6} y={pad.top + 8} textAnchor="end" className="fill-muted-foreground text-[10px]">
            {fmtKr(yMax)}
          </text>

          {/* Points */}
          {points.map((p) => (
            <a key={p.id} href={`/virksomheder/${p.id}`}>
              <circle
                cx={lx(Math.max(1, p.employees))}
                cy={ly(Math.max(1, p.revenue12m))}
                r={4}
                className="fill-primary/70 hover:fill-primary stroke-primary-foreground"
                strokeWidth={1}
              >
                <title>{`${p.name} — ${p.employees.toLocaleString("da-DK")} ansatte · ${fmtKr(p.revenue12m)}`}</title>
              </circle>
            </a>
          ))}
        </svg>
      </div>
    </Card>
  );
}

function classifyKaffe(c: PortfolioCompanyRow): "green" | "yellow" | "red" | "via" {
  if (c.supplied_via_id) return "via";
  if (c.rhythmClass === "normal") return "green";
  if (c.rhythmClass === "slower") return "yellow";
  return "red";
}

function classifyStatus(c: PortfolioCompanyRow): "aktiv" | "sovende" | "tidligere" | "service" | "paavejvaek" | "stoppet" | "andet" {
  if (c.stoppet) return "stoppet";
  if (c.customer_type === "aktiv_kunde") {
    // På vej væk = forventet køb er overskredet (samme regel som kundekortet).
    if (c.has_active_equipment && !c.supplied_via_id && c.overRytme) return "paavejvaek";
    return "aktiv";
  }
  if (c.customer_type === "sovende_kunde") return "sovende";
  if (c.customer_type === "servicekunde") return "service";
  if (c.customer_type === "tidligere_kunde") return "tidligere";
  return "andet";
}

const STOP_AARSAG_KORT: Record<string, string> = {
  tabt_til_konkurrent: "tabt til konkurrent",
  lukket: "lukket/ophørt",
  oensker_ikke_kontakt: "ønsker ikke kontakt",
};

function VindTilbageListe({ rows }: { rows: VindTilbageRow[] }) {
  const [alle, setAlle] = useState(false);
  const vist = alle ? rows : rows.slice(0, 5);
  return (
    <Card className="overflow-hidden">
      <div className="px-4 py-3 border-b border-border bg-muted/60">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-foreground">Vind tilbage</h3>
          <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
        </div>
        <p className="text-xs text-muted-foreground mt-0.5">
          Tabt til konkurrent — konkurrentaftalen udløber inden for 6 måneder (eller 12 måneder siden markeringen).
        </p>
      </div>
      {!rows.length ? (
        <div className="px-4 py-6 text-center text-sm text-muted-foreground">Ingen kunder at vinde tilbage lige nu.</div>
      ) : (
        <ul className="divide-y divide-border">
          {vist.map((r) => (
            <li key={r.stop_id} className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-accent/30">
              <div className="min-w-0">
                <Link to="/virksomheder/$id" params={{ id: r.company_id }} className="font-medium text-sm hover:underline truncate block">
                  {r.company_name}
                </Link>
                {r.lokation && <div className="text-xs text-muted-foreground truncate">{r.lokation}</div>}
              </div>
              <div className="text-right text-xs text-muted-foreground shrink-0">
                {r.konkurrent ?? "Konkurrent"}
                <div>
                  {r.udloeber
                    ? `udløber ${new Date(r.udloeber + "T00:00:00Z").toLocaleDateString("da-DK", { day: "numeric", month: "short", year: "numeric" })}`
                    : "ingen udløbsdato"}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 5 && (
        <button type="button" onClick={() => setAlle((v) => !v)} className="w-full px-4 py-2 text-xs text-muted-foreground hover:bg-accent/40 border-t border-border">
          {alle ? "Vis færre" : `Vis alle (${rows.length})`}
        </button>
      )}
    </Card>
  );
}

// Tærskler for hvornår en trend markeres som "kræver opmærksomhed".
// Justér her for at kalibrere — små kunder/små udsving forbliver neutrale.
const ATTENTION_MIN_REVENUE_12M = 25000; // kun "større" kunder (top ~10%)
const ATTENTION_DROP_KR = 3000; // mærkbart fald i kr fra start til slut af perioden
const ATTENTION_DROP_PCT = 0.20; // ELLER fald på 20%+ for større kunder

function Sparkline({
  months,
  growthPct,
  falder,
  vokser,
}: {
  months: { period: string; revenue: number }[];
  /** Samme mål som "Falder": forbrugsvarer 12 hele mdr. mod de 12 før. */
  growthPct: number | null;
  falder?: boolean;
  vokser?: boolean;
}) {
  const w = 80;
  const h = 22;
  if (!months.length) return <span className="text-xs text-muted-foreground">—</span>;
  const values = months.map((m) => m.revenue);
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`)
    .join(" ");
  const status: "down" | "up" | null = falder ? "down" : vokser ? "up" : null;
  const color = status === "down" ? "stroke-destructive" : status === "up" ? "stroke-emerald-600" : "stroke-muted-foreground/60";
  const pctLabel =
    growthPct == null ? null : `${growthPct < 0 ? "↓" : "↑"}${Math.abs(Math.round(growthPct))}%`;
  const tooltip = "Procent: forbrugsvarer de seneste 12 hele mdr. mod de 12 før";
  return (
    <span className="inline-flex items-center gap-1.5" title={tooltip}>
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="block">
        <polyline fill="none" strokeWidth={status ? 2 : 1.5} className={color} strokeLinecap="round" strokeLinejoin="round" points={points} />
      </svg>
      {pctLabel && (
        <span
          className={`text-[11px] font-medium tabular-nums ${
            status === "down" ? "text-destructive" : status === "up" ? "text-emerald-600" : "text-muted-foreground"
          }`}
        >
          {pctLabel}
        </span>
      )}
    </span>
  );
}

