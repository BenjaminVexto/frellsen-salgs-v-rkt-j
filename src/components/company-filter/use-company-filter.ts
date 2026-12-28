import { toast } from "sonner";
import { hentAlle } from "@/lib/hent-alle";
import { hentRingelisteMap, udledRingelisteMaerke, type RingelisteInfo } from "@/lib/ringeliste-maerke";
import { useCallback, useDeferredValue, useEffect, useMemo, useState, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { cvrGrupperQuery, cvrNorm } from "@/components/cvr-gruppe";
import { supabase } from "@/integrations/supabase/client";
import { useAfdeling } from "@/contexts/afdeling-context";
import { indekserKonto, matchKonto, tolkSoegning, type KontoIndeks } from "./company-search";
import { gaeldendeStatus, matcherKundestatus, soegeValgEfterTekst, statusAntal } from "./status-oversigt";
export { lokationMatcher } from "./company-search";
import {
  AssignmentRow,
  CompanyRow,
  DEFAULT_FILTERS,
  EquipmentSummary,
  FilterState,
  LocationLite,
  Seller,
  isFilterActive as computeIsFilterActive,
} from "./types";

const COMPANY_COLS =
  "id,name,visma_enhed,cvr,address,city,zip,municipality,customer_type,sources,customer_segment_1,customer_segment_2,afdeling_nr,last_purchase_date,last_sales_date,last_consumable_sales_date,has_active_equipment,employees,is_public,binding_status,customer_segment_3,customer_category,afloest_af_company_id,assigned_to,visma_id,visma_delivery_id,koeber_paa_konto,phone";

function matchesMachines(eq: EquipmentSummary | undefined, modes: string[]) {
  if (!modes.length) return true;
  return modes.some((m) => {
    if (m === "leased") return !!eq?.hasLeased;
    if (m === "free_loan") return !!eq?.hasFreeLoan;
    if (m === "service") return !!eq?.hasService;
    if (m === "none") return !eq || !eq.hasAny;
    if (m === "any") return !!eq?.hasAny;
    return false;
  });
}

function matchesLastPurchase(date: string | null, modes: string[]) {
  if (!modes.length) return true;
  if (!date) return modes.includes("never");
  const d = new Date(date);
  const months = (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24 * 30.44);
  return modes.some((m) => {
    switch (m) {
      case "never":
        return false;
      case "0-3":
        return months < 3;
      case "3-6":
        return months >= 3 && months < 6;
      case "6-12":
        return months >= 6 && months < 12;
      case "12-18":
        return months >= 12 && months < 18;
      case "18+":
        return months >= 18;
      default:
        return false;
    }
  });
}

function matchesEmployees(n: number | null, ranges: string[]) {
  if (!ranges.length) return true;
  return ranges.some((r) => {
    if (r === "unknown") return n == null;
    if (n == null) return false;
    if (r === "lt10") return n < 10;
    if (r === "10-49") return n >= 10 && n <= 49;
    if (r === "50-199") return n >= 50 && n <= 199;
    if (r === "200+") return n >= 200;
    return false;
  });
}

export type UseCompanyFilterOptions = {
  isAdmin: boolean;
  restrictToIds?: string[] | null;
  initialFilters?: FilterState;
  userId?: string | null;
  initialQ?: string;
  /**
   * /virksomheder: med tekst i søgefeltet søges der i alle statusser, og et fanevalg under søgningen
   * gemmes ikke i filtrene. Andre sider lader status følge filtrene som hidtil.
   */
  soegAlleStatusser?: boolean;
};

export function useCompanyFilter({
  isAdmin,
  restrictToIds,
  initialFilters,
  userId,
  initialQ,
  soegAlleStatusser = false,
}: UseCompanyFilterOptions) {
  // Kosmetisk afdelingsfilter fra afdelingsvælgeren i topbaren.
  const { afdelingFilter } = useAfdeling();
  const [rows, setRows] = useState<CompanyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState(initialQ ?? "");
  // Filtreringen følger en udskudt kopi af søgeteksten, så indtastningen forbliver flydende – også på mobil.
  const soegQ = useDeferredValue(q);
  const [soegeValg, setSoegeValg] = useState<string[] | null>(null);
  const [lokationerKlar, setLokationerKlar] = useState(false);
  const [filters, setFilters] = useState<FilterState>(
    initialFilters ?? DEFAULT_FILTERS,
  );

  const [assignmentMap, setAssignmentMap] = useState<Map<string, string[]>>(
    new Map(),
  );
  const [locationMap, setLocationMap] = useState<Map<string, LocationLite[]>>(
    new Map(),
  );
  const [equipmentMap, setEquipmentMap] = useState<Map<string, EquipmentSummary>>(
    new Map(),
  );
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [ringelisteMap, setRingelisteMap] = useState<Map<string, RingelisteInfo>>(new Map());

  // Ringeliste-mærkat: nyeste kontaktliste-tildeling pr. virksomhed (alle tildelinger)
  useEffect(() => {
    let cancelled = false;
    hentRingelisteMap(supabase)
      .then((m) => !cancelled && setRingelisteMap(m))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Load companies
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      if (restrictToIds && restrictToIds.length) {
        // Portioner á 200 id'er – ellers bliver URL'en for lang og kaldet fejler stille.
        const all: any[] = [];
        for (let i = 0; i < restrictToIds.length; i += 200) {
          const { data, error } = await supabase
            .from("companies")
            .select(COMPANY_COLS)
            .in("id", restrictToIds.slice(i, i + 200));
          if (error) {
            toast.error("Kunne ikke hente de valgte virksomheder: " + error.message);
            break;
          }
          all.push(...(data ?? []));
        }
        all.sort((x, y) => String(x.name ?? "").localeCompare(String(y.name ?? ""), "da"));
        if (!cancelled) setRows(all as any);
        if (!cancelled) setLoading(false);
        return;
      }
      const PAGE = 1000;
      const all: any[] = [];
      for (let from = 0; ; from += PAGE) {
        let q0 = supabase
          .from("companies")
          .select(COMPANY_COLS)
          .order("name", { ascending: true });
        if (afdelingFilter != null) q0 = q0.eq("afdeling_nr", afdelingFilter);
        const { data, error } = await q0.range(from, from + PAGE - 1);
        if (error) break;
        const batch = data ?? [];
        all.push(...batch);
        if (batch.length < PAGE) break;
      }
      if (!cancelled) {
        setRows(all as any);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [restrictToIds, afdelingFilter]);

  // Assignments
  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      const data = await hentAlle<AssignmentRow>((f, t) =>
        supabase
          .from("contact_list_assignments")
          .select("company_id, assigned_to")
          .order("id")
          .range(f, t) as any,
      ).catch(() => [] as AssignmentRow[]);
      const m = new Map<string, string[]>();
      for (const r of rows as any[]) {
        if (r.assigned_to) m.set(r.id, [r.assigned_to]);
      }
      (data ?? []).forEach((a: AssignmentRow) => {
        const arr = m.get(a.company_id) ?? [];
        if (a.assigned_to && !arr.includes(a.assigned_to))
          arr.push(a.assigned_to);
        m.set(a.company_id, arr);
      });
      setAssignmentMap(m);
    })();
  }, [isAdmin, rows]);

  // Locations
  useEffect(() => {
    if (!rows.length) return;
    let afbrudt = false;
    setLokationerKlar(false);
    (async () => {
      const ids = rows.map((r) => r.id);
      const m = new Map<string, LocationLite[]>();
      const byLocId = new Map<string, LocationLite>();
      for (let i = 0; i < ids.length; i += 200) {
        const slice = ids.slice(i, i + 200);
        const data = await hentAlle<any>((fra, til) => (supabase as any)
          .from("locations")
          .select("id, company_id, city, address, zip, visma_delivery_no, saelger_user_id")
          .in("company_id", slice)
          .order("id")
          .range(fra, til));
        (data ?? []).forEach((l: any) => {
          const arr = m.get(l.company_id) ?? [];
          const lite: LocationLite = {
            city: l.city,
            address: l.address,
            zip: l.zip,
            visma_delivery_no: l.visma_delivery_no,
            saelger_user_id: l.saelger_user_id ?? null,
          };
          arr.push(lite);
          byLocId.set(l.id, lite);
          m.set(l.company_id, arr);
        });
      }
      setLocationMap(new Map(m));

      // P-numre + P-enhedsnavne koblet til lokationerne (kun egne afdelinger via RLS)
      const links: { p_nummer: string; location_id: string }[] = [];
      for (let from = 0; ; from += 1000) {
        const { data } = await (supabase as any)
          .from("location_pnr_link")
          .select("p_nummer, location_id")
          .in("kilde", ["auto", "manuel"])
          .not("location_id", "is", null)
          .range(from, from + 999);
        links.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }
      const navne = new Map<string, string>();
      const pnrs = Array.from(new Set(links.map((l) => l.p_nummer)));
      for (let i = 0; i < pnrs.length; i += 300) {
        const { data } = await (supabase as any)
          .from("cvr_penheder")
          .select("p_number, name")
          .in("p_number", pnrs.slice(i, i + 300));
        (data ?? []).forEach((p: any) => p.name && navne.set(p.p_number, p.name));
      }
      for (const l of links) {
        const lite = byLocId.get(l.location_id);
        if (!lite) continue;
        (lite.p_numre ??= []).push(l.p_nummer);
        const n = navne.get(l.p_nummer);
        if (n) (lite.penhed_navne ??= []).push(n);
      }
      setLocationMap(new Map(m));
    })()
      .catch(() => {})
      .finally(() => !afbrudt && setLokationerKlar(true));
    return () => {
      afbrudt = true;
    };
  }, [rows]);

  // Equipment
  useEffect(() => {
    if (!rows.length) return;
    (async () => {
      const ids = rows.map((r) => r.id);
      const locToCompany = new Map<string, string>();
      for (let i = 0; i < ids.length; i += 200) {
        const slice = ids.slice(i, i + 200);
        const { data: locs } = await (supabase as any)
          .from("locations")
          .select("id, company_id")
          .in("company_id", slice);
        (locs ?? []).forEach((l: any) =>
          locToCompany.set(l.id, l.company_id),
        );
      }
      const locIds = Array.from(locToCompany.keys());
      const summary = new Map<string, EquipmentSummary>();
      for (let i = 0; i < locIds.length; i += 200) {
        const slice = locIds.slice(i, i + 200);
        const { data: eq } = await (supabase as any)
          .from("location_equipment_units")
          .select(
            "location_id, agreement_type, is_free_loan, has_service_contract, machine_type",
          )
          .in("location_id", slice);
        (eq ?? []).forEach((u: any) => {
          const companyId = locToCompany.get(u.location_id);
          if (!companyId) return;
          const cur = summary.get(companyId) ?? {
            hasLeased: false,
            hasFreeLoan: false,
            hasService: false,
            hasAny: false,
            machineTypes: [],
          };
          cur.hasAny = true;
          if (u.is_free_loan) cur.hasFreeLoan = true;
          if (u.has_service_contract) cur.hasService = true;
          const at = (u.agreement_type ?? "").toLowerCase();
          if (!u.is_free_loan && /leje/.test(at)) cur.hasLeased = true;
          if (u.machine_type) cur.machineTypes.push(String(u.machine_type));
          summary.set(companyId, cur);
        });
      }
      setEquipmentMap(summary);
    })();
  }, [rows]);

  // Sellers — via SECURITY DEFINER-funktion, så sælgere også kan se hinanden
  useEffect(() => {
    (async () => {
      const { data } = await (supabase as any).rpc("aktive_saelgere");
      setSellers((data ?? []) as Seller[]);
    })();
  }, []);

  // Municipalities
  useEffect(() => {
    const set = new Set<string>();
    rows.forEach((r) => {
      if (r.municipality) set.add(r.municipality);
    });
    setMunicipalities(Array.from(set).sort());
  }, [rows]);

  // CVR-navne (juridisk navn) for grupper, så fritekst også rammer fx "Region Hovedstaden".
  const cvrGrupperQ = useQuery(cvrGrupperQuery);
  // Søgeindeks: felterne normaliseres én gang, når data er hentet – ikke ved hvert tastetryk.
  const indeks = useMemo(() => {
    const grupper = cvrGrupperQ.data;
    const m = new Map<string, KontoIndeks>();
    for (const r of rows) {
      m.set(r.id, indekserKonto(r as CompanyRow & { phone?: string | null }, locationMap.get(r.id) ?? [], grupper?.get(cvrNorm(r.cvr) ?? "")?.cvr_navn));
    }
    return m;
  }, [rows, locationMap, cvrGrupperQ.data]);

  const { statusCandidates, rang } = useMemo(() => {
    const soegning = soegQ.trim() ? tolkSoegning(soegQ) : null;
    const rang = new Map<string, number>();
    const statusCandidates = rows.filter((r) => {
      // Afløste debitorposter er som standard skjult (kun synlige via "Vis afløste").
      if (!filters.visAfloeste && (r as any).afloest_af_company_id) return false;
      if (soegning) {
        const ix = indeks.get(r.id);
        const hit = ix ? matchKonto(ix, soegning) : null;
        if (hit === null) return false;
        rang.set(r.id, hit);
      }
      if (filters.sources.length) {
        const src = r.sources ?? [];
        if (!filters.sources.some((s) => src.includes(s))) return false;
      }
      if (filters.assignment !== "all") {
        const assigns = assignmentMap.get(r.id) ?? [];
        if (filters.assignment === "unassigned" && assigns.length > 0)
          return false;
        if (filters.assignment === "assigned" && assigns.length === 0)
          return false;
        if (
          filters.assignment === "specific" &&
          (!filters.assignedToUserId ||
            !assigns.includes(filters.assignedToUserId))
        )
          return false;
      }
      // Ved fritekstsøgning søges i hele basen — sælgervalget ignoreres.
      if (filters.saelger !== "alle" && !soegQ.trim()) {
        const assigns = new Set<string>(assignmentMap.get(r.id) ?? []);
        const own = (r as any).assigned_to as string | null;
        if (own) assigns.add(own);
        // Sælger pr. lokation: virksomheden vises hos alle sælgere med en lokation.
        for (const l of locationMap.get(r.id) ?? []) if (l.saelger_user_id) assigns.add(l.saelger_user_id);
        if (filters.saelger === "ikke_tildelt") {
          if (assigns.size > 0) return false;
        } else if (filters.saelger === "mine") {
          if (!userId || !assigns.has(userId)) return false;
        } else if (!assigns.has(filters.saelger)) return false;
      }
      if (filters.omraade.trim()) {
        const o = filters.omraade.trim().toLowerCase();
        const m = (v: string | null | undefined) => (v ?? "").toLowerCase().includes(o);
        const locs = locationMap.get(r.id) ?? [];
        if (!(m(r.city) || m(r.municipality) || m(r.zip) || locs.some((l) => m(l.city) || m(l.zip))))
          return false;
      }
      const eq = equipmentMap.get(r.id);
      if (!matchesMachines(eq, filters.machines)) return false;
      if (filters.machineTypeQuery.trim()) {
        const needle = filters.machineTypeQuery.trim().toLowerCase();
        const types = eq?.machineTypes ?? [];
        if (!types.some((t) => t.toLowerCase().includes(needle)))
          return false;
      }
      if (
        filters.city &&
        !(r.city ?? "").toLowerCase().includes(filters.city.toLowerCase())
      )
        return false;
      if (filters.municipality && r.municipality !== filters.municipality)
        return false;
      if (filters.zipFrom || filters.zipTo) {
        const z = parseInt(r.zip ?? "");
        if (Number.isNaN(z)) return false;
        if (filters.zipFrom && z < parseInt(filters.zipFrom)) return false;
        if (filters.zipTo && z > parseInt(filters.zipTo)) return false;
      }
      if (!matchesLastPurchase(r.last_sales_date ?? r.last_purchase_date, filters.lastPurchase))
        return false;
      if (!matchesEmployees(r.employees, filters.employeeRanges))
        return false;
      if (filters.binding !== "all") {
        const kode = String(r.customer_segment_3 ?? "").match(/^\s*(\d+)\s*\[/)?.[1] ?? null;
        if (filters.binding === "udbud" && kode !== "40") return false;
        if (filters.binding === "offentlig_aftale" && kode !== "45") return false;
        if (filters.binding === "andre" && (kode === "40" || kode === "45")) return false;
      }
      if (filters.paaRingeliste) {
        const m = udledRingelisteMaerke(ringelisteMap.get(r.id) ?? { status: "", dato: null, listeNavn: null, ringere: [] });
        if (!m?.aktiv) return false;
      }
      return true;
    });
    return { statusCandidates, rang };
  }, [rows, soegQ, filters, assignmentMap, locationMap, equipmentMap, userId, indeks, ringelisteMap]);

  // Fanevalget under søgning gælder kun, til søgefeltet ryddes.
  useEffect(() => setSoegeValg((v) => soegeValgEfterTekst(q, v)), [q]);
  const soegerIStatus = soegAlleStatusser && q.trim().length > 0;
  /** Den status, listen faktisk viser. Under søgning på /virksomheder er det "Alle", til brugeren vælger en fane. */
  const aktivStatus = useMemo(
    () => (soegAlleStatusser ? gaeldendeStatus(q, filters.customerTypes, soegeValg) : filters.customerTypes),
    [soegAlleStatusser, q, filters.customerTypes, soegeValg],
  );
  /** Vælger status: under søgning kun for søgningen, ellers i de gemte filtre. */
  const setStatus = useCallback(
    (types: string[]) => (soegerIStatus ? setSoegeValg(types) : setFilters((f) => ({ ...f, customerTypes: types }))),
    [soegerIStatus],
  );
  /** Filtrene, som de ser ud lige nu (status under søgning er søgningens egen). */
  const visteFiltre = useMemo(() => (soegerIStatus ? { ...filters, customerTypes: aktivStatus } : filters), [soegerIStatus, filters, aktivStatus]);
  /** Som setFilters, men en statusændring under søgning overskriver aldrig den gemte status. */
  const setVisteFiltre = useCallback(
    (a: SetStateAction<FilterState>) => {
      if (!soegerIStatus) return setFilters(a);
      const naeste = typeof a === "function" ? a(visteFiltre) : a;
      if (naeste.customerTypes !== visteFiltre.customerTypes) setSoegeValg(naeste.customerTypes);
      setFilters((f) => ({ ...naeste, customerTypes: f.customerTypes }));
    },
    [soegerIStatus, visteFiltre],
  );

  const filtered = useMemo(() => statusCandidates.filter((r) => matcherKundestatus(r, aktivStatus)), [statusCandidates, aktivStatus]);
  const statusCounts = useMemo(() => statusAntal(statusCandidates), [statusCandidates]);

  const isActive = useMemo(() => computeIsFilterActive(filters), [filters]);

  return {
    rows,
    filtered,
    statusCounts,
    loading,
    q,
    setQ,
    /** Den søgetekst, resultatet er beregnet for (kan være et øjeblik bagud i forhold til q). */
    soegQ,
    /** Rang pr. matchende konto under søgning (1 = bedst). */
    rang,
    indeks,
    lokationerKlar,
    aktivStatus,
    setStatus,
    visteFiltre,
    setVisteFiltre,
    filters,
    setFilters,
    assignmentMap,
    locationMap,
    equipmentMap,
    sellers,
    municipalities,
    ringelisteMap,
    isFilterActive: isActive,
  };
}
