import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { opfriskSoegegrundlag } from "@/components/company-filter/soegegrundlag-query";
import { hentKamListe } from "@/lib/kam.functions";
import { kamOpslag } from "@/lib/kam";
import { useServerFn } from "@tanstack/react-start";
import { cvrNorm, cvrGrupperQuery, type CvrGruppeInfo, type ListeItem } from "@/components/cvr-gruppe";
import { VirksomhedListe, paenBy, statusRang, type Sort } from "@/components/virksomhed-liste";
import { supabase } from "@/integrations/supabase/client";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { SegmentBadge } from "@/components/binding-status-badge";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Plus, X, Loader2, SlidersHorizontal, Search, Clock } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter } from "@/components/ui/sheet";
import { hentSenestAabnet, type SenestAabnet } from "@/lib/senest-aabnet";
import { OpretVirksomhedDialog } from "@/components/opret-virksomhed-dialog";
import { AssignToListDialog } from "@/components/assign-to-list-dialog";
import {
  CompanyFilterBar,
  CompanyFilterPanel,
  DEFAULT_FILTERS,
  FilterState,
  FilterTemplate,
  normalizeFilterConfig,
  useCompanyFilter,
} from "@/components/company-filter";
import {
  FilterLinje,
  Hurtigvalg,
  FlereFiltre,
  FilterChips,
  filterChips,
} from "@/components/company-filter";
import { toast } from "sonner";
import { antalMatchendeKonti, lokationHit, matchendeKonti, matchKonto, sorterEfterMatch, stavefejlsforslag, tolkSoegning } from "@/components/company-filter/company-search";
import { CustomerStatusBadge } from "@/components/customer-status-info";
import { SOEGE_STATUSSER } from "@/components/company-filter/status-oversigt";

export const Route = createFileRoute("/_authenticated/virksomheder")({
  component: VirksomhederListe,
  head: () => ({ meta: [
    { title: "Virksomheder | Frellsen CRM" },
    { name: "description", content: "Find virksomheder og konti i Frellsen CRM." },
    { property: "og:title", content: "Virksomheder | Frellsen CRM" },
    { property: "og:description", content: "Find virksomheder og konti i Frellsen CRM." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

const RECENT_KEY = "recently_imported_ids";
const PAGE_SIZE = 50;

const firstFilled = (...values: Array<string | null | undefined>) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
};

function VirksomhederListe() {
  const auth = useAuth();
  const navigate = useNavigate();
  // Salgssupport arbejder på tværs af sælgere → samme filter-/visningsadgang som admin.
  const isAdmin = auth.role === "admin" || auth.role === "salgssupport";
  const isSupport = auth.role === "salgssupport";

  const qc = useQueryClient();
  const [recentIds, setRecentIds] = useState<string[] | null>(null);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(RECENT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { ids: string[]; at: number };
        if (
          parsed.at &&
          Date.now() - parsed.at < 30 * 60 * 1000 &&
          Array.isArray(parsed.ids)
        ) {
          setRecentIds(parsed.ids);
        } else {
          sessionStorage.removeItem(RECENT_KEY);
        }
      }
    } catch {}
  }, []);

  const {
    rows,
    filtered,
    statusCounts,
    loading,
    q,
    setQ,
    soegQ,
    rang,
    indeks,
    lokationerKlar,
    bagefter,
    aktivStatus,
    setStatus,
    visteFiltre,
    setVisteFiltre,
    filters,
    setFilters,
    assignmentMap,
    locationMap,
    sellers,
    municipalities,
    ringelisteMap,
    isFilterActive,
  } = useCompanyFilter({ isAdmin, restrictToIds: recentIds, userId: auth.user?.id ?? null, soegAlleStatusser: true });

  // Standard sælgervalg: "Mine kunder" for sælgere, "Alle" for admin/salgssupport.
  const defaultSaelger = isAdmin ? "alle" : "mine";
  const baseFilters = useMemo(() => ({ ...DEFAULT_FILTERS, saelger: defaultSaelger, customerTypes: ["aktiv_kunde"] }), [defaultSaelger]);
  const storeKey = auth.user?.id ? `virksomheder-filtre-v2:${auth.user.id}` : null;
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (restored || auth.loading || !storeKey) return;
    try {
      const raw = sessionStorage.getItem(storeKey);
      if (raw) {
        const saved = JSON.parse(raw);
        setFilters(normalizeFilterConfig(saved.filters));
        if (typeof saved.q === "string") setQ(saved.q);
      } else {
        setFilters(baseFilters);
      }
    } catch {
      setFilters(baseFilters);
    }
    setRestored(true);
  }, [restored, auth.loading, storeKey, baseFilters, setFilters, setQ]);
  useEffect(() => {
    if (!restored || !storeKey) return;
    try {
      sessionStorage.setItem(storeKey, JSON.stringify({ filters, q }));
    } catch {}
  }, [restored, storeKey, filters, q]);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<Sort>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [templates, setTemplates] = useState<FilterTemplate[]>([]);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);

  const isMobile = useIsMobile();
  const userId = auth.user?.id ?? null;
  // På mobil: vis kun "mine" virksomheder ved start, så sælgerne ikke møder 16k+ rækker.
  // Aktiveres KUN når søgefeltet er tomt og ingen filtre er sat — så søgning rammer hele basen.
  // Salgssupport har ingen egen portefølje → filteret giver ikke mening og deaktiveres.
  const mobileMineActive = false;
  const [mobilFiltre, setMobilFiltre] = useState(false);
  const [mobilAntal, setMobilAntal] = useState(PAGE_SIZE);
  const [senest, setSenest] = useState<SenestAabnet[]>([]);
  useEffect(() => setSenest(hentSenestAabnet(userId)), [userId]);
  const displayed = filtered;

  const loadTemplates = async () => {
    const { data } = await (supabase as any)
      .from("filter_templates")
      .select("id, name, filter_config")
      .order("created_at", { ascending: false });
    setTemplates(data ?? []);
  };
  useEffect(() => {
    loadTemplates();
  }, [isAdmin]);

  useEffect(() => {
    setPage(0);
    setMobilAntal(PAGE_SIZE);
  }, [filters, soegQ, aktivStatus, recentIds, mobileMineActive, sort]);

  // CVR-grupper: konti med samme (normaliserede) CVR vises som én række.
  const grupperQ = useQuery(cvrGrupperQuery);
  // KAM-mærket: ét samlet kald til hele listen; hentes på ny, hver gang listen åbnes.
  const hentKam = useServerFn(hentKamListe);
  // Hentes først, når søgegrundlaget er på plads, så det ikke forsinker søgningen.
  const kamQ = useQuery({ queryKey: ["kam-liste"], queryFn: () => hentKam(), staleTime: 0, refetchOnMount: "always", enabled: bagefter });
  const kamNavn = useMemo(() => {
    if (!kamQ.data) return undefined;
    const slaaOp = kamOpslag(kamQ.data.aftaler, kamQ.data.rows, kamQ.data.navne);
    return (r: (typeof rows)[number]) =>
      slaaOp({ id: r.id, cvr: r.cvr, segment1: r.customer_segment_1 ?? null, segment2: r.customer_segment_2, segment3: r.customer_segment_3 ?? null });
  }, [kamQ.data]);
  const [aabneGrupper, setAabneGrupper] = useState<Set<string>>(new Set());
  // Konti pr. CVR afhænger kun af de hentede data – ikke af søgeteksten – og beregnes derfor ikke ved hvert tastetryk.
  const alleIGruppe = useMemo(() => {
    const alleIGruppe = new Map<string, typeof rows>();
    for (const r of rows) {
      if ((r as any).afloest_af_company_id) continue;
      const n = cvrNorm(r.cvr);
      if (!n) continue;
      const a = alleIGruppe.get(n);
      a ? a.push(r) : alleIGruppe.set(n, [r]);
    }
    return alleIGruppe;
  }, [rows]);
  const grundItems = useMemo(() => {
    const soeg = soegQ.trim().length > 0;
    const ud: ListeItem[] = [];
    const set = new Map<string, Extract<ListeItem, { kind: "gruppe" }>>();
    for (const r of displayed) {
      const n = cvrNorm(r.cvr);
      const alle = n ? alleIGruppe.get(n) : undefined;
      if (!n || !alle || alle.length < 2 || (r as any).afloest_af_company_id) {
        ud.push({ kind: "en", row: r });
        continue;
      }
      let g = set.get(n);
      if (!g) {
        g = { kind: "gruppe", cvr: n, konti: [], hits: new Set(), tvungen: soeg };
        set.set(n, g);
        ud.push(g);
      }
      g.konti.push(r);
      if (soeg) g.hits.add(r.id);
    }
    // Hele gruppen bevares til overskriften og eksplicit "Vis alle".
    if (soeg) for (const g of set.values()) g.konti = [...(alleIGruppe.get(g.cvr) ?? [])];
    return ud;
  }, [alleIGruppe, displayed, soegQ]);

  // Omsætning 12 mdr. pr. konto (kun hvor brugeren må se kontosalg).
  const omsQ = useQuery({
    queryKey: ["konto-oms-12m", rows.length],
    enabled: rows.length > 0 && bagefter,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const ids = rows.map((r) => r.id);
      const m = new Map<string, number>();
      const bidder = [];
      for (let i = 0; i < ids.length; i += 1000) bidder.push(ids.slice(i, i + 1000));
      const svar = await Promise.all(bidder.map((b) => (supabase as any).rpc("konto_oms_12m", { _ids: b })));
      for (const { data, error } of svar) {
        if (error) throw error;
        for (const x of data ?? []) m.set(x.company_id, Number(x.oms_12m));
      }
      return m;
    },
  });

  const items = useMemo(() => {
    const navn = (it: ListeItem) => (it.kind === "en" ? it.row.name : grupperQ.data?.get(it.cvr)?.cvr_navn || it.konti[0]?.name || "");
    // Under søgning: bedste match først. En kolonnesortering, brugeren selv har valgt, går forud.
    if (!sort) return soegQ.trim() ? sorterEfterMatch(grundItems, rang, navn) : grundItems;
    const oms = (it: ListeItem) =>
      it.kind === "en"
        ? omsQ.data?.get(it.row.id) ?? -1
        : grupperQ.data?.get(it.cvr)?.oms_12m ?? it.konti.reduce((s, k) => s + (omsQ.data?.get(k.id) ?? 0), 0);
    const status = (it: ListeItem) =>
      it.kind === "en" ? statusRang(it.row.customer_type) : Math.min(...it.konti.map((k) => statusRang(k.customer_type)));
    return [...grundItems].sort((a, b) => {
      const v =
        sort.key === "navn" ? navn(a).localeCompare(navn(b), "da") : sort.key === "oms" ? oms(a) - oms(b) : status(a) - status(b);
      return v * sort.dir;
    });
  }, [grundItems, sort, omsQ.data, grupperQ.data, soegQ, rang]);
  const antalKonti = useMemo(() => antalMatchendeKonti(items), [items]);
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  // Mobil: "Vis flere" i stedet for sidetal.
  const pageItems = useMemo(
    () => (isMobile ? items.slice(0, mobilAntal) : items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)),
    [isMobile, items, mobilAntal, page],
  );
  const aktiveChips = filterChips(visteFiltre, setVisteFiltre, sellers, defaultSaelger);
  // Søgningen er ikke færdig, mens resultatet er bagud i forhold til feltet, eller afdelingerne stadig hentes.
  const soegerStadig = q.trim().length > 0 && (q !== soegQ || !lokationerKlar);
  // "Mente du …": beregnes kun ved 0–2 hits og er aldrig en del af resultatet, tællerne eller massevalget.
  const forslag = useMemo(() => {
    if (loading || !soegQ.trim() || !lokationerKlar || antalKonti > 2) return [];
    const hits = new Set(items.flatMap((it) => matchendeKonti(it).map((k) => k.id)));
    const kandidater = rows
      .filter((r) => !(r as any).afloest_af_company_id && indeks.has(r.id))
      .map((r) => ({ id: r.id, navn: r.name, status: r.customer_type, ix: indeks.get(r.id)!, row: r }));
    return stavefejlsforslag(tolkSoegning(soegQ), kandidater, hits).map((k) => k.row);
  }, [loading, soegQ, lokationerKlar, antalKonti, items, rows, indeks]);
  const pageRows = useMemo(() => pageItems.flatMap(matchendeKonti), [pageItems]);

  const clearRecent = () => {
    sessionStorage.removeItem(RECENT_KEY);
    setRecentIds(null);
  };

  const selectAllOnPage = (check: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      pageRows.forEach((r) => (check ? next.add(r.id) : next.delete(r.id)));
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelected(new Set(items.flatMap((it) => matchendeKonti(it).map((k) => k.id))));
  };

  const allOnPageSelected =
    pageRows.length > 0 && pageRows.every((r) => selected.has(r.id));

  const selectedCompanies = useMemo(
    () =>
      rows
        .filter((r) => selected.has(r.id))
        .map((r) => ({ id: r.id, municipality: r.municipality })),
    [rows, selected],
  );

  const applyTemplate = (tplId: string) => {
    const t = templates.find((x) => x.id === tplId);
    if (!t) return;
    setFilters(normalizeFilterConfig(t.filter_config));
    setFiltersOpen(true);
    toast.success(`Skabelon "${t.name}" indlæst`);
  };

  const deleteTemplate = async (id: string) => {
    const { error } = await (supabase as any)
      .from("filter_templates")
      .delete()
      .eq("id", id);
    if (error) toast.error(error.message);
    else {
      toast.success("Skabelon slettet");
      loadTemplates();
    }
  };

  const saelgerMap = useMemo(() => new Map(sellers.map((s) => [s.id, s.full_name])), [sellers]);
  const saelgerNavn = (r: (typeof displayed)[number]) => {
    const id = (r as any).assigned_to ?? (locationMap.get(r.id) ?? []).find((l) => l.saelger_user_id)?.saelger_user_id;
    return id ? saelgerMap.get(id) ?? null : null;
  };

  // "Afdeling: …" vises, når kontoens egne felter ikke forklarer hittet – efter samme matchregler som søgningen.
  const lokHitLinje = (r: (typeof displayed)[number]) => {
    const rawQuery = soegQ.trim();
    if (!rawQuery) return null;
    const ix = indeks.get(r.id);
    if (ix && matchKonto({ ...ix, lok: [] }, tolkSoegning(rawQuery)) !== null) return null;
    const hit = lokationHit(locationMap.get(r.id) ?? [], rawQuery);
    if (!hit) return null;
    const match = hit.lokation;
    const parts = [firstFilled(match.address), [firstFilled(match.zip), paenBy(match.city)].filter(Boolean).join(" ")]
      .filter((x) => x && x.trim())
      .join(", ");
    return (
      <div className="text-xs text-primary truncate">
        Afdeling: {hit.penhed ? `${hit.penhed}, ` : ""}
        {parts || "uden adresse"}
      </div>
    );
  };

  // Selve listen tegnes kun om, når noget, den viser, er ændret – ikke for hvert tastetryk, mens søgningen
  // endnu er ved at blive beregnet. Det holder søgefeltet flydende på telefonen.
  const liste = useMemo(
    () => (
      <VirksomhedListe
        key={soegQ.trim()}
        items={pageItems}
        isAdmin={isAdmin && !isMobile}
        selected={selected}
        setSelected={setSelected}
        omsMap={omsQ.data}
        saelgerNavn={saelgerNavn}
        ikkeTildelt={(r) => isAdmin && (assignmentMap.get(r.id) ?? []).length === 0}
        ekstraLinje={lokHitLinje}
        grupper={grupperQ.data}
        ringelisteMap={ringelisteMap}
        kamNavn={kamNavn}
        aabne={aabneGrupper}
        toggleGruppe={(cvr) =>
          setAabneGrupper((prev) => {
            const n = new Set(prev);
            n.has(cvr) ? n.delete(cvr) : n.add(cvr);
            return n;
          })
        }
        sort={sort}
        setSort={setSort}
      />
    ),
    // saelgerNavn, lokHitLinje og ikkeTildelt afhænger kun af værdierne herunder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [soegQ, pageItems, isAdmin, isMobile, selected, omsQ.data, saelgerMap, locationMap, assignmentMap, indeks, grupperQ.data, ringelisteMap, kamNavn, aabneGrupper, sort],
  );

  return (
    <div className="px-4 md:px-8 py-4 md:py-8 max-w-7xl mx-auto pb-32 md:pb-32">
      <div className="flex items-center justify-between mb-4 md:mb-6 gap-2">
        <h1 className="text-xl md:text-3xl font-semibold">Virksomheder</h1>
        <OpretVirksomhedDialog
          trigger={
            <Button size="sm">
              <Plus className="h-4 w-4 md:mr-1" />
              <span className="hidden md:inline">Opret virksomhed</span>
            </Button>
          }
        />
      </div>

      {recentIds && recentIds.length > 0 && (
        <Card className="p-3 mb-3 flex items-center justify-between bg-primary/5 border-primary/30">
          <div className="text-sm">
            Viser <strong>{recentIds.length}</strong> nyligt importerede
            virksomheder.
          </div>
          <Button size="sm" variant="ghost" onClick={clearRecent}>
            <X className="h-4 w-4 mr-1" /> Ryd filter
          </Button>
        </Card>
      )}



      {/* Mobil: søgning først, filtre i bottom sheet */}
      <div className="md:hidden sticky top-12 z-10 -mx-4 px-4 py-2 bg-background/95 backdrop-blur border-b mb-3 space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Navn, CVR, by, kundenr., telefon…"
              className="h-11 pl-9 text-base"
              aria-label="Søg virksomheder"
            />
          </div>
          <Button variant="outline" className="h-11 shrink-0 relative" onClick={() => setMobilFiltre(true)}>
            <SlidersHorizontal className="h-4 w-4 mr-1" /> Filtre
            {aktiveChips.length > 0 && (
              <span className="ml-1 rounded-full bg-primary text-primary-foreground text-[11px] min-w-5 h-5 px-1 inline-flex items-center justify-center">
                {aktiveChips.length}
              </span>
            )}
          </Button>
        </div>
        {aktiveChips.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {aktiveChips.map((c, i) => (
              <span key={i} className="inline-flex items-center rounded-full bg-muted pl-2.5 text-xs">
                {c.l}
                <button type="button" onClick={c.clear} aria-label={`Fjern ${c.l}`} className="px-2 py-1.5 text-muted-foreground">
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      <Sheet open={mobilFiltre} onOpenChange={setMobilFiltre}>
        <SheetContent side="bottom" className="md:hidden rounded-t-2xl max-h-[85vh] flex flex-col p-0">
          <SheetHeader className="px-4 pt-4">
            <SheetTitle>Filtre</SheetTitle>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto px-4 py-2 space-y-3">
            <FilterLinje filters={visteFiltre} setFilters={setVisteFiltre} sellers={sellers} defaultSaelger={defaultSaelger} hideStatus />
            <FlereFiltre filters={visteFiltre} setFilters={setVisteFiltre} isAdmin={isAdmin} />
          </div>
          <SheetFooter className="flex-row gap-2 border-t px-4 py-3" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
            <Button variant="outline" className="h-11 flex-1" onClick={() => setFilters(baseFilters)}>Nulstil</Button>
            <Button className="h-11 flex-1" onClick={() => setMobilFiltre(false)}>
              Vis {items.length.toLocaleString("da-DK")} virksomheder
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {!q.trim() && senest.length > 0 && (
        <div className="md:hidden mb-3">
          <div className="text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> Senest åbnet</div>
          <Card className="divide-y overflow-hidden">
            {senest.map((f) => (
              <Link key={f.id} to="/virksomheder/$id" params={{ id: f.id }} className="flex min-h-11 flex-col justify-center px-3 py-1.5">
                <span className="text-sm font-medium line-clamp-1">{f.name}</span>
                {f.city && <span className="text-xs text-muted-foreground">{paenBy(f.city)}</span>}
              </Link>
            ))}
          </Card>
        </div>
      )}

      <div className="hidden md:block sticky top-12 md:static z-10 -mx-3 md:mx-0 px-3 md:px-0 py-2 md:py-0 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:bg-transparent md:backdrop-blur-none border-b md:border-0 mb-3">
        <CompanyFilterBar
          q={q}
          onQChange={setQ}
          filtersOpen={filtersOpen}
          setFiltersOpen={setFiltersOpen}
          isFilterActive={false}
          onReset={() => setFilters(baseFilters)}
          showFilterButton={false}
        />
        <div className="mt-2 space-y-2">
          <FilterLinje filters={visteFiltre} setFilters={setVisteFiltre} sellers={sellers} defaultSaelger={defaultSaelger} hideStatus />
          {templates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground mr-1">Skabeloner:</span>
              {templates.map((t) => (
                <span key={t.id} className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1">
                  <button type="button" className="hover:underline" onClick={() => applyTemplate(t.id)}>{t.name}</button>
                  <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => deleteTemplate(t.id)} aria-label="Slet skabelon">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <FlereFiltre filters={visteFiltre} setFilters={setVisteFiltre} isAdmin={isAdmin} />
        </div>
      </div>

      <div className="mb-2 hidden md:flex flex-wrap items-center gap-2">
        <FilterChips filters={visteFiltre} setFilters={setVisteFiltre} sellers={sellers} defaultSaelger={defaultSaelger} onReset={() => setFilters(baseFilters)} />
        {isFilterActive && (
          <Button size="sm" variant="outline" className="h-7 text-xs hidden sm:inline-flex" onClick={() => setSaveTemplateOpen(true)}>
            Gem som skabelon
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 mb-4 border-b pb-3" role="group" aria-label="Kundestatus i søgeresultatet">
        {[...SOEGE_STATUSSER, { value: "alle", label: "Alle" }].map(({ value, label }) => {
          const valgt = value === "alle" ? aktivStatus.length === 0 : aktivStatus.length === 1 && aktivStatus[0] === value;
          return <Button key={value} variant={valgt ? "default" : "outline"} size="sm" aria-pressed={valgt}
            onClick={() => setStatus(value === "alle" ? [] : [value])}>
            {label} <span className="ml-2 tabular-nums">{loading ? "…" : (statusCounts[value] ?? 0).toLocaleString("da-DK")}</span>
          </Button>;
        })}
      </div>
      <div className="md:hidden text-sm text-muted-foreground mb-2">
        <strong className="text-foreground">{items.length.toLocaleString("da-DK")}</strong> virksomheder ({antalKonti.toLocaleString("da-DK")} konti)
      </div>
      <div className="hidden md:block text-sm text-muted-foreground mb-2">
        <strong className="text-foreground">{items.length.toLocaleString("da-DK")}</strong> virksomheder ({antalKonti.toLocaleString("da-DK")} konti)
        {items.length > 0 && <> · Side {page + 1} af {totalPages}</>}
      </div>

      <Card className="overflow-hidden">
        {loading ? (
          <p className="p-4 text-sm text-muted-foreground">Indlæser…</p>
        ) : displayed.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground" role="status">
            {soegerStadig
              ? "Søger stadig …"
              : soegQ.trim()
                ? "Ingen virksomheder matcher søgningen."
                : "Ingen virksomheder med den valgte status."}
          </p>
        ) : (
          <>
            {isAdmin && !isMobile && (
              <div className="flex items-center justify-between gap-3 px-3 md:px-4 py-2 border-b text-sm">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={allOnPageSelected}
                    onCheckedChange={(v) => selectAllOnPage(!!v)}
                  />
                  Vælg alle på siden ({pageRows.length.toLocaleString("da-DK")} konti)
                </label>
                {selected.size < antalKonti && (
                  <button
                    className="text-primary hover:underline text-xs"
                    onClick={selectAllFiltered}
                  >
                    Vælg alle {antalKonti.toLocaleString("da-DK")} konti, der matcher
                  </button>
                )}
              </div>
            )}
            {liste}
          </>
        )}
      </Card>

      {!loading && soegerStadig && displayed.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" role="status">Søger stadig …</p>
      )}

      {forslag.length > 0 && (
        <section aria-label="Forslag ved stavefejl" className="mt-4 rounded-lg border border-dashed p-3">
          <h2 className="text-sm font-medium">Mente du …</h2>
          <p className="text-xs text-muted-foreground mb-2">Forslag, der ligner det, du skrev. De er ikke en del af søgeresultatet.</p>
          <ul className="divide-y">
            {forslag.map((r) => (
              <li key={r.id}>
                <Link to="/virksomheder/$id" params={{ id: r.id }} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 min-h-11 py-1.5 text-sm hover:bg-muted/50 rounded-sm px-1">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[[r.zip, paenBy(r.city)].filter(Boolean).join(" "), r.visma_id ? `Kundenr. ${r.visma_id}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <CustomerStatusBadge type={r.customer_type as any} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {isMobile && items.length > mobilAntal && (
        <Button variant="outline" className="w-full h-11 mt-3" onClick={() => setMobilAntal((n) => n + PAGE_SIZE)}>
          Vis flere ({(items.length - mobilAntal).toLocaleString("da-DK")} tilbage)
        </Button>
      )}

      {!isMobile && items.length > PAGE_SIZE && (
        <div className="flex items-center justify-between mt-3 text-sm">
          <Button
            variant="outline"
            size="sm"
            disabled={page === 0}
            onClick={() => setPage((p) => p - 1)}
          >
            Forrige
          </Button>
          <span className="text-muted-foreground">
            Side {page + 1} af {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Næste
          </Button>
        </div>
      )}

      {isAdmin && !isMobile && selected.size > 0 && (
        <div
          className="fixed left-2 right-2 md:left-1/2 md:right-auto md:-translate-x-1/2 bottom-16 md:bottom-4 z-50 bg-background border shadow-lg rounded-2xl md:rounded-full px-3 md:px-4 py-2 flex flex-wrap items-center justify-center gap-2 md:gap-3"
          style={{ marginBottom: "env(safe-area-inset-bottom)" }}
        >
          <span className="text-sm font-medium">{selected.size} valgt</span>
          <div className="hidden md:block h-5 w-px bg-border" />
          <Button size="sm" onClick={() => setAssignOpen(true)}>
            <span className="md:hidden">Tildel liste</span>
            <span className="hidden md:inline">Tildel til kontaktliste</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setReassignOpen(true)}
          >
            <span className="md:hidden">Skift sælger</span>
            <span className="hidden md:inline">Skift ansvarlig sælger</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSelected(new Set())}
          >
            <X className="h-4 w-4 md:mr-1" />
            <span className="hidden md:inline">Fjern markering</span>
          </Button>
        </div>
      )}

      <AssignToListDialog
        open={assignOpen}
        onOpenChange={setAssignOpen}
        companies={selectedCompanies}
        onAssigned={() => {
          setSelected(new Set());
          navigate({ to: "/kontaktlister" });
        }}
      />

      <SaveTemplateDialog
        open={saveTemplateOpen}
        onOpenChange={setSaveTemplateOpen}
        filters={filters}
        onSaved={() => loadTemplates()}
      />

      <ReassignSellerDialog
        open={reassignOpen}
        onOpenChange={setReassignOpen}
        companyIds={Array.from(selected)}
        sellers={sellers}
        onDone={async () => {
          setSelected(new Set());
          setReassignOpen(false);
          void opfriskSoegegrundlag(qc);
          toast.success("Ansvarlig sælger opdateret");
        }}
      />
    </div>
  );
}

function SaveTemplateDialog({
  open,
  onOpenChange,
  filters,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  filters: FilterState;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim()) {
      toast.error("Navn er påkrævet");
      return;
    }
    setSaving(true);
    const { data: userRes } = await supabase.auth.getUser();
    const { error } = await (supabase as any).from("filter_templates").insert({
      name: name.trim(),
      created_by: userRes.user?.id,
      filter_config: filters,
    });
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`Skabelon "${name}" gemt`);
    setName("");
    onOpenChange(false);
    onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Gem filter som skabelon</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Label>Navn</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Fx: Sovende kunder Jylland uden maskine"
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annullér
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Gem skabelon
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReassignSellerDialog({
  open,
  onOpenChange,
  companyIds,
  sellers,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  companyIds: string[];
  sellers: { id: string; full_name: string }[];
  onDone: () => void;
}) {
  const [sellerId, setSellerId] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!sellerId) {
      toast.error("Vælg en sælger");
      return;
    }
    setSaving(true);
    const CHUNK = 150;
    for (let i = 0; i < companyIds.length; i += CHUNK) {
      const slice = companyIds.slice(i, i + CHUNK);
      const { error } = await supabase
        .from("contact_list_assignments")
        .update({ assigned_to: sellerId })
        .in("company_id", slice);
      if (error) {
        setSaving(false);
        toast.error(error.message);
        return;
      }
    }
    setSaving(false);
    setSellerId("");
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Skift ansvarlig sælger for {companyIds.length} virksomheder
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Opdaterer alle eksisterende tildelinger på de valgte virksomheder.
          Virksomheder uden tildeling påvirkes ikke — brug "Tildel til
          kontaktliste" til dem.
        </p>
        <div className="space-y-2">
          <Label>Ny ansvarlig sælger</Label>
          <Select value={sellerId} onValueChange={setSellerId}>
            <SelectTrigger>
              <SelectValue placeholder="Vælg sælger…" />
            </SelectTrigger>
            <SelectContent>
              {sellers.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.full_name || "Uden navn"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annullér
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Opdater
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
