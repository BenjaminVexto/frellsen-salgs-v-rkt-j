import { toast } from "sonner";
import { udledRingelisteMaerke, type RingelisteInfo } from "@/lib/ringeliste-maerke";
import { useCallback, useDeferredValue, useEffect, useMemo, useState, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";
import { brugerMaskinfilter, type KontoRaekke, type Soegegrundlag } from "./soegegrundlag";
import { ringelisteQuery, saelgereQuery, soegegrundlagQuery, tildelingerQuery, udstyrQuery, type KundedataEjer } from "./soegegrundlag-query";
import { cvrGrupperQuery, cvrNorm } from "@/components/cvr-gruppe";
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

const TOM_RAEKKER: KontoRaekke[] = [];
const TOM_LOKATIONER = new Map<string, LocationLite[]>();
const TOM_UDSTYR = new Map<string, EquipmentSummary>();
const TOM_RINGELISTE = new Map<string, RingelisteInfo>();
const TOM_SAELGERE: Seller[] = [];
const TOM_TILDELINGER = new Map<string, string[]>();

/**
 * Søgeindekset gemmes sammen med de hentede data, så det ikke bygges forfra, hver gang listen åbnes
 * (fx når man går ind på en kunde og tilbage igen).
 */
const indeksLager = new WeakMap<Soegegrundlag, { grupper: unknown; indeks: Map<string, KontoIndeks> }>();
const TOMT_INDEKS = new Map<string, KontoIndeks>();
type CvrGrupper = ReadonlyMap<string, { cvr_navn?: string | null }> | undefined;

/** Normaliserer felterne én gang pr. hentet søgegrundlag (aldrig pr. tastetryk). */
function bygIndeks(grundlag: Soegegrundlag, grupper: CvrGrupper): Map<string, KontoIndeks> {
  const gemt = indeksLager.get(grundlag);
  if (gemt && gemt.grupper === grupper) return gemt.indeks;
  const lav = (r: KontoRaekke) => indekserKonto(r, grundlag.locationMap.get(r.id) ?? [], grupper?.get(cvrNorm(r.cvr) ?? "")?.cvr_navn);
  let m: Map<string, KontoIndeks>;
  if (gemt) {
    // CVR-navnene er kommet (eller opfrisket): kun konti i en CVR-gruppe skal indekseres igen.
    const foer = gemt.grupper as CvrGrupper;
    m = new Map(gemt.indeks);
    for (const r of grundlag.rows) {
      const n = cvrNorm(r.cvr) ?? "";
      if (n && (grupper?.has(n) || foer?.has(n))) m.set(r.id, lav(r));
    }
  } else {
    m = new Map();
    for (const r of grundlag.rows) m.set(r.id, lav(r));
  }
  indeksLager.set(grundlag, { grupper, indeks: m });
  return m;
}

export function useCompanyFilter({
  isAdmin,
  restrictToIds,
  initialFilters,
  userId,
  initialQ,
  soegAlleStatusser = false,
}: UseCompanyFilterOptions) {
  // Kosmetisk afdelingsfilter fra afdelingsvælgeren i topbaren.
  const { afdelingFilter, klar: afdelingKlar } = useAfdeling();
  const auth = useAuth();
  const viewAs = useViewAs();
  const qc = useQueryClient();
  const [q, setQ] = useState(initialQ ?? "");
  // Filtreringen følger en udskudt kopi af søgeteksten, så indtastningen forbliver flydende – også på mobil.
  const soegQ = useDeferredValue(q);
  const [soegeValg, setSoegeValg] = useState<string[] | null>(null);
  const [filters, setFilters] = useState<FilterState>(
    initialFilters ?? DEFAULT_FILTERS,
  );

  const ejer = useMemo<KundedataEjer>(() => ({ userId: auth.user?.id ?? null, seSom: viewAs.viewAsUserId }), [auth.user?.id, viewAs.viewAsUserId]);
  // Afdelingsvalget skal være læst først, ellers hentes hele basen og derefter den valgte afdeling.
  const klarTilAtHente = !auth.loading && !!auth.user && afdelingKlar;
  const ids = restrictToIds && restrictToIds.length ? restrictToIds : null;

  // Søgegrundlaget: virksomheder, afdelinger og koblede P-enheder i ét kald, holdt i hukommelsen mens CRM'et er åbent.
  const grundlagQ = useQuery({ ...soegegrundlagQuery(qc, ejer, ids ? null : afdelingFilter ?? null, ids), enabled: klarTilAtHente });
  useEffect(() => {
    if (grundlagQ.error) toast.error("Kunne ikke hente virksomhederne. Prøv igen om lidt.");
  }, [grundlagQ.error]);
  const grundlag = grundlagQ.data;
  const rows = grundlag?.rows ?? TOM_RAEKKER;
  const locationMap = grundlag?.locationMap ?? TOM_LOKATIONER;
  const hentet = !!grundlag;

  // Alt andet hentes først et øjeblik efter, at søgegrundlaget er på plads og listen er vist, så det aldrig
  // forsinker søgningen. Er det hentet før (fx når man kommer tilbage fra en kunde), bruges det med det samme.
  const [bagefter, setBagefter] = useState(false);
  useEffect(() => {
    if (!hentet) return;
    const t = setTimeout(() => setBagefter(true), 400);
    return () => clearTimeout(t);
  }, [hentet]);
  const tildelingerQ = useQuery({ ...tildelingerQuery(ejer), enabled: klarTilAtHente && bagefter && isAdmin });
  const assignmentMap = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!isAdmin) return m;
    for (const r of rows) {
      if (r.assigned_to) m.set(r.id, [r.assigned_to]);
    }
    for (const a of tildelingerQ.data ?? []) {
      const arr = m.get(a.company_id) ?? [];
      if (a.assigned_to && !arr.includes(a.assigned_to)) arr.push(a.assigned_to);
      m.set(a.company_id, arr);
    }
    return m;
  }, [isAdmin, rows, tildelingerQ.data]);

  const ringelisteQ = useQuery({ ...ringelisteQuery(ejer), enabled: klarTilAtHente && bagefter });
  const ringelisteMap = ringelisteQ.data ?? TOM_RINGELISTE;

  // Maskinoversigten bruges kun af maskinfiltrene og hentes først, når et af dem er i brug.
  const maskinfilter = brugerMaskinfilter(filters);
  const udstyrQ = useQuery({ ...udstyrQuery(ejer), enabled: klarTilAtHente && maskinfilter });
  const equipmentMap = udstyrQ.data ?? TOM_UDSTYR;
  const udstyrMangler = maskinfilter && !udstyrQ.data && !udstyrQ.isError;

  const sellers = useQuery({ ...saelgereQuery, enabled: klarTilAtHente }).data ?? TOM_SAELGERE;

  const municipalities = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.municipality) set.add(r.municipality);
    return Array.from(set).sort();
  }, [rows]);

  const loading = !hentet || udstyrMangler;
  /** Afdelingerne kommer nu sammen med virksomhederne; feltet bevares for de sider, der bruger det. */
  const lokationerKlar = hentet;

  // CVR-navne (juridisk navn) for grupper, så fritekst også rammer fx "Region Hovedstaden".
  const cvrGrupperQ = useQuery(cvrGrupperQuery);
  // Søgeindeks: felterne normaliseres én gang, når data er hentet – ikke ved hvert tastetryk.
  // Indekset bruges kun under søgning. Det bygges i en ledig stund, lige efter at listen er vist første gang,
  // så listen ikke venter på det – og straks, hvis der allerede står noget i søgefeltet.
  const [indeksTrin, setIndeksTrin] = useState(0);
  const soeger = soegQ.trim().length > 0;
  useEffect(() => {
    if (!grundlag || indeksLager.get(grundlag)?.grupper === cvrGrupperQ.data) return;
    const t = setTimeout(() => {
      bygIndeks(grundlag, cvrGrupperQ.data);
      setIndeksTrin((n) => n + 1);
    }, 50);
    return () => clearTimeout(t);
  }, [grundlag, cvrGrupperQ.data]);
  const indeks = useMemo(() => {
    if (!grundlag) return TOMT_INDEKS;
    const gemt = indeksLager.get(grundlag);
    if (gemt && gemt.grupper === cvrGrupperQ.data) return gemt.indeks;
    return soeger ? bygIndeks(grundlag, cvrGrupperQ.data) : gemt?.indeks ?? TOMT_INDEKS;
    // indeksTrin: beregn igen, når baggrundsopbygningen er færdig.
  }, [grundlag, cvrGrupperQ.data, soeger, indeksTrin]);

  // Filtreringen afhænger kun af de data, de valgte filtre bruger – så listen ikke regnes om, hver gang
  // tildelinger, ringelister eller maskiner er hentet i baggrunden uden at være i brug.
  const tildelingBruges = filters.assignment !== "all" || filters.saelger !== "alle";
  const filterTildelinger = tildelingBruges ? assignmentMap : TOM_TILDELINGER;
  const filterRingeliste = filters.paaRingeliste ? ringelisteMap : TOM_RINGELISTE;
  const filterUdstyr = maskinfilter ? equipmentMap : TOM_UDSTYR;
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
        const assigns = filterTildelinger.get(r.id) ?? [];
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
        const assigns = new Set<string>(filterTildelinger.get(r.id) ?? []);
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
      const eq = filterUdstyr.get(r.id);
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
        const m = udledRingelisteMaerke(filterRingeliste.get(r.id) ?? { status: "", dato: null, listeNavn: null, ringere: [] });
        if (!m?.aktiv) return false;
      }
      return true;
    });
    return { statusCandidates, rang };
  }, [rows, soegQ, filters, filterTildelinger, locationMap, filterUdstyr, userId, indeks, filterRingeliste]);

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
    /** True et øjeblik efter, at listen er vist: nu må omsætning, KAM og andet, der ikke bruges til søgning, hentes. */
    bagefter,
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
