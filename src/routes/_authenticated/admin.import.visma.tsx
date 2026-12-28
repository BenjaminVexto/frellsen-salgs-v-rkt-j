import { logImport } from "@/lib/import-log";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { tilfoejTilListe } from "@/lib/liste-konflikter";
import { meldKonflikter } from "@/components/kontaktliste/konflikt-toast";
import { useServerFn } from "@tanstack/react-start";
import {
  createImportBatch,
  importUpsertCompaniesByCvr,
  importInsertCompaniesNoCvr,
  importUpsertCompaniesByVismaId,
  importUpdateCompaniesById,
  importInsertLocations,
  aktoerAnvendSaelgereFn,
  importUpsertContacts,
  enqueueCvrEnrichment,
  getCvrEnrichmentQueueStatus,
} from "@/lib/admin-companies.functions";
import { recomputeAllCompanyStatuses, relinkSalesLocations } from "@/lib/recompute.functions";

import { CvrEnrichmentQueueBadge } from "@/components/cvr-enrichment-queue-badge";
import { Card } from "@/components/ui/card";
import { ImportKolonneTjekliste } from "@/components/import-kolonne-tjekliste";
import { IMPORT_KONTRAKTER } from "@/lib/import-kontrakter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileUp,
  Loader2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { importRunner, useImportRunner } from "@/lib/import-runner";
import {
  parseDanishDateIso as parseDanishDate,
  detectDateFormat,
  parseDateWithFormat,
  type DateFormatDetection,
  buildAfdelingAliasMap,
  mapAfdeling,
  type AfdelingAliasRef,
} from "@/lib/invoice-parse";
import { getSalespersonMap } from "@/lib/admin-users.functions";
import {
  deriveBindingStatus,
  deriveCustomerCategory,
} from "@/lib/customer-segment-mapping";

export const Route = createFileRoute("/_authenticated/admin/import/visma")({
  head: () => ({ meta: [
    { title: "Aktør-import | Frellsen CRM" },
    { name: "description", content: "Importér Visma-kunder og afdelinger i Frellsen CRM." },
    { property: "og:title", content: "Aktør-import | Frellsen CRM" },
    { property: "og:description", content: "Importér Visma-kunder og afdelinger i Frellsen CRM." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: ImportSide,
});

type SystemField =
  | "cvr"
  | "name"
  | "address"
  | "zip"
  | "city"
  | "municipality"
  | "industry"
  | "employees"
  | "phone"
  | "email"
  | "website"
  | "created_in_visma"
  | "last_purchase_date"
  | "customer_segment_1"
  | "customer_segment_2"
  | "customer_segment_3"
  | "visma_id"
  | "visma_delivery_id"
  | "contact_person"
  | "salesperson_no"
  | "ean_number"
  | "parent_cvr"
  | "is_public"
  // Lokations-felter (kan også mappes; en række pr. unik visma_delivery_id bliver til én lokation)
  | "location_address"
  | "location_zip"
  | "location_city"
  | "location_phone"
  | "location_email"
  | "location_contact_person";

// Felter der gemmes direkte på companies-tabellen
const COMPANY_DB_FIELDS = new Set<SystemField>([
  "cvr", "name", "address", "zip", "city", "municipality", "industry",
  "employees", "phone", "email", "website",
  "created_in_visma", "last_purchase_date",
  "customer_segment_1", "customer_segment_2", "customer_segment_3",
  "visma_id", "visma_delivery_id", "contact_person",
  "ean_number", "parent_cvr", "is_public",
]);

const LOCATION_FIELDS = new Set<SystemField>([
  "location_address", "location_zip", "location_city",
  "location_phone", "location_email", "location_contact_person",
]);

const DATE_FIELDS = new Set<SystemField>(["created_in_visma", "last_purchase_date"]);
const BOOLEAN_FIELDS = new Set<SystemField>(["is_public"]);

const SYSTEM_FIELDS: { key: SystemField; label: string }[] = [
  { key: "cvr", label: "CVR" },
  { key: "name", label: "Navn" },
  { key: "address", label: "Adresse (fakturering)" },
  { key: "zip", label: "Postnummer (fakturering)" },
  { key: "city", label: "By (fakturering)" },
  { key: "municipality", label: "Kommune" },
  { key: "industry", label: "Branche" },
  { key: "employees", label: "Antal ansatte" },
  { key: "phone", label: "Telefon" },
  { key: "email", label: "Email" },
  { key: "website", label: "Hjemmeside" },
  { key: "created_in_visma", label: "Oprettet dato" },
  { key: "last_purchase_date", label: "Sidste varekøb" },
  { key: "customer_segment_1", label: "Kundesegmentering 1" },
  { key: "customer_segment_2", label: "Kundesegmentering 2" },
  { key: "customer_segment_3", label: "Kundesegmentering 3" },
  { key: "visma_id", label: "Visma kundenummer (Fakt. kunde)" },
  { key: "visma_delivery_id", label: "Visma leveringsnummer (Lev. kund)" },
  { key: "contact_person", label: "Kontaktperson" },
  { key: "salesperson_no", label: "Sælgernummer" },
  { key: "ean_number", label: "EAN-nummer" },
  { key: "parent_cvr", label: "Overordnet CVR (kommunens)" },
  { key: "is_public", label: "Er offentlig institution (ja/nej)" },
  // Lokationer
  { key: "location_address", label: "Afdeling: Adresselinje 1" },
  { key: "location_zip", label: "Afdeling: Postnr." },
  { key: "location_city", label: "Afdeling: By" },
  { key: "location_contact_person", label: "Afdeling: Ref person" },
  { key: "location_phone", label: "Afdeling: Telefonnr.1" },
  { key: "location_email", label: "Afdeling: E-mailadresse" },
];

const AUTO_MATCH: Record<SystemField, string[]> = {
  cvr: ["cvr", "cvrnr", "cvr_nr", "cvr_nummer"],
  name: ["navn", "name", "virksomhed", "firmanavn", "selskab"],
  address: ["adresselinje_2", "adresse", "address", "vejnavn", "gade"],
  zip: ["postnummer", "postnr", "zip", "postcode"],
  city: ["by", "city", "bynavn"],
  municipality: ["kommune", "municipality"],
  industry: ["branche", "industri", "industry"],
  employees: ["ansatte", "medarbejdere", "employees", "antal_ansatte"],
  phone: ["telefon", "tlf", "phone", "mobil"],
  email: ["email", "mail", "e_mail"],
  website: ["hjemmeside", "website", "web", "url"],
  created_in_visma: ["oprettet", "oprettet_dato", "created", "created_in_visma"],
  last_purchase_date: ["sidste_varekøb", "sidste_varekoeb", "sidste_køb", "last_purchase", "last_purchase_date"],
  customer_segment_1: ["kundesegment_1", "kundesegmentering_1", "segment_1", "prisgruppe"],
  customer_segment_2: ["kundesegment_2", "kundesegmentering_2", "segment_2", "maskinstatus"],
  customer_segment_3: ["kundesegment_3", "kundesegmentering_3", "segment_3", "kundetype"],
  visma_id: ["visma_id", "visma_kundenummer", "fakt_kunde", "fakturakunde", "kundenummer"],
  visma_delivery_id: ["visma_leveringsnummer", "lev_kund", "lev_kunde", "leveringsnummer"],
  contact_person: ["kontaktperson", "kontakt", "contact_person"],
  salesperson_no: ["sælger", "saelger", "sælgernummer", "saelgernummer", "salesperson", "sælgernr", "saelgernr"],
  ean_number: ["ean", "ean_nr", "ean_nummer", "ean_lokationsnummer", "ean_lokation"],
  parent_cvr: ["overordnet_cvr", "kommune_cvr", "parent_cvr", "moder_cvr"],
  is_public: ["offentlig", "er_offentlig", "is_public", "offentlig_institution"],
  location_address: ["adresselinje_2", "lev_adresse", "leveringsadresse"],
  location_zip: ["lev_postnr", "leveringspostnr"],
  location_city: ["lev_by", "leveringsby"],
  location_phone: ["telefonnr_1", "telefonnr1", "lev_telefon"],
  location_email: ["e_mailadresse", "lev_email"],
  location_contact_person: ["ref_person", "kontaktperson_lev"],
};

// Visma debitorliste → systemfelter. EKSAKTE headers fra Visma-eksporten
// (CSV og xlsx). Kun navnematch, ingen positions-antagelser. Dette er den
// mapping der virkede før dagens xlsx-tilføjelse — bevar uændret.
const VISMA_MAPPING: Partial<Record<SystemField, string[]>> = {
  cvr: ["CVR nr.", "CVR nr"],
  name: ["Navn"],
  address: ["Adresselinje 2"],
  zip: ["Postnr."],
  city: ["By"],
  phone: ["Telefonnr.1"],
  email: ["E-mailadresse"],
  created_in_visma: ["Oprettet dato"],
  last_purchase_date: ["Sidste Varekøb"],
  customer_segment_1: ["Kundeprisgruppe 1"],
  customer_segment_2: ["Kundeprisgruppe 2"],
  customer_segment_3: ["Kundeprisgruppe 3"],
  visma_id: ["Fakt. kunde"],
  visma_delivery_id: ["Lev. kund"],
  contact_person: ["Ref person"],
  salesperson_no: ["Sælger"],
  ean_number: ["EAN nr."],
  location_address: ["Adresselinje 2"],
  location_zip: ["Postnr."],
  location_city: ["By"],
  location_contact_person: ["Ref person"],
  location_phone: ["Telefonnr.1"],
  location_email: ["E-mailadresse"],
};

// Rå kolonner som læses direkte fra p.raw[...] (ikke mappet til DB-felt,
// men brugt til filtrering og noter).
const VISMA_RAW_COLUMNS = [
  "Selskab",
  "Firma",
  "Afd",
  "Landnr.",
  "Kreditspærre",
  "Rute",
  "Bem. Intern",
  "Adresselinje 1",
  "Adresselinje 2",
] as const;


// Felter hvor ledende nuller SKAL bevares — disse coerces eksplicit til
// strenge på den rå celle og må aldrig konverteres via Number().
const TEXT_PRESERVING_HEADERS = new Set<string>([
  "CVR nr.",
  "Fakt. kunde",
  "Lev. kund",
  "EAN nr.",
]);

type VismaFilters = {
  excludeInternal: boolean;
  excludeForeign: boolean;
  fuldtUdtraek: boolean;
};


function parseBool(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if (["true", "1", "ja", "yes", "y", "j", "x", "sand"].includes(s)) return true;
  if (["false", "0", "nej", "no", "n", "falsk"].includes(s)) return false;
  return null;
}
function normEan(v: string | undefined | null): string | null {
  if (!v) return null;
  const digits = String(v).replace(/\D/g, "");
  return digits.length >= 8 ? digits : null;
}

// Virksomheds-nøgle = visma_id (Fakt. kunde). Eneste grupperings-nøgle.
// CVR er berigelse, ikke nøgle. Navn er beskrivelse, ikke nøgle.
// Returnerer null hvis visma_id mangler — så falder vi tilbage til name-match
// eller insert-uden-nøgle.
// Nøglen indeholder afdeling, så samme kundenummer i to selskaber (Frellsen 11
// vs. Høyberg 21) aldrig flettes til én virksomhed.
function companyKey(
  _name: string | null | undefined,
  vismaId: string | null | undefined,
  afdelingNr: number | null | undefined,
): string | null {
  const v = (vismaId ?? "").trim();
  if (!v) return null;
  const a = afdelingNr == null ? "" : String(afdelingNr);
  return `${a}|${v}`;
}

/** Læs afdelingsnummeret fra Visma-rækkens "Afd"-kolonne (header-navn, ikke indeks). */
function rowAfdelingRaw(r: Record<string, string>): string {
  return String(r["Afd"] ?? r["Afdeling"] ?? "").trim();
}
/** "Firma"-kolonnen (header-navn). */
function rowFirmaRaw(r: Record<string, string>): string {
  return String(r["Firma"] ?? "").trim();
}
/** "Selskab"-kolonnen (header-navn). */
function rowSelskabRaw(r: Record<string, string>): string {
  return String(r["Selskab"] ?? "").trim();
}
/** Tom eller nul ("", "0", "00") — frasorteres, afviser IKKE filen. */
function isEmptyOrZero(v: string): boolean {
  return v === "" || /^0+$/.test(v);
}

/**
 * Frasorteringsårsager (rækken importeres ikke, men afviser ikke filen):
 *  - "no_firma_link": Firma=0 og Afd=0 → kunde uden firmatilknytning.
 *  - "broken_row": Selskab, Firma OG Afd alle tomme → ødelagt
 *    fortsættelsesrække fra Visma-eksporten (semikolon/linjeskift i e-mailfelt).
 *    Både fortsættelsesrækken og dens moderrække frasorteres.
 */
type SkipReason = "no_firma_link" | "broken_row" | null;

type ParsedRow = Record<string, string>;

/** Ødelagt kilderække, rapporteret med moderrækkens Lev. kund + Navn. */
type BrokenRowRef = { levKund: string; navn: string };

type VismaStats = {
  newCount: number;
  dupCount: number;
  missingCount: number;
  errorCount: number;
  uniqNewCount: number;
  uniqDupCount: number;
  uniqMissingCount: number;
  filteredCount: number;
  wrongFirmaCount: number;
  noFirmaLinkCount: number;
  brokenRowCount: number;
  totalRows: number;
  unmatchedSalespersonNos: string[];
};


interface PreparedRow {
  raw: ParsedRow;
  cvr: string | null;
  ean: string | null;
  data: Partial<Record<SystemField, string | number | boolean | null>>;
  salespersonNo: string | null;
  matchedSellerId: string | null;
  isDuplicate: boolean;
  missingCvr: boolean;
  isPublic: boolean;
  afdelingNr: number | null;
  afdelingRaw: string;
  nameMatchId: string | null;
  eanMatchId: string | null;
  hasError: boolean;
  errorMessage?: string;
  skipReason: SkipReason;
  /** Sand hvis rækken selv er den feltforskudte fortsættelsesrække. */
  brokenContinuation: boolean;
}


// parseDanishDate er den delte parseDanishDateIso fra @/lib/invoice-parse

function ImportSide() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [mapping, setMapping] = useState<Partial<Record<SystemField, string>>>({});
  const [afdelinger, setAfdelinger] = useState<Array<{ afdeling_nr: number; firma_nr: number | null }>>([]);
  const [afdelingAliases, setAfdelingAliases] = useState<AfdelingAliasRef[]>([]);
  const aliasMap = useMemo(() => buildAfdelingAliasMap(afdelingAliases), [afdelingAliases]);
  /** Kanonisk afdeling for en rå Visma-række (kildeværdi 13→11, 23→21). */
  const canonAfdeling = useCallback(
    (r: Record<string, string>) => mapAfdeling(rowAfdelingRaw(r), aliasMap),
    [aliasMap],
  );
  const [existingCvrs, setExistingCvrs] = useState<Set<string>>(new Set());
  const [existingCompanyKeys, setExistingCompanyKeys] = useState<Set<string>>(new Set());
  const [existingNameMap, setExistingNameMap] = useState<Map<string, string>>(new Map());
  const [existingEanMap, setExistingEanMap] = useState<Map<string, string>>(new Map());
  const [includeMissingCvr, setIncludeMissingCvr] = useState(false);
  const [contactLists, setContactLists] = useState<{ id: string; name: string }[]>([]);
  const [sellers, setSellers] = useState<{ id: string; full_name: string }[]>([]);
  const [chosenList, setChosenList] = useState<string>("");
  const [chosenSeller, setChosenSeller] = useState<string>("");
  const runnerState = useImportRunner();
  const importing = runnerState.running && runnerState.kind === "visma";
  const progress = runnerState.kind === "visma" ? runnerState.progress : 0;
  const progressLabel = runnerState.kind === "visma" ? runnerState.label : "";
  const [result, setResult] = useState<{
    created: number; updated: number; skipped: number; failed: number; enriched: number;
    noCvrCount: number;
    importSource: "visma" | "cvr";
    unmatchedSalespersonNos: string[];
    movementLogs?: string[];
  } | null>(null);
  const [importedIds, setImportedIds] = useState<string[]>([]);
  const [importedSellerByCompany, setImportedSellerByCompany] = useState<Record<string, string>>({});
  const [importedRowAssignments, setImportedRowAssignments] = useState<
    { company_id: string; location_id: string | null; seller_id: string | null }[]
  >([]);
  const [salespersonMap, setSalespersonMap] = useState<Map<string, string>>(new Map());
  const [assigning, setAssigning] = useState(false);
  const [vismaFilters, setVismaFilters] = useState<VismaFilters>({
    excludeInternal: true,
    excludeForeign: true,
    fuldtUdtraek: true,
  });
  const [autoMatchReport, setAutoMatchReport] = useState<{ matched: string[]; missing: string[] }>({
    matched: [],
    missing: [],
  });
  const createBatch = useServerFn(createImportBatch);
  const upsertByCvr = useServerFn(importUpsertCompaniesByCvr);
  const insertNoCvr = useServerFn(importInsertCompaniesNoCvr);
  const upsertByVismaId = useServerFn(importUpsertCompaniesByVismaId);
  const updateById = useServerFn(importUpdateCompaniesById);
  const upsertLocations = useServerFn(importInsertLocations);
  const anvendSaelgere = useServerFn(aktoerAnvendSaelgereFn);
  const upsertContacts = useServerFn(importUpsertContacts);
  const enqueueEnrich = useServerFn(enqueueCvrEnrichment);
  const fetchQueueStatus = useServerFn(getCvrEnrichmentQueueStatus);
  const recomputeStatuses = useServerFn(recomputeAllCompanyStatuses);
  const relinkSales = useServerFn(relinkSalesLocations);


  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [{ data }, { data: aliasData }] = await Promise.all([
        supabase.from("afdeling").select("afdeling_nr, firma_nr").eq("aktiv", true),
        supabase.from("afdeling_alias").select("kilde_afdeling_nr, afdeling_nr"),
      ]);
      if (!cancelled) {
        setAfdelinger((data ?? []) as any);
        setAfdelingAliases((aliasData ?? []) as any);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);


  useEffect(() => {
    if (!auth.loading && auth.role !== "admin") {
      toast.error("Kun administratorer har adgang til import");
      navigate({ to: "/dashboard" });
    }
  }, [auth.loading, auth.role, navigate]);

  // Hydrate post-import state if user navigates back to the page after import finished.
  useEffect(() => {
    const r = importRunner.get();
    if (r.kind === "visma" && r.postState && !result) {
      const p = r.postState as any;
      if (p.companyIds) setImportedIds(p.companyIds);
      if (p.sellerByCompany) setImportedSellerByCompany(p.sellerByCompany);
      if (p.rowAssignments) setImportedRowAssignments(p.rowAssignments);
      if (p.result) setResult(p.result);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Trin 1: Parse Visma-fil. Understøtter både CSV (semikolon, UTF-8 m. BOM)
  // og Excel (xlsx/xls). Excel parses via XLSX og konverteres til samme
  // header/row-form som CSV-flowet, så auto-mapping virker uændret.
  function applyParsed(hdrs: string[], data: ParsedRow[]) {
    setHeaders(hdrs);
    setRows(data);
    const auto: Partial<Record<SystemField, string>> = {};
    const matchedHeaders: string[] = [];
    const missingFields: string[] = [];
    for (const [field, aliases] of Object.entries(VISMA_MAPPING) as [
      SystemField,
      string[],
    ][]) {
      const found = hdrs.find((h) =>
        aliases.some((a) => h.toLowerCase() === a.toLowerCase()),
      );
      if (found) {
        auto[field] = found;
        matchedHeaders.push(found);
      } else {
        missingFields.push(aliases[0]);
      }
    }
    setMapping(auto);
    setAutoMatchReport({ matched: matchedHeaders, missing: missingFields });
    toast.success(`${data.length} rækker indlæst`);
    setStep(2);
  }

  function cellToString(v: unknown): string {
    if (v == null) return "";
    if (v instanceof Date) {
      // Dansk dato-format DD-MM-YYYY, matches parseDanishDate
      const d = v;
      const dd = String(d.getDate()).padStart(2, "0");
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const yy = d.getFullYear();
      return `${dd}-${mm}-${yy}`;
    }
    return String(v).trim();
  }

  async function handleFile(f: File) {
    setFile(f);
    const name = f.name.toLowerCase();
    const isExcel = name.endsWith(".xlsx") || name.endsWith(".xls");

    if (isExcel) {
      try {
        const buf = await f.arrayBuffer();
        // raw:false → tal/identifikatorer kommer som formaterede tekst-strenge,
        // så CVR/Fakt.kunde/Lev.kund/EAN bevarer ledende nuller (når kolonnen
        // er formateret som tekst i Excel). cellDates:true giver stadig Date-
        // objekter for dato-celler, som cellToString konverterer til DD-MM-YYYY.
        const wb = XLSX.read(buf, { type: "array", cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
          header: 1,
          defval: "",
          blankrows: false,
          raw: false,
        });
        if (!grid.length) {
          toast.error("Excel-arket er tomt");
          return;
        }

        // Find header-rækken dynamisk: nogle Visma-eksporter har en titel-række
        // ("Aktør") i række 1 og de rigtige overskrifter i række 2+. Scan de
        // første rækker og vælg den med flest matches mod kendte Visma-headers.
        const anchorSet = new Set<string>();
        for (const aliases of Object.values(VISMA_MAPPING)) {
          for (const a of aliases ?? []) anchorSet.add(a.toLowerCase());
        }
        for (const a of VISMA_RAW_COLUMNS) anchorSet.add(a.toLowerCase());
        const SCAN = Math.min(grid.length, 25);
        let bestRow = 0;
        let bestScore = 0;
        for (let i = 0; i < SCAN; i++) {
          const cells = (grid[i] ?? []).map((c) =>
            cellToString(c).replace(/^\uFEFF/, "").toLowerCase(),
          );
          const score = cells.filter((c) => c && anchorSet.has(c)).length;
          if (score > bestScore) {
            bestScore = score;
            bestRow = i;
          }
        }
        if (bestScore < 2) {
          toast.error(
            "Kunne ikke finde header-rækken i Excel-filen (ingen kendte Visma-kolonner fundet i de første 25 rækker)",
          );
          return;
        }

        const hdrs = (grid[bestRow] ?? []).map((h) =>
          cellToString(h).replace(/^\uFEFF/, ""),
        );
        const data: ParsedRow[] = [];
        for (let i = bestRow + 1; i < grid.length; i++) {
          const row = grid[i] ?? [];
          const obj: ParsedRow = {};
          let hasAny = false;
          for (let c = 0; c < hdrs.length; c++) {
            const key = hdrs[c];
            if (!key) continue;
            const val = cellToString(row[c]);
            obj[key] = val;
            if (val) hasAny = true;
          }
          if (hasAny) data.push(obj);
        }
        // DIAGNOSTIK — log præcis hvad xlsx-parseren producerede
        // (header-rækken og 2 sample-rækker MED nøglefelterne) så vi kan
        // verificere om problemet er header-mismatch eller værdi-tab.
        // eslint-disable-next-line no-console
        console.log("[VISMA-IMPORT] header-række index:", bestRow, "score:", bestScore);
        // eslint-disable-next-line no-console
        console.log("[VISMA-IMPORT] headers (raw fra xlsx):", hdrs);
        // eslint-disable-next-line no-console
        console.log("[VISMA-IMPORT] headers JSON:", JSON.stringify(hdrs));
        const keyCols = ["Fakt. kunde", "Lev. kund", "CVR nr.", "Navn", "Firma"];
        for (let s = 0; s < Math.min(2, data.length); s++) {
          const r = data[s];
          const picked: Record<string, string> = {};
          for (const k of keyCols) picked[k] = r[k] ?? "<missing>";
          // eslint-disable-next-line no-console
          console.log(`[VISMA-IMPORT] sample-række ${s + 1} nøglefelter:`, picked);
          // eslint-disable-next-line no-console
          console.log(`[VISMA-IMPORT] sample-række ${s + 1} alle kolonner:`, r);
        }
        applyParsed(hdrs, data);

      } catch (err: any) {
        toast.error("Kunne ikke læse Excel-fil: " + (err?.message ?? String(err)));
      }
      return;
    }

    Papa.parse<ParsedRow>(f, {
      delimiter: ";",
      header: true,
      skipEmptyLines: true,
      encoding: "UTF-8",
      transformHeader: (h) => h.replace(/^\uFEFF/, "").trim(),
      complete: (res) => {
        const hdrs = res.meta.fields ?? [];
        applyParsed(hdrs, res.data);
      },
      error: (err: { message: string }) => toast.error("Kunne ikke læse CSV: " + err.message),
    });
  }


  // Trin 3: Forbered rækker + slå dubletter og sælgernumre op
  async function gotoPreview() {
    // Hent eksisterende CVR'er (kun for preview-info — CVR er ikke længere dedup-nøgle)
    const cvrs = mapping.cvr
      ? rows.map((r) => normCvr(r[mapping.cvr!])).filter((v): v is string => !!v)
      : [];
    const uniqueCvrs = Array.from(new Set(cvrs));
    const dupSet = new Set<string>();
    for (let i = 0; i < uniqueCvrs.length; i += 500) {
      const slice = uniqueCvrs.slice(i, i + 500);
      const { data } = await supabase.from("companies").select("cvr").in("cvr", slice);
      (data ?? []).forEach((d) => { if (d.cvr) dupSet.add(d.cvr); });
    }
    setExistingCvrs(dupSet);

    // Hent eksisterende (navn, visma_id)-par for dedup-tjek.
    // En "dublet" = eksisterende virksomhed med samme navn og samme Fakt. kunde.
    // Vi henter pr. visma_id (mindre univers) og bygger nøgler client-side.
    const keySet = new Set<string>();
    if (mapping.visma_id && mapping.name) {
      const vismaIds = Array.from(
        new Set(
          rows
            .map((r) => (r[mapping.visma_id!] ?? "").trim())
            .filter((v) => !!v),
        ),
      );
      const afdelingerInFile = Array.from(
        new Set(
          rows
            .map((r) => canonAfdeling(r))
            .filter((n): n is number => n != null),
        ),
      );
      for (let i = 0; i < vismaIds.length; i += 500) {
        const slice = vismaIds.slice(i, i + 500);
        let q = supabase.from("companies").select("name, visma_id, afdeling_nr").in("visma_id", slice);
        if (afdelingerInFile.length) q = q.in("afdeling_nr", afdelingerInFile);
        const { data } = await q;
        (data ?? []).forEach((d: any) => {
          const k = companyKey(d.name, d.visma_id, d.afdeling_nr);
          if (k) keySet.add(k);
        });
      }
    }
    setExistingCompanyKeys(keySet);

    // Slå navne+postnr op for rækker uden CVR/EAN (soft-match)
    const nameMap = new Map<string, string>();
    const nameZipRows = rows.filter(
      (r) =>
        !(mapping.cvr ? normCvr(r[mapping.cvr!]) : null) &&
        !(mapping.ean_number ? normEan(r[mapping.ean_number!]) : null),
    );
    const uniqueNames = Array.from(
      new Set(
        nameZipRows
          .map((r) => (mapping.name ? (r[mapping.name] ?? "").trim() : ""))
          .filter((n) => !!n),
      ),
    );
    const afdelingerForNames = Array.from(
      new Set(rows.map((r) => canonAfdeling(r)).filter((n): n is number => n != null)),
    );
    for (let i = 0; i < uniqueNames.length; i += 200) {
      const slice = uniqueNames.slice(i, i + 200);
      let nq = supabase.from("companies").select("id, name, zip, afdeling_nr").in("name", slice);
      if (afdelingerForNames.length) nq = nq.in("afdeling_nr", afdelingerForNames);
      const { data: ndata } = await nq;
      (ndata ?? []).forEach((d: any) => {
        const key = `${(d.name ?? "").toLowerCase()}|${d.zip ?? ""}`;
        if (!nameMap.has(key)) nameMap.set(key, d.id);
      });
    }
    setExistingNameMap(nameMap);

    // EAN bruges ikke til deduplicering
    setExistingEanMap(new Map());

    // Hent sælgernumre → user_id-mapping
    const salespersonPairs = await getSalespersonMap();
    setSalespersonMap(new Map(salespersonPairs));

    setStep(3);
  }

  // Trin 4 → 5: hent lister og sælgere
  async function gotoAssignment() {
    const [{ data: lists }, { data: roles }] = await Promise.all([
      supabase.from("contact_lists").select("id,name").eq("is_active", true).order("name"),
      supabase.from("user_roles").select("user_id").eq("role", "saelger"),
    ]);
    setContactLists(lists ?? []);
    const ids = (roles ?? []).map((r: any) => r.user_id);
    let sellersFlat: { id: string; full_name: string }[] = [];
    if (ids.length) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, full_name, is_active")
        .in("id", ids);
      sellersFlat = (profs ?? [])
        .filter((p: any) => p.is_active !== false)
        .map((p: any) => ({ id: p.id, full_name: p.full_name || "(uden navn)" }));
    }
    setSellers(sellersFlat);
    setStep(5);
  }

  const dateFormatInfo = useMemo<DateFormatDetection | null>(() => {
    if (!mapping.last_purchase_date && !mapping.created_in_visma) return null;
    const rawValues: string[] = [];
    for (const r of rows) {
      if (mapping.last_purchase_date) rawValues.push(String(r[mapping.last_purchase_date] ?? ""));
      if (mapping.created_in_visma) rawValues.push(String(r[mapping.created_in_visma] ?? ""));
    }
    return detectDateFormat(rawValues);
  }, [rows, mapping.last_purchase_date, mapping.created_in_visma]);

  const validAfdelingSet = useMemo(
    () => new Set(afdelinger.map((a) => a.afdeling_nr)),
    [afdelinger],
  );
  // Tillad kun de firmaer der faktisk hører til en kendt afdeling (Frellsen 10,
  // Høyberg 20 …). Falder tilbage til 10 indtil afdelingslisten er hentet.
  const allowedFirmaSet = useMemo(() => {
    const set = new Set(
      afdelinger.map((a) => (a.firma_nr == null ? "" : String(a.firma_nr))).filter(Boolean),
    );
    return set.size ? set : new Set(["10"]);
  }, [afdelinger]);

  const prepared = useMemo<PreparedRow[]>(() => {
    const base = rows.map((r) => {

      const afdelingRaw = rowAfdelingRaw(r);
      // Kildeafdeling → kanonisk afdeling via afdeling_alias, FØR nøgler bygges
      const afdelingNr = canonAfdeling(r);
      const cvr = mapping.cvr ? normCvr(r[mapping.cvr]) : null;
      const ean = mapping.ean_number ? normEan(r[mapping.ean_number]) : null;
      const data: PreparedRow["data"] = {};
      for (const f of SYSTEM_FIELDS) {
        if (!COMPANY_DB_FIELDS.has(f.key)) continue;
        const src = mapping[f.key];
        if (!src) continue;
        const v = (r[src] ?? "").trim();
        if (!v) continue;
        if (f.key === "employees") {
          const n = parseInt(v.replace(/\D/g, ""), 10);
          data.employees = isNaN(n) ? null : n;
        } else if (DATE_FIELDS.has(f.key)) {
          const iso = dateFormatInfo
            ? parseDateWithFormat(v, dateFormatInfo.format)
            : parseDanishDate(v);
          if (iso) (data as any)[f.key] = new Date(iso);
        } else if (BOOLEAN_FIELDS.has(f.key)) {
          const b = parseBool(v);
          if (b !== null) (data as any)[f.key] = b;
        } else if (f.key === "ean_number") {
          if (ean) (data as any).ean_number = ean;
        } else {
          (data as any)[f.key] = v;
        }
      }
      // Sælgernummer-lookup
      let salespersonNo: string | null = null;
      let matchedSellerId: string | null = null;
      if (mapping.salesperson_no) {
        const raw = (r[mapping.salesperson_no] ?? "").trim();
        if (raw) {
          salespersonNo = raw;
          matchedSellerId = salespersonMap.get(raw) ?? null;
        }
      }
      const missingCvr = !cvr;
      // Udled binding_status + customer_category fra Kundeprisgruppe 3
      const seg3 = data.customer_segment_3 as string | null | undefined;
      (data as any).binding_status = deriveBindingStatus(seg3);
      (data as any).customer_category = deriveCustomerCategory(seg3);
      // Behold is_public for bagudkompatibilitet — sand når binding er offentlig aftale
      (data as any).is_public = (data as any).binding_status === "offentlig_aftale";
      if (afdelingNr != null) (data as any).afdeling_nr = afdelingNr;
      const key = companyKey(data.name as string | null, data.visma_id as string | null, afdelingNr);
      const isDuplicate = !!key && existingCompanyKeys.has(key);
      const eanMatchId = null;
      const nameMatchId =
        !cvr && !ean && data.name
          ? existingNameMap.get(`${String(data.name).toLowerCase()}|${(data.zip as string) ?? ""}`) ?? null
          : null;
      const hasError = !data.name;
      // Visma-noter: saml "Adresselinje 1" og "Bem. Intern" i ét felt
      const adrLinje1 = (r["Adresselinje 1"] ?? "").trim();
      const bemIntern = (r["Bem. Intern"] ?? r["Bem Intern"] ?? r["Bemærkning intern"] ?? "").trim();
      const notesParts: string[] = [];
      if (adrLinje1) notesParts.push(`Adresselinje 1: ${adrLinje1}`);
      if (bemIntern) notesParts.push(`Bem. intern: ${bemIntern}`);
      if (notesParts.length) (data as any).visma_notes = notesParts.join("\n");
      // Enhedsmarkør: "Adresselinje 1" angiver hvilken enhed på adressen der
      // afregnes separat (Shop, Personale, Kantinen …).
      (data as any).visma_enhed = adrLinje1 || null;
      // Frasorteringsregler (frasortér — afvis ALDRIG filen)
      const selskabRaw = rowSelskabRaw(r);
      const firmaRaw = rowFirmaRaw(r);
      const brokenContinuation = !selskabRaw && !firmaRaw && !afdelingRaw;
      let skipReason: SkipReason = null;
      if (brokenContinuation) skipReason = "broken_row";
      else if (isEmptyOrZero(firmaRaw) && isEmptyOrZero(afdelingRaw)) skipReason = "no_firma_link";
      return {
        raw: r,
        cvr,
        ean,
        data,
        salespersonNo,
        matchedSellerId,
        isDuplicate,
        missingCvr,
        isPublic: (data as any).is_public === true,
        afdelingNr,
        afdelingRaw,
        nameMatchId,
        eanMatchId,
        hasError,
        errorMessage: !data.name ? "Mangler navn" : undefined,
        skipReason,
        brokenContinuation,
      } as PreparedRow;
    });
    // Moderrækken til en ødelagt fortsættelsesrække er selv upålidelig
    // (dens felter kan være afkortet) — frasortér BEGGE rækker i parret.
    for (let i = 1; i < base.length; i++) {
      if (base[i].brokenContinuation) base[i - 1].skipReason = "broken_row";
    }
    return base;
  }, [rows, mapping, existingCvrs, existingEanMap, existingNameMap, salespersonMap]);


  function isClosedName(name: unknown): boolean {
    if (!name) return false;
    // Matcher fx "LUKKET/ Firma", "LUKKET / Firma", "LUK/ Firma", "LUK / Firma"
    // (case-insensitive, ekstra whitespace tilladt foran og rundt om skråstreg)
    return /^\s*luk(?:ket)?\s*\/\s*/i.test(String(name));
  }

  function isWrongFirma(p: PreparedRow): boolean {
    // ALTID-filter: kun firmaer der hører til en kendt afdeling må importeres.
    // Tom firma = afvis (vi vil ikke importere ukendt firma-tilhørsforhold).
    const firma = (p.raw["Firma"] ?? "").trim();
    return !allowedFirmaSet.has(firma);
  }

  /**
   * Detaljerækker med en Afd-værdi der er UDFYLDT og ≠ 0, men ukendt i
   * afdeling_alias. Kun disse afviser filen. Tom/nul og frasorterede
   * rækker (uden firmatilknytning / ødelagte) tælles ikke med.
   */
  const unknownAfdelingValues = useMemo(() => {
    if (!validAfdelingSet.size) return [] as string[];
    const bad = new Set<string>();
    for (const p of prepared) {
      if (p.skipReason) continue; // frasorteret — afviser ikke filen
      if (isEmptyOrZero(p.afdelingRaw)) continue; // tom/nul → frasortér
      const firma = rowFirmaRaw(p.raw);
      if (!allowedFirmaSet.has(firma)) continue; // subtotal-/andet-selskab-rækker
      if (p.afdelingNr == null || !validAfdelingSet.has(p.afdelingNr)) {
        bad.add(p.afdelingRaw);
      }
    }
    return Array.from(bad).sort();
  }, [prepared, validAfdelingSet, allowedFirmaSet]);




  /** Regel B: ødelagte rækkepar — rapportér Lev. kund + Navn fra moderrækken. */
  const brokenRows = useMemo(() => {
    const out: { levKund: string; navn: string }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < prepared.length; i++) {
      if (!prepared[i].brokenContinuation) continue;
      const parent = prepared[i - 1];
      if (!parent) continue;
      const levHdr = mapping.visma_delivery_id ?? "Lev. kund";
      const nameHdr = mapping.name ?? "Navn";
      const levKund = (parent.raw[levHdr] ?? "").trim() || "(ukendt)";
      const navn = (parent.raw[nameHdr] ?? "").trim() || "(ukendt)";
      const k = `${levKund}|${navn}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ levKund, navn });
    }
    return out;
  }, [prepared, mapping.visma_delivery_id, mapping.name]);




  const rowsByAfdeling = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of prepared) {
      if (p.skipReason) continue;
      const firma = rowFirmaRaw(p.raw);
      if (!allowedFirmaSet.has(firma)) continue;
      if (p.afdelingNr == null) continue;
      out[String(p.afdelingNr)] = (out[String(p.afdelingNr)] ?? 0) + 1;
    }
    return out;
  }, [prepared, allowedFirmaSet]);

  /**
   * Landnr. 45/1/tom = Danmark. Alt andet (46 SE, 47 NO, 298 FO, 354 IS,
   * 359 …) er udenlandsk.
   */
  function isForeignRow(p: PreparedRow): boolean {
    const land = (p.raw["Landnr."] ?? "").trim();
    return !(!land || land === "1" || land === "45");
  }

  /** Udenlandske rækker pr. afdeling, opdelt i frasorteret vs. importeret. */
  const foreignByAfdeling = useMemo(() => {
    const out: Record<string, { excluded: number; imported: number }> = {};
    for (const p of prepared) {
      if (p.skipReason) continue;
      const firma = rowFirmaRaw(p.raw);
      if (!allowedFirmaSet.has(firma)) continue;
      if (!isForeignRow(p)) continue;
      const key = p.afdelingNr == null ? "?" : String(p.afdelingNr);
      const entry = out[key] ?? { excluded: 0, imported: 0 };
      if (vismaFilters.excludeForeign && p.afdelingNr === 11) entry.excluded += 1;
      else entry.imported += 1;
      out[key] = entry;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepared, allowedFirmaSet, vismaFilters.excludeForeign]);

  function isFilteredByVisma(p: PreparedRow): boolean {

    // Altid: filtrér virksomheder hvis navn er markeret som lukket i Visma
    if (isClosedName(p.data.name)) return true;
    if (vismaFilters.excludeInternal) {
      const seg1 = String(p.data.customer_segment_1 ?? "").toLowerCase();
      if (seg1.includes("personale") || seg1.includes("interne")) return true;
    }
    // Udenlandsk-filteret gælder KUN afdeling 11. Høyberg (22) er grossistled
    // med eksport, og Java (21) har også udenlandske kunder — de importeres
    // uanset landekode.
    if (vismaFilters.excludeForeign && p.afdelingNr === 11 && isForeignRow(p)) {
      return true;
    }

    // Kreditspærrede kunder importeres altid (med sælger) og markeres som spærret.
    return false;
  }

  const stats = useMemo(() => {
    // Frasorteringsreglerne kører FØRST: kunder uden firmatilknytning (Firma=0
    // og Afd=0) og ødelagte rækkepar tælles i egne kategorier, ikke som
    // firma-filter-afvisninger.
    const skipped = prepared.filter((p) => p.skipReason != null);
    const eligible = prepared.filter((p) => p.skipReason == null);
    // Firma-filter kører derefter og er ufravigeligt — kun firma 10 fortsætter.
    const firmaKept = eligible.filter((p) => !isWrongFirma(p));
    const wrongFirmaCount = eligible.length - firmaKept.length;
    const kept = firmaKept.filter((p) => !isFilteredByVisma(p));
    const filteredCount = firmaKept.length - kept.length;
    const noFirmaLink = skipped.filter((p) => p.skipReason === "no_firma_link").length;
    const brokenCount = skipped.filter((p) => p.skipReason === "broken_row").length;


    // RÆKKE-tællere — gensidigt eksklusive (én række falder i præcis ÉN kategori).
    // Prioritet: fejl > dublet > mangler-cvr > ny.
    const errorCount = kept.filter((p) => p.hasError).length;
    const dupCount = kept.filter((p) => !p.hasError && p.isDuplicate).length;
    const missingCount = kept.filter((p) => !p.hasError && !p.isDuplicate && p.missingCvr).length;
    const newCount = kept.filter((p) => !p.hasError && !p.isDuplicate && !p.missingCvr).length;

    // UNIKKE VIRKSOMHEDER (Visma-filen har én række pr. leveringsadresse —
    // mange rækker pr. virksomhed). Det er det tal brugeren faktisk ser i UI.
    const uniqDup = new Set<string>();
    const uniqMissing = new Set<string>();
    const uniqNew = new Set<string>();
    for (const p of kept) {
      if (p.hasError) continue;
      const k = companyKey(p.data.name as string | null, p.data.visma_id as string | null, p.afdelingNr);
      if (!k) continue;
      if (p.isDuplicate) uniqDup.add(k);
      else if (p.missingCvr) uniqMissing.add(k);
      else uniqNew.add(k);
    }

    const unmatchedSp = new Set(
      kept.filter((p) => p.salespersonNo && !p.matchedSellerId).map((p) => p.salespersonNo!),
    );
    return {
      newCount,
      dupCount,
      missingCount,
      errorCount,
      uniqNewCount: uniqNew.size,
      uniqDupCount: uniqDup.size,
      uniqMissingCount: uniqMissing.size,
      filteredCount,
      wrongFirmaCount,
      noFirmaLinkCount: noFirmaLink,
      brokenRowCount: brokenCount,
      totalRows: prepared.length,
      unmatchedSalespersonNos: Array.from(unmatchedSp),
    };

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepared, vismaFilters]);

  // Trin 4: kør import (batch-baseret bulk upsert)
  async function runImport() {
    if (importRunner.isBusy()) {
      toast.error("Der kører allerede en import. Vent indtil den er færdig.");
      return;
    }
    // Race condition-guard: uden afdelinger + afdeling_alias ville kildeværdier
    // som 13/23 blive skrevet direkte i afdeling_nr og ramme FK-constrainten.
    if (!afdelinger.length || !afdelingAliases.length) {
      toast.error(
        "Afdelinger og afdelings-alias er ikke indlæst endnu — importen kan ikke startes. Vent et øjeblik og prøv igen.",
        { duration: 10000 },
      );
      return;
    }
    if (unknownAfdelingValues.length) {
      toast.error(
        `Importen er afvist: filen indeholder detaljerækker med ukendte kilde-afdelingsværdier (${unknownAfdelingValues.join(", ")}). Kendte kildeværdier (afdeling_alias): ${Array.from(aliasMap.keys()).sort((a, b) => a - b).join(", ")}. Tilføj de manglende værdier i afdeling_alias.`,
        { duration: 12000 },
      );
      return;
    }
    importRunner.start("visma");

    const CHUNK = 500;
    const yieldUI = () => new Promise((r) => setTimeout(r, 0));

    let created = 0, updated = 0, skipped = 0, failed = 0, enriched = 0, noCvrCount = 0;
    const afviste: { kundenr: string | null; navn: string | null; aarsag: string }[] = [];
    const afvis = (p: any, aarsag: string) => {
      if (afviste.length < 2000) afviste.push({ kundenr: p?.visma_id != null ? String(p.visma_id) : null, navn: p?.name ?? null, aarsag });
    };
    const toImport = prepared.filter((p) => {
      if (p.skipReason) return false; // uden firmatilknytning / ødelagt kilderække
      if (isWrongFirma(p)) return false; // ALDRIG firma ≠ 10
      if (p.hasError) return false;
      if (isFilteredByVisma(p)) return false;
      // Tillad rækker uden CVR hvis de har EAN, ellers respekter checkbox
      if (p.missingCvr && !p.ean && !includeMissingCvr) return false;
      return true;
    });
    // Rå rækker der er frasorteret — lokations-/kontakt-byggerne itererer over
    // `rows`, så de skal springe de samme rækker over.
    const skippedRawRows = new Set(prepared.filter((p) => p.skipReason).map((p) => p.raw));


    const importSource: "visma" | "cvr" = mapping.visma_id ? "visma" : "cvr";
    const nowIso = new Date().toISOString();
    const companyIds: string[] = [];
    const sellerByCompany: Record<string, string> = {};
    // Bygges løbende under upsert/update så vi undgår at re-fetche companies bagefter
    const cvrToCompanyId = new Map<string, string>();
    // Ny: (lower(name), visma_id) → company_id. Bruges af lokations- og kontakt-byggeren.
    const keyToCompanyId = new Map<string, string>();

    const VISMA_OVERWRITE = new Set([
      "visma_id", "visma_delivery_id", "created_in_visma",
      "turnover_12m", "last_purchase_date",
      "customer_segment_1", "customer_segment_2", "customer_segment_3",
      "visma_notes", "visma_enhed",
    ]);

    // 1) Hent eksisterende virksomheder via (name, visma_id)-par.
    // Strategi: hent alle companies for de visma_id'er der optræder i toImport,
    // og byg så `existingByKey` client-side. Det er færre rækker end at hente på CVR
    // (mange CSV-rækker pr. visma_id = samme virksomhed).
    const vismaIdsToFetch = Array.from(
      new Set(
        toImport
          .map((p) => (p.data.visma_id as string | undefined)?.toString().trim())
          .filter((v): v is string => !!v),
      ),
    );
    const nameMatchIds = Array.from(
      new Set(toImport.map((p) => p.nameMatchId).filter((v): v is string => !!v)),
    );

    const afdelingerToFetch = Array.from(
      new Set(toImport.map((p) => p.afdelingNr).filter((n): n is number => n != null)),
    );
    const existingByKey = new Map<string, any>();
    const existingById = new Map<string, any>();

    importRunner.setLabel("Henter eksisterende virksomheder…");
    for (let i = 0; i < vismaIdsToFetch.length; i += CHUNK) {
      const slice = vismaIdsToFetch.slice(i, i + CHUNK);
      let q = supabase.from("companies").select("*").in("visma_id", slice);
      if (afdelingerToFetch.length) q = q.in("afdeling_nr", afdelingerToFetch);
      const { data, error } = await q;
      if (error) {
        toast.error("Kunne ikke hente eksisterende: " + error.message);
        importRunner.fail(progressLabel || "Import afbrudt");
        return;
      }
      (data ?? []).forEach((r: any) => {
        const k = companyKey(r.name, r.visma_id, r.afdeling_nr);
        if (k) existingByKey.set(k, r);
        existingById.set(r.id, r);
      });
      await yieldUI();
    }
    for (let i = 0; i < nameMatchIds.length; i += CHUNK) {
      const slice = nameMatchIds.slice(i, i + CHUNK);
      const { data, error } = await supabase
        .from("companies")
        .select("*")
        .in("id", slice);
      if (error) {
        toast.error("Kunne ikke hente eksisterende match: " + error.message);
        importRunner.fail(progressLabel || "Import afbrudt");
        return;
      }
      (data ?? []).forEach((r: any) => existingById.set(r.id, r));
      await yieldUI();
    }

    // 1b) CRM-emner uden Visma-kundenummer, nøglet på afdeling|CVR.
    //     Findes præcis ét emne med samme CVR og afdeling, overtager den første
    //     (laveste kundenr.) nye debitor emnet i stedet for at oprette en ny virksomhed.
    //     Flere emner → opret som i dag; parret vises i dubletlisten.
    const emnerByCvr = new Map<string, any[]>();
    {
      const { data: emner } = await supabase
        .from("companies")
        .select("*")
        .is("visma_id", null)
        .not("cvr", "is", null);
      (emner ?? []).forEach((r: any) => {
        const c = String(r.cvr ?? "").replace(/\D/g, "");
        if (!c) return;
        const k = `${r.afdeling_nr ?? ""}|${c}`;
        emnerByCvr.set(k, [...(emnerByCvr.get(k) ?? []), r]);
      });
    }
    const emneBrugt = new Set<string>();
    let emnerKoblet = 0;

    // 2) Hjælper: merge eksisterende + incoming så vi ikke overskriver felter
    //    med tomme værdier.
    const buildMerged = (existing: any, incoming: Record<string, any>) => {
      const payload: Record<string, any> = { id: existing.id };
      for (const [k, v] of Object.entries(incoming)) {
        if (importSource === "visma" && VISMA_OVERWRITE.has(k)) {
          payload[k] = v;
          continue;
        }
        const cur = (existing as any)[k];
        if (cur === null || cur === undefined || cur === "") payload[k] = v;
      }
      const existingSources: string[] = Array.isArray(existing.sources) ? existing.sources : [];
      payload.sources = existingSources.includes(importSource)
        ? existingSources
        : [...existingSources, importSource];
      payload.source_updated_at = nowIso;
      // Sikring: NOT NULL-felter skal være sat.
      if (payload.name == null || payload.name === "") {
        payload.name = existing.name ?? (incoming as any).name ?? "(uden navn)";
      }
      if (payload.cvr == null && existing.cvr) {
        payload.cvr = existing.cvr;
      }
      return payload;
    };

    // 3) Gruppér rækker pr. virksomheds-nøgle. Flere lev.nr.-rækker med samme
    //    (navn, visma_id) er én virksomhed med flere lokationer.
    type Group = {
      key: string | null; // null = ingen nøgle (intet visma_id), behandles individuelt
      mainRow: typeof toImport[number];
      sellerId: string | null;
    };

    // Foretrækker primær-rækken (visma_id == visma_delivery_id, dvs. faktKunde-rækken)
    // som hovedrække for virksomheden.
    const isPrimary = (p: typeof toImport[number]): boolean => {
      const vid = (p.data.visma_id as string | undefined)?.toString().trim();
      const did = (p.data.visma_delivery_id as string | undefined)?.toString().trim();
      return !!vid && !!did && vid === did;
    };

    const groupsByKey = new Map<string, Group>();
    const ungrouped: Group[] = []; // rækker uden nøgle
    for (const p of toImport) {
      const k = companyKey(p.data.name as string, p.data.visma_id as string, p.afdelingNr);
      if (!k) {
        ungrouped.push({ key: null, mainRow: p, sellerId: p.matchedSellerId });
        continue;
      }
      const existing = groupsByKey.get(k);
      if (!existing) {
        groupsByKey.set(k, { key: k, mainRow: p, sellerId: p.matchedSellerId });
      } else {
        // Foretræk primær-rækken som hovedrække
        if (isPrimary(p) && !isPrimary(existing.mainRow)) {
          existing.mainRow = p;
        }
        // Behold den første ikke-null sellerId
        if (!existing.sellerId && p.matchedSellerId) existing.sellerId = p.matchedSellerId;
      }
    }

    // 4) Klassificér grupper i: updates (eksisterende match) vs. inserts (nye).
    //    Postgres har ikke unique constraint på (name, visma_id) endnu, så vi
    //    bruger ikke ON CONFLICT — vi gør lookup → insert/update i stedet.
    type Job =
      | { kind: "update_id"; id: string; payload: Record<string, any>; sellerId: string | null; key: string | null; isNewCompany: boolean; isEnrich: boolean }
      | { kind: "insert_new"; payload: Record<string, any>; sellerId: string | null; key: string | null; isNoCvr: boolean };

    const jobs: Job[] = [];

    const classifyGroup = (g: Group) => {
      const p = g.mainRow;
      const incoming = stripUndef(p.data) as Record<string, any>;

      // 1) Primær match: (name, visma_id) — eksisterende virksomhed
      if (g.key) {
        const existing = existingByKey.get(g.key);
        if (existing) {
          const merged = buildMerged(existing, incoming);
          jobs.push({
            kind: "update_id",
            id: existing.id,
            payload: merged,
            sellerId: g.sellerId,
            key: g.key,
            isNewCompany: false,
            isEnrich: importSource === "cvr",
          });
          return;
        }
        // Ny debitor: overtag et entydigt CRM-emne med samme CVR + afdeling
        const cvrNorm = String(p.cvr ?? "").replace(/\D/g, "");
        if (cvrNorm) {
          const ek = `${p.afdelingNr ?? ""}|${cvrNorm}`;
          const kandidater = emnerByCvr.get(ek) ?? [];
          if (kandidater.length === 1 && !emneBrugt.has(ek)) {
            emneBrugt.add(ek);
            emnerKoblet++;
            const emne = kandidater[0];
            const merged = buildMerged(emne, incoming);
            merged.visma_id = incoming.visma_id;
            jobs.push({
              kind: "update_id",
              id: emne.id,
              payload: merged,
              sellerId: g.sellerId,
              key: g.key,
              isNewCompany: true,
              isEnrich: false,
            });
            return;
          }
        }
        // Ny virksomhed med nøgle
        jobs.push({
          kind: "insert_new",
          payload: {
            ...incoming,
            sources: [importSource],
            source_updated_at: nowIso,
          },
          sellerId: g.sellerId,
          key: g.key,
          isNoCvr: !p.cvr,
        });
        return;
      }

      // 2) Ingen nøgle: fald tilbage til name-match (samme adfærd som før)
      if (p.nameMatchId && existingById.has(p.nameMatchId)) {
        const existing = existingById.get(p.nameMatchId);
        const merged = buildMerged(existing, incoming);
        jobs.push({
          kind: "update_id",
          id: existing.id,
          payload: merged,
          sellerId: g.sellerId,
          key: null,
          isNewCompany: false,
          isEnrich: false,
        });
        return;
      }

      // 3) Ingen nøgle, intet match: ny insert
      jobs.push({
        kind: "insert_new",
        payload: {
          ...incoming,
          source: p.cvr ? undefined : "csv_uden_cvr",
          sources: [importSource],
          source_updated_at: nowIso,
        },
        sellerId: g.sellerId,
        key: null,
        isNoCvr: !p.cvr,
      });
    };

    // Laveste kundenr. først, så "første debitor" med et CVR er den der overtager emnet.
    const sorteredeGrupper = Array.from(groupsByKey.values()).sort((a, b) =>
      String(a.mainRow.data.visma_id ?? "").localeCompare(String(b.mainRow.data.visma_id ?? ""), "da", { numeric: true }),
    );
    for (const g of sorteredeGrupper) classifyGroup(g);
    if (emnerKoblet > 0) toast.info(`${emnerKoblet} CRM-emne(r) koblet til ny Visma-debitor på CVR.`);
    for (const g of ungrouped) classifyGroup(g);

    const inserts = jobs.filter((j) => j.kind === "insert_new") as Extract<Job, { kind: "insert_new" }>[];
    const updates = jobs.filter((j) => j.kind === "update_id") as Extract<Job, { kind: "update_id" }>[];

    const insertsWithVismaCount = inserts.filter((j) => !!(j.payload as any)?.visma_id).length;
    const insertsNoVismaCount = inserts.length - insertsWithVismaCount;
    const totalBatches =
      Math.ceil(insertsWithVismaCount / CHUNK) +
      Math.ceil(insertsNoVismaCount / CHUNK) +
      Math.ceil(updates.length / CHUNK);
    let batchIdx = 0;
    let processed = 0;

    const tick = (_label: string, doneRows: number) => {
      batchIdx++;
      processed += doneRows;
      const denom = inserts.length + updates.length;
      importRunner.setProgress(denom ? Math.round((processed / denom) * 100) : 100);
      importRunner.setLabel(
        `Importerer batch ${batchIdx} af ${totalBatches}… (${processed.toLocaleString("da-DK")} / ${denom.toLocaleString("da-DK")})`,
      );
    };

    // 5a) Bulk insert af nye virksomheder.
    // Rækker MED visma_id går via upsert(onConflict=visma_id) — race-safe mod
    // det unique partial index på companies(visma_id), så samtidige importer
    // eller stale lookups ikke skaber dubletter.
    // Rækker UDEN visma_id (edge case: navn-baseret nøgle) bruger ren INSERT.
    const insertsWithVisma = inserts.filter((j) => !!(j.payload as any)?.visma_id);
    const insertsNoVisma = inserts.filter((j) => !(j.payload as any)?.visma_id);

    for (let i = 0; i < insertsWithVisma.length; i += CHUNK) {
      if (importRunner.isAborted()) break;
      const slice = insertsWithVisma.slice(i, i + CHUNK);
      const payloads = slice.map((j) => j.payload);
      try {
        const res = await upsertByVismaId({ data: { rows: payloads } });
        // upsert returnerer (id, visma_id) — map tilbage til jobs via visma_id
        const idByVisma = new Map(
          res.results.map((r) => [`${(r as any).afdeling_nr ?? ""}|${String(r.visma_id ?? "")}`, r.id]),
        );
        slice.forEach((j) => {
          const vid = String((j.payload as any)?.visma_id ?? "");
          const afd = (j.payload as any)?.afdeling_nr ?? "";
          const id = idByVisma.get(`${afd}|${vid}`);
          if (!id) {
            failed++;
            afvis(j.payload, "Ikke gemt af serveren");
            return;
          }
          companyIds.push(id);
          if (j.sellerId) sellerByCompany[id] = j.sellerId;
          if (j.key) keyToCompanyId.set(j.key, id);
          const cvr = (j.payload as any)?.cvr;
          if (cvr) cvrToCompanyId.set(String(cvr), id);
          created++;
          if (j.isNoCvr) noCvrCount++;
        });
        if (res.failed) failed += res.failed;
      } catch (e: any) {
        console.error("Bulk upsert (visma_id) server-fn fejl", e);
        toast.error(`Batch fejlede (${slice.length} rækker): ${e?.message ?? e}`);
        failed += slice.length;
        slice.forEach((j: any) => afvis(j?.payload, String(e?.message ?? e).slice(0, 200)));
      }
      tick("insert", slice.length);
      await yieldUI();
    }

    for (let i = 0; i < insertsNoVisma.length; i += CHUNK) {
      if (importRunner.isAborted()) break;
      const slice = insertsNoVisma.slice(i, i + CHUNK);
      const payloads = slice.map((j) => j.payload);
      try {
        const res = await insertNoCvr({ data: { rows: payloads } });
        res.results.forEach((r, idx) => {
          const j = slice[idx];
          companyIds.push(r.id);
          if (j?.sellerId) sellerByCompany[r.id] = j.sellerId;
          if (j?.key) keyToCompanyId.set(j.key, r.id);
          const cvr = (j?.payload as any)?.cvr;
          if (cvr) cvrToCompanyId.set(String(cvr), r.id);
          created++;
          if (j?.isNoCvr) noCvrCount++;
        });
        if (res.failed) failed += res.failed;
      } catch (e: any) {
        console.error("Bulk insert server-fn fejl", e);
        toast.error(`Batch fejlede (${slice.length} rækker): ${e?.message ?? e}`);
        failed += slice.length;
        slice.forEach((j: any) => afvis(j?.payload, String(e?.message ?? e).slice(0, 200)));
      }
      tick("insert", slice.length);
      await yieldUI();
    }

    // 5b) Bulk update af eksisterende virksomheder (per id)
    for (let i = 0; i < updates.length; i += CHUNK) {
      if (importRunner.isAborted()) break;
      const slice = updates.slice(i, i + CHUNK);
      try {
        const payload = slice.map((j) => {
          const { id, ...rest } = j.payload;
          return { id: j.id, payload: rest };
        });
        const res = await updateById({ data: { updates: payload } });
        const okSet = new Set(res.results.filter((r) => r.ok).map((r) => r.id));
        slice.forEach((j) => {
          if (okSet.has(j.id)) {
            companyIds.push(j.id);
            if (j.key) keyToCompanyId.set(j.key, j.id);
            const cvr = (j.payload as any)?.cvr;
            if (cvr) cvrToCompanyId.set(String(cvr), j.id);
            if (j.sellerId) sellerByCompany[j.id] = j.sellerId;
            updated++;
            if (j.isEnrich) enriched++;
          } else {
            failed++;
            afvis(j.payload, (res.results.find((x: any) => x.id === j.id) as any)?.error ?? "Opdatering afvist");
          }
        });
      } catch (e: any) {
        console.error("Bulk update server-fn fejl", e);
        failed += slice.length;
        slice.forEach((j: any) => afvis(j?.payload, String(e?.message ?? e).slice(0, 200)));
      }
      tick("update", slice.length);
      await yieldUI();
    }





    skipped = prepared.length - toImport.length;

    skipped = prepared.length - toImport.length;

    if (companyIds.length) {
      try {
        await createBatch({
          data: {
            filename: file?.name ?? null,
            company_count: companyIds.length,
            company_ids: companyIds,
            rows_by_afdeling: rowsByAfdeling,
          },
        });
      } catch (e: any) {
        console.error("Kunne ikke registrere import-batch", e);
      }
    }

    // 4) Byg lokationsrækker IN-MEMORY (ingen DB-kald).
    // Gruppér pr. (navn, visma_id) — én virksomhed pr. nøgle, én lokation pr. lev.nr.
    // Primær = den lokation hvor lev.nr == virksomhedens visma_id (faktKunde).
    const locRows: any[] = [];
    let companiesWithMultipleLocations = 0;
    try {
      type LocRow = { delivery: string; loc: Record<string, string | null> };
      const byKey = new Map<
        string,
        { companyId: string; companyKundenr: string; afdelingNr: number | null; list: LocRow[] }
      >();
      console.log("[DIAG] keyToCompanyId has 3001300:", keyToCompanyId.get("3001300"));
      console.log(
        "[DIAG] rows med Fakt.kunde=3001300:",
        rows.filter((r) => (mapping.visma_id ? (r[mapping.visma_id] ?? "").trim() : "") === "3001300").length,
      );
      for (const r of rows) {
        if (skippedRawRows.has(r)) continue;

        const name = mapping.name ? (r[mapping.name] ?? "").trim() : "";
        const vismaId = mapping.visma_id ? (r[mapping.visma_id] ?? "").trim() : "";
        const delivery0 = mapping.visma_delivery_id ? (r[mapping.visma_delivery_id] ?? "").trim() : "";
        const isTarget = delivery0 === "2273904" || vismaId === "3001300";
        if (isTarget) console.log("[DIAG] target row raw:", { name, vismaId, delivery0 });
        const afdelingNr = canonAfdeling(r);
        const k = companyKey(name, vismaId, afdelingNr);
        if (isTarget) console.log("[DIAG] target row key k:", k);
        if (!k) continue;
        const companyId = keyToCompanyId.get(k);
        if (isTarget) console.log("[DIAG] target row companyId lookup:", companyId);
        if (!companyId) continue;
        const delivery = mapping.visma_delivery_id ? (r[mapping.visma_delivery_id] ?? "").trim() : "";
        if (isTarget) console.log("[DIAG] target row delivery:", delivery);
        if (!delivery) continue;
        const loc: Record<string, string | null> = {
          address: mapping.location_address ? (r[mapping.location_address] ?? "").trim() || null : null,
          zip: mapping.location_zip ? (r[mapping.location_zip] ?? "").trim() || null : null,
          city: mapping.location_city ? (r[mapping.location_city] ?? "").trim() || null : null,
          phone: mapping.location_phone ? (r[mapping.location_phone] ?? "").trim() || null : null,
          email: mapping.location_email ? (r[mapping.location_email] ?? "").trim() || null : null,
          contact_person: mapping.location_contact_person ? (r[mapping.location_contact_person] ?? "").trim() || null : null,
          visma_enhed: (r["Adresselinje 1"] ?? "").trim() || null,
        };
        const entry = byKey.get(k) ?? { companyId, companyKundenr: vismaId, afdelingNr, list: [] };
        if (!entry.list.find((x) => x.delivery === delivery)) {
          entry.list.push({ delivery, loc });
          if (isTarget) console.log("[DIAG] target row PUSHED til byKey list, list.length=", entry.list.length);
        } else if (isTarget) {
          console.log("[DIAG] target row SPRUNGET OVER (duplicate delivery i list)");
        }
        byKey.set(k, entry);
      }


      for (const { companyId, companyKundenr, afdelingNr, list } of byKey.values()) {
        // Opret ALLE lev.nr. som lokationer — også enkelt-lokations virksomheder
        // (triggeren laver én primær, denne upsert udfylder data/markerer primær korrekt).
        if (list.length >= 2) companiesWithMultipleLocations++;
        for (const row of list) {
          locRows.push({
            company_id: companyId,
            afdeling_nr: afdelingNr ?? 11,
            visma_delivery_no: row.delivery,
            address: row.loc.address,
            zip: row.loc.zip,
            city: row.loc.city,
            phone: row.loc.phone,
            email: row.loc.email,
            contact_person: row.loc.contact_person,
            visma_enhed: row.loc.visma_enhed,
            is_primary: !!companyKundenr && row.delivery === companyKundenr,
          });
        }
      }
    } catch (e) {
      console.error("Kunne ikke bygge lokationsrækker", e);
    }

    console.log(
      "[DIAG] locRows med delivery 2273904:",
      locRows.filter((l) => l.visma_delivery_no === "2273904"),
    );
    console.log("[DIAG] locRows total antal:", locRows.length);
    console.log(
      "[DIAG] locRows for company 3001300 (alle):",
      locRows.filter((l) => l.company_id === keyToCompanyId.get("3001300")),
    );



    // 5) Byg kontaktrækker IN-MEMORY med delivery_no (ingen location_id endnu).
    type ContactRow = {
      company_id: string;
      delivery_no: string;
      location_id: string | null;
      name: string;
      phone: string | null;
      email: string | null;
      is_primary: boolean;
    };
    const contactRows: ContactRow[] = [];
    try {
      if (mapping.location_contact_person && mapping.visma_delivery_id) {
        const seenKeys = new Set<string>();
        for (const r of rows) {
          if (skippedRawRows.has(r)) continue;

          const compName = mapping.name ? (r[mapping.name] ?? "").trim() : "";
          const compVismaId = mapping.visma_id ? (r[mapping.visma_id] ?? "").trim() : "";
          const k = companyKey(compName, compVismaId, canonAfdeling(r));
          if (!k) continue;
          const companyId = keyToCompanyId.get(k);
          if (!companyId) continue;
          const delivery = (r[mapping.visma_delivery_id!] ?? "").trim();
          if (!delivery) continue;
          const name = (r[mapping.location_contact_person!] ?? "").trim();
          if (!name) continue;
          const key = `${companyId}|${delivery}|${name.toLowerCase()}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          contactRows.push({
            company_id: companyId,
            delivery_no: delivery,
            location_id: null,
            name,
            phone: mapping.location_phone ? ((r[mapping.location_phone] ?? "").trim() || null) : null,
            email: mapping.location_email ? ((r[mapping.location_email] ?? "").trim() || null) : null,
            is_primary: false,
          });
        }
      }
    } catch (e) {
      console.error("Kunne ikke bygge kontaktrækker", e);
    }

    // Simpel rowAssignments uden DB-opslag — location_id udfyldes i baggrunden hvis nødvendigt
    const rowAssignments = companyIds.map((id) => ({
      company_id: id,
      location_id: null as string | null,
      seller_id: sellerByCompany[id] ?? null,
    }));

    // Afvent afdelingerne, før sælgere, historik og importresultat opdateres.
    const movementLogs: string[] = [];
    if (locRows.length && !importRunner.isAborted()) {
      importRunner.setLabel("Opdaterer afdelinger…");
      try {
        const res = await upsertLocations({ data: { rows: locRows } });
        movementLogs.push(...res.movementLogs);
        failed += res.failed + res.primaryFailed;
        for (const error of res.errorSamples) afvis(null, error.message);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        failed += locRows.length;
        afvis(null, message);
        toast.error(message);
      }
    }

    // Sælger pr. lokation: hver (afdeling, Lev. kund) får sin egen sælger og spærring;
    // virksomhedens ansvarlige = hovedkontoens sælger (Lev. kund = Fakt. kunde). Køres på serveren.
    if (mapping.visma_delivery_id) {
      const stagingRows = prepared
        .filter((p) => p.skipReason == null && !isWrongFirma(p))
        .map((p) => {
          const r = p.raw;
          const afd = canonAfdeling(r);
          const lev = (r[mapping.visma_delivery_id!] ?? "").trim();
          return {
            afdeling_nr: Number(afd),
            lev_kund: lev,
            fakt_kunde: mapping.visma_id ? ((r[mapping.visma_id] ?? "").trim() || null) : null,
            saelger_no: mapping.salesperson_no ? ((r[mapping.salesperson_no] ?? "").trim() || null) : null,
            kreditspaerret: !!(r["Kreditspærre"] ?? "").trim(),
          };
        })
        .filter((x) => x.lev_kund && Number.isFinite(x.afdeling_nr));
      if (stagingRows.length) {
        importRunner.setLabel(`Opdaterer sælger på ${stagingRows.length} afdelinger…`);
        try {
          await anvendSaelgere({ data: { fuldtUdtraek: vismaFilters.fuldtUdtraek, rows: stagingRows } });
        } catch (e) {
          console.error("Sælger pr. afdeling fejlede", e);
          toast.error("Opdatering af sælger pr. afdeling fejlede: " + (e instanceof Error ? e.message : String(e)));
        }
      }
    }

    const resultPayload = {
      created, updated, skipped, failed, enriched, noCvrCount,
      importSource,
      unmatchedSalespersonNos: stats.unmatchedSalespersonNos,
      movementLogs,
    };
    setImportedIds(companyIds);
    setImportedSellerByCompany(sellerByCompany);
    setImportedRowAssignments(rowAssignments);
    setResult(resultPayload);
    const wasAborted = importRunner.isAborted();

    // Genberegn customer_type / last_sales_date / has_active_equipment.
    // Afventes FØR importRunner.finish, så status ikke forbliver forældet
    // hvis brugeren lukker fanen lige efter importen.
    // Knyt eksisterende salgshistorik til (nye) lokationer/virksomheder ud fra
    // afdeling + leveringsnummer, så historikken følger med nyoprettede kunder.
    let relinkedRows: number | null = null;
    if (!wasAborted && companyIds.length > 0) {
      importRunner.setLabel("Knytter salgshistorik til afdelinger…");
      try {
        const res = await relinkSales();
        if (res.ok) relinkedRows = (res.monthly ?? 0) + (res.products ?? 0);
        else throw new Error(res.error);
      } catch (err: any) {
        const msg = err?.message ?? String(err);
        console.error("[visma-import] relink_sales_locations fejlede:", msg);
        toast.error(`Salgshistorik blev IKKE knyttet til afdelinger: ${msg}`, { duration: 15000 });
      }
    }

    let recomputeRows: number | null = null;
    let recomputeError: string | null = null;
    if (!wasAborted && companyIds.length > 0) {
      importRunner.setLabel("Genberegner kundestatus…");
      try {
        const res = await recomputeStatuses();
        if (res.ok) {
          recomputeRows = res.rows ?? 0;
        } else {
          recomputeError = res.error ?? "ukendt fejl";
        }
      } catch (err: any) {
        recomputeError = err?.message ?? String(err);
      }
      if (recomputeError) {
        console.error("[visma-import] recompute_all_company_statuses fejlede:", recomputeError);
        toast.error(`Kundestatus blev IKKE genberegnet: ${recomputeError}`, { duration: 15000 });
      }
    }

    const relinkSuffix =
      relinkedRows !== null && relinkedRows > 0
        ? ` · ${relinkedRows.toLocaleString("da-DK")} salgsrækker knyttet til afdelinger`
        : "";
    const statusSuffix = recomputeError
      ? " · kundestatus fejlede"
      : recomputeRows !== null
        ? ` · ${recomputeRows.toLocaleString("da-DK")} kundestatusser genberegnet`
        : "";

    importRunner.finish(
      wasAborted
        ? `Import afbrudt af bruger: ${companyIds.length.toLocaleString("da-DK")} virksomheder nåede at blive importeret`
        : failed > 0
        ? `Import afsluttet med fejl: ${companyIds.length.toLocaleString("da-DK")} virksomheder`
        : `Færdig: ${companyIds.length.toLocaleString("da-DK")} virksomheder${relinkSuffix}${statusSuffix}`,
      { companyIds, sellerByCompany, rowAssignments, result: resultPayload },
    );
    if (!wasAborted) {
      if (companyIds.length === 0 && failed > 0) {
        void logImport("aktoer", "fejl", file?.name, `Intet indlæst — ${failed.toLocaleString("da-DK")} rækker fejlede`);
      } else {
        void logImport("aktoer", "ok", file?.name, movementLogs.length ? movementLogs.join("\n") : null, failed, afviste);
      }
    }
    if (wasAborted) toast.warning(`Import stoppet — ${companyIds.length.toLocaleString("da-DK")} virksomheder importeret før afbrydelse`);
    else if (failed > 0) toast.error(`Import afsluttet med fejl (${failed.toLocaleString("da-DK")})`);
    else if (recomputeRows !== null)
      toast.success(`Import gennemført · ${recomputeRows.toLocaleString("da-DK")} kundestatusser genberegnet`);
    else toast.success("Import gennemført");


    if (companiesWithMultipleLocations > 0) {
      toast.success(
        `${companiesWithMultipleLocations} virksomheder fik flere afdelinger registreret`,
      );
    }

    // Baggrunds-opgaver: kontakter og CVR-berigelse; afdelinger er allerede gemt.
    setTimeout(() => {
      (async () => {
        try {
          // Kontakter: hent locIdMap kun for virksomheder med lokationer
          if (
            contactRows.length > 0 &&
            mapping.location_contact_person &&
            mapping.visma_delivery_id
          ) {
            const companiesWithLocs = [...new Set(locRows.map((r) => r.company_id))];
            const locIdMap = new Map<string, { id: string; is_primary: boolean }>();
            for (let i = 0; i < companiesWithLocs.length; i += 200) {
              const slice = companiesWithLocs.slice(i, i + 200);
              const { data } = await (supabase as any)
                .from("locations")
                .select("id, company_id, visma_delivery_no, is_primary")
                .in("company_id", slice);
              (data ?? []).forEach((l: any) => {
                if (l.visma_delivery_no) {
                  locIdMap.set(`${l.company_id}|${l.visma_delivery_no}`, {
                    id: l.id,
                    is_primary: !!l.is_primary,
                  });
                }
              });
            }

            const resolvedContacts = contactRows
              .map((c) => {
                const loc = locIdMap.get(`${c.company_id}|${c.delivery_no}`);
                if (!loc) return null;
                return {
                  company_id: c.company_id,
                  location_id: loc.id,
                  name: c.name,
                  phone: c.phone,
                  email: c.email,
                  is_primary: loc.is_primary,
                };
              })
              .filter((x): x is NonNullable<typeof x> => x !== null);

            if (resolvedContacts.length) {
              try {
                await upsertContacts({ data: { rows: resolvedContacts } });
              } catch (e) {
                console.error("Kontakter-upsert fejl", e);
              }
            }
          }

          // CVR-berigelse: læg i server-styret kø (kører via pg_cron)
          if (companyIds.length) {
            try {
              const res = await enqueueEnrich({
                data: { company_ids: companyIds },
              });
              toast.success(
                `${companyIds.length.toLocaleString("da-DK")} virksomheder lagt i CVR-berigelseskø (${res.jobs} jobs). Køen tømmes automatisk i baggrunden — du kan trygt lukke fanen.`,
                { duration: 8000 },
              );
            } catch (e: any) {
              console.error("Kunne ikke lægge i CVR-kø:", e);
              toast.error("Kunne ikke lægge virksomheder i CVR-berigelseskø: " + (e?.message ?? e));
            }
          }
        } catch (e) {
          console.error("Baggrunds-opgave fejl:", e);
        }
      })();
    }, 0);
  }


  // Trin 5: tildel allerede importerede virksomheder
  async function runAssignment() {
    if (!chosenList) {
      toast.error("Vælg en kontaktliste");
      return;
    }
    const hasPerRowSeller = !!mapping.salesperson_no;
    if (!hasPerRowSeller && !chosenSeller) {
      toast.error("Vælg en sælger");
      return;
    }
    if (!importedIds.length) {
      toast.error("Ingen virksomheder at tildele");
      return;
    }
    setAssigning(true);
    const hasPerRowLocation = !!mapping.visma_delivery_id && importedRowAssignments.some((r) => r.location_id);
    const assignments = hasPerRowLocation
      ? importedRowAssignments
          .map((r) => ({
            company_id: r.company_id,
            location_id: r.location_id,
            contact_list_id: chosenList,
            assigned_to: hasPerRowSeller ? (r.seller_id ?? (chosenSeller || null)) : chosenSeller,
          }))
          .filter((a) => a.assigned_to)
      : importedIds.map((id) => ({
          company_id: id,
          location_id: null as string | null,
          contact_list_id: chosenList,
          assigned_to: hasPerRowSeller
            ? (importedSellerByCompany[id] ?? (chosenSeller || null))
            : chosenSeller,
        })).filter((a) => a.assigned_to);
    // Konflikter (anden aktiv liste m.m.) springes over; resten tilføjes.
    let res: Awaited<ReturnType<typeof tilfoejTilListe<(typeof assignments)[number]>>> | null = null;
    try {
      res = await tilfoejTilListe(supabase as any, chosenList, assignments);
    } catch {
      res = null;
    }
    setAssigning(false);
    if (!res) {
      toast.error("Nogle tildelinger fejlede");
    } else {
      const indsat = new Set(res.indsatte);
      const locCount = hasPerRowLocation ? assignments.filter((a) => a.location_id && indsat.has(a.company_id)).length : 0;
      toast.success(
        (hasPerRowLocation
          ? `${res.tilfoejet} tildelinger oprettet (heraf ${locCount} på specifik afdeling)`
          : `${res.tilfoejet} virksomheder tildelt`) +
          (res.laaAllerede ? `, ${res.laaAllerede} lå allerede på listen` : "") +
          (res.paaPause ? ` (heraf ${res.paaPause} på pause, fordi de står på en egen liste)` : ""),
      );
      meldKonflikter(supabase as any, chosenList, res, { erAdmin: true });
    }
    navigate({ to: "/virksomheder" });
  }

  function goLater() {
    if (importedIds.length) {
      try {
        sessionStorage.setItem(
          "recently_imported_ids",
          JSON.stringify({ ids: importedIds, at: Date.now() }),
        );
      } catch {}
    }
    navigate({ to: "/virksomheder" });
  }

  if (auth.loading || auth.role !== "admin") {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="px-4 md:px-8 py-8 max-w-5xl mx-auto pb-24 md:pb-8">
      <Link
        to="/admin/import"
        className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center mb-4"
      >
        <ArrowLeft className="h-4 w-4 mr-1" /> Vælg anden importtype
      </Link>
      <h1 className="text-2xl md:text-3xl font-semibold mb-2">Aktør (debitorliste)</h1>
      <p className="text-sm text-muted-foreground mb-4">
        CSV-eksport fra Visma Debitorliste. Kolonner auto-mappes — du behøver ikke matche manuelt.
      </p>
      <div className="mb-6">
        <CvrEnrichmentQueueBadge variant="compact" />
      </div>

      <Stepper step={step} />

      {step === 1 && (
        <>
          <Trin1VismaUpload onFile={handleFile} />
          <ImportKolonneTjekliste kontrakt={IMPORT_KONTRAKTER.aktoer} />
        </>
      )}
      {step === 2 && (
        <Trin2VismaConfirm
          report={autoMatchReport}
          filters={vismaFilters}
          setFilters={setVismaFilters}
          rowCount={rows.length}
          headers={headers}
          mapping={mapping}
          sampleRows={rows.slice(0, 2)}
          dateFormatInfo={dateFormatInfo}
          onBack={() => setStep(1)}
          onNext={gotoPreview}
        />
      )}
      {step === 3 && (
        <Trin3Preview
          prepared={prepared}
          stats={stats}
          rowsByAfdeling={rowsByAfdeling}
          foreignByAfdeling={foreignByAfdeling}
          unknownAfdelingValues={unknownAfdelingValues}
          brokenRows={brokenRows}
          includeMissingCvr={includeMissingCvr}
          setIncludeMissingCvr={setIncludeMissingCvr}
          onBack={() => setStep(2)}
          onNext={() => setStep(4)}
        />
      )}
      {step === 4 && (
        <Trin4Import
          stats={stats}
          brokenRows={brokenRows}
          afdelingerLoaded={afdelinger.length > 0 && afdelingAliases.length > 0}
          includeMissingCvr={includeMissingCvr}
          importing={importing}
          progress={progress}
          progressLabel={progressLabel}
          result={result}
          importedCount={importedIds.length}
          onBack={() => setStep(3)}
          onRun={runImport}
          onAssignNow={gotoAssignment}
          onLater={goLater}
        />
      )}

      {step === 5 && (
        <Trin5Tildeling
          contactLists={contactLists}
          sellers={sellers}
          chosenList={chosenList}
          chosenSeller={chosenSeller}
          setChosenList={setChosenList}
          setChosenSeller={setChosenSeller}
          importedCount={importedIds.length}
          assigning={assigning}
          onBack={() => setStep(4)}
          onAssign={runAssignment}
          onSkip={goLater}
          hasPerRowMapping={!!mapping.salesperson_no}
          perRowMatchedCount={importedIds.filter((id) => importedSellerByCompany[id]).length}
          locationAssignmentCount={importedRowAssignments.filter((r) => r.location_id).length}
        />
      )}
    </div>
  );
}

function stripUndef<T extends object>(obj: T): T {
  const out: any = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== "" && v !== null) out[k] = v;
  }
  return out;
}

function normCvr(v: string | undefined | null): string | null {
  if (!v) return null;
  const digits = String(v).replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(0, 8) : null;
}

function Stepper({ step }: { step: number }) {
  const steps = ["Upload", "Kolonnematch", "Preview", "Importér", "Tildeling (valgfri)"];
  return (
    <div className="flex items-center gap-2 mb-6 overflow-x-auto">
      {steps.map((label, i) => {
        const n = i + 1;
        const active = step === n;
        const done = step > n;
        return (
          <div key={label} className="flex items-center gap-2 shrink-0">
            <div
              className={`h-7 w-7 rounded-full flex items-center justify-center text-xs font-medium ${
                done
                  ? "bg-primary text-primary-foreground"
                  : active
                  ? "bg-primary text-primary-foreground ring-4 ring-primary/15"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {done ? <CheckCircle2 className="h-4 w-4" /> : n}
            </div>
            <span className={`text-sm ${active ? "font-medium" : "text-muted-foreground"}`}>{label}</span>
            {n < steps.length && <div className="w-6 h-px bg-border mx-1" />}
          </div>
        );
      })}
    </div>
  );
}


function BrokenRowsCard({ rows, count }: { rows: BrokenRowRef[]; count: number }) {
  if (!rows.length && !count) return null;
  return (
    <Card className="p-4 border-destructive/40 bg-destructive/5 flex gap-3 items-start">
      <AlertTriangle className="h-5 w-5 text-destructive mt-0.5 shrink-0" />
      <div className="text-sm">
        <p className="font-medium mb-1">Ødelagte rækker i kildefilen — ret i Visma</p>
        <p className="text-xs text-muted-foreground mb-2">
          {count.toLocaleString("da-DK")} rækker ({rows.length} kunder) er feltforskudt fordi
          e-mailfeltet indeholder flere adresser adskilt af semikolon/linjeskift. Rækkerne
          frasorteres — kunderne bliver IKKE opdateret ved denne import.
        </p>
        <ul className="text-xs space-y-0.5">
          {rows.map((r) => (
            <li key={`${r.levKund}|${r.navn}`}>
              <span className="font-mono">{r.levKund}</span> — {r.navn}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function Trin3Preview({
  prepared,
  stats,
  rowsByAfdeling,
  foreignByAfdeling,
  unknownAfdelingValues,
  brokenRows,
  includeMissingCvr,
  setIncludeMissingCvr,
  onBack,
  onNext,
}: {
  prepared: PreparedRow[];
  stats: VismaStats;
  rowsByAfdeling: Record<string, number>;
  foreignByAfdeling: Record<string, { excluded: number; imported: number }>;
  unknownAfdelingValues: string[];
  brokenRows: BrokenRowRef[];
  includeMissingCvr: boolean;
  setIncludeMissingCvr: (v: boolean) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const sample = prepared.slice(0, 10);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="Nye virksomheder" value={stats.uniqNewCount} tone="success" />
        <StatCard label="CVR-dubletter (opdateres)" value={stats.uniqDupCount} tone="warning" />
        <StatCard label="Mangler CVR" value={stats.uniqMissingCount} tone="muted" />
        <StatCard label="Fejl" value={stats.errorCount} tone="destructive" />
      </div>

      {stats.wrongFirmaCount > 0 && (
        <Card className="p-4 border-primary/30 bg-primary/5 text-sm">
          <span className="font-medium">{stats.wrongFirmaCount.toLocaleString("da-DK")} rækker</span> springes over fordi firma-nummeret ikke hører til en kendt afdeling.
        </Card>
      )}

      {stats.noFirmaLinkCount > 0 && (
        <Card className="p-4 border-warning/30 bg-warning/5 text-sm">
          <span className="font-medium">Kunder uden firmatilknytning — ikke importeret:</span>{" "}
          {stats.noFirmaLinkCount.toLocaleString("da-DK")} rækker har både Firma = 0 og Afd = 0 og
          ekskluderes fra CRM.
        </Card>
      )}

      <BrokenRowsCard rows={brokenRows} count={stats.brokenRowCount} />



      {Object.keys(rowsByAfdeling).length > 0 && (
        <Card className="p-4 text-sm">
          <span className="font-medium">Rækker pr. afdeling:</span>{" "}
          {Object.entries(rowsByAfdeling)
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([afd, n]) => `afd ${afd}: ${n.toLocaleString("da-DK")}`)
            .join(" · ")}
        </Card>
      )}

      {Object.keys(foreignByAfdeling).length > 0 && (
        <Card className="p-4 text-sm">
          <span className="font-medium">Udenlandske rækker:</span>{" "}
          {Object.entries(foreignByAfdeling)
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([afd, v]) =>
              v.excluded > 0
                ? `${v.excluded.toLocaleString("da-DK")} udenlandske rækker frasorteres i afdeling ${afd}`
                : `${v.imported.toLocaleString("da-DK")} importeres i afdeling ${afd}`,
            )
            .join(" · ")}
          <div className="text-xs text-muted-foreground mt-1">
            Filteret "Udeluk udenlandske kunder" gælder kun afdeling 11. Afdeling 21 og 22
            importeres uanset landekode.
          </div>
        </Card>
      )}

      {unknownAfdelingValues.length > 0 && (
        <Card className="p-4 border-destructive/40 bg-destructive/5 flex gap-3 items-start">
          <AlertTriangle className="h-5 w-5 text-destructive mt-0.5 shrink-0" />
          <div className="text-sm">
            <p className="font-medium mb-1">Ukendte afdelingsværdier — importen kan ikke køres</p>
            <p className="text-xs text-muted-foreground">
              Følgende værdier i kolonnen "Afd" findes ikke i afdelingstabellen:{" "}
              <span className="font-mono">{unknownAfdelingValues.join(", ")}</span>
            </p>
          </div>
        </Card>
      )}

      {stats.uniqMissingCount > 0 && (
        <Card className="p-4 border-warning/30 bg-warning/5 flex gap-3 items-start">
          <AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-medium mb-1">
              {stats.uniqMissingCount} virksomheder har intet CVR
            </p>
            <p className="text-xs text-muted-foreground mb-3">
              Vælg om de skal importeres alligevel eller springes over.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={includeMissingCvr}
                onCheckedChange={(v) => setIncludeMissingCvr(v === true)}
              />
              Importér også rækker uden CVR
            </label>
          </div>
        </Card>
      )}

      <Card className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-24">Status</TableHead>
              <TableHead>CVR</TableHead>
              <TableHead>Navn</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Telefon</TableHead>
              <TableHead>Email</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sample.map((p, i) => (
              <TableRow key={i}>
                <TableCell>
                  {p.hasError ? (
                    <Badge variant="destructive">Fejl</Badge>
                  ) : p.isPublic ? (
                    <Badge className="bg-primary/15 text-primary border-primary/30" variant="outline">
                      Offentlig
                    </Badge>
                  ) : p.missingCvr ? (
                    <Badge variant="outline">Uden CVR</Badge>
                  ) : p.isDuplicate ? (
                    <Badge variant="secondary">Opdater</Badge>
                  ) : (
                    <Badge>Ny</Badge>
                  )}
                </TableCell>
                <TableCell className="font-mono text-xs">{p.cvr ?? "—"}</TableCell>
                <TableCell>{(p.data.name as string) ?? "—"}</TableCell>
                <TableCell className="text-muted-foreground">{(p.data.city as string) ?? ""}</TableCell>
                <TableCell className="text-muted-foreground">{(p.data.phone as string) ?? ""}</TableCell>
                <TableCell className="text-muted-foreground">{(p.data.email as string) ?? ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <p className="text-xs text-muted-foreground">
        Viser de første 10 af {prepared.length} rækker.
      </p>

      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Tilbage
        </Button>
        <Button onClick={onNext}>
          Fortsæt <ArrowRight className="h-4 w-4 ml-2" />
        </Button>
      </div>
    </div>
  );
}

function Trin4Import({
  stats,
  brokenRows,
  afdelingerLoaded,
  includeMissingCvr,
  importing,
  progress,
  progressLabel,
  result,
  importedCount,
  onBack,
  onRun,
  onAssignNow,
  onLater,
}: {
  stats: VismaStats;
  brokenRows: BrokenRowRef[];
  afdelingerLoaded: boolean;
  includeMissingCvr: boolean;

  importing: boolean;
  progress: number;
  progressLabel: string;
  result: { created: number; updated: number; skipped: number; failed: number; enriched: number; noCvrCount: number; importSource: "visma" | "cvr"; unmatchedSalespersonNos: string[]; movementLogs?: string[] } | null;
  importedCount: number;
  onBack: () => void;
  onRun: () => void;
  onAssignNow: () => void;
  onLater: () => void;
}) {
  if (result) {
    return (
      <Card className="p-6 text-center">
        <CheckCircle2 className="h-10 w-10 text-success mx-auto mb-3" />
        <h2 className="font-semibold mb-2">{result.failed > 0 ? "Import afsluttet med fejl" : "Import gennemført"}</h2>
        <p className="text-sm text-muted-foreground mb-5 max-w-md mx-auto">
          {importedCount} virksomheder importeret. Vil du tildele dem til en kontaktliste og sælger nu, eller gøre det senere?
        </p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 max-w-md mx-auto mb-6">
          <StatCard label="Oprettet" value={result.created} tone="success" />
          <StatCard label="Opdateret" value={result.updated} tone="warning" />
          <StatCard label="Sprunget over" value={result.skipped} tone="muted" />
          <StatCard label="Fejl" value={result.failed} tone="destructive" />
        </div>
        {result.importSource === "cvr" && result.enriched > 0 && (
          <p className="text-sm text-muted-foreground mb-4">
            {result.enriched} virksomheder beriget med CVR-data.
          </p>
        )}
        {!!result.movementLogs?.length && (
          <ul className="text-sm text-left space-y-1 mb-4">
            {result.movementLogs.map((message, index) => <li key={index}>{message}</li>)}
          </ul>
        )}
        {result.unmatchedSalespersonNos.length > 0 && (
          <Card className="p-4 border-warning/30 bg-warning/5 flex gap-3 items-start max-w-md mx-auto mb-6 text-left">
            <AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
            <div className="text-sm">
              {result.unmatchedSalespersonNos.length} sælgernumre kunne ikke matches — sælgernummer{result.unmatchedSalespersonNos.length === 1 ? "" : "ne"}{" "}
              <span className="font-mono">{result.unmatchedSalespersonNos.join(", ")}</span> findes ikke i systemet. Berørte virksomheder er importeret men markeret som "Ikke tildelt".
            </div>
          </Card>
        )}
        {result.noCvrCount > 0 && (
          <Card className="p-4 border-warning/30 bg-warning/5 flex gap-3 items-start max-w-md mx-auto mb-6 text-left">
            <AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
            <div className="text-sm">
              {result.noCvrCount} virksomheder uden CVR-nummer — disse kan ikke garanteres mod dubletter ved fremtidige imports. Vi anbefaler at efterslå CVR manuelt.
            </div>
          </Card>
        )}
        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <Button variant="outline" onClick={onLater}>Gør det senere</Button>
          <Button onClick={onAssignNow} disabled={importedCount === 0}>
            Tildel nu <ArrowRight className="h-4 w-4 ml-2" />
          </Button>
        </div>
      </Card>
    );
  }

  const willImport =
    stats.uniqNewCount + stats.uniqDupCount + (includeMissingCvr ? stats.uniqMissingCount : 0);
  return (
    <Card className="p-6">
      <h2 className="font-semibold mb-1">Bekræft og importér</h2>
      <p className="text-sm text-muted-foreground mb-4">
        {willImport} virksomheder importeres ({stats.uniqDupCount} eksisterende opdateres, {stats.uniqNewCount} nye oprettes
        {includeMissingCvr && stats.uniqMissingCount > 0 ? `, ${stats.uniqMissingCount} uden CVR` : ""}).
        {!includeMissingCvr && stats.uniqMissingCount > 0 && (
          <> {stats.uniqMissingCount} virksomheder uden CVR springes over.</>
        )}
        {stats.errorCount > 0 && <> {stats.errorCount} rækker med fejl springes over.</>}
        {stats.noFirmaLinkCount > 0 && (
          <> {stats.noFirmaLinkCount} rækker uden firmatilknytning (Firma = 0, Afd = 0) importeres ikke.</>
        )}
      </p>

      <div className="space-y-3 mb-4">
        <BrokenRowsCard rows={brokenRows} count={stats.brokenRowCount} />
        {!afdelingerLoaded && (
          <Card className="p-4 border-warning/30 bg-warning/5 flex gap-3 items-start text-sm">
            <AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
            <div>Afdelinger og afdelings-alias indlæses… importen kan først startes derefter.</div>
          </Card>
        )}
      </div>

      {importing && (
        <div className="mb-4">
          <Progress value={progress} className="mb-2" />
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground flex-1">
              {progressLabel || `Importerer… ${progress}%`}
            </p>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => importRunner.abort()}
              disabled={importRunner.isAborted()}
            >
              {importRunner.isAborted() ? "Afbryder…" : "STOP import"}
            </Button>
          </div>
        </div>
      )}

      <div className="flex justify-between mt-4">
        <Button variant="outline" onClick={onBack} disabled={importing}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Tilbage
        </Button>
        <Button onClick={onRun} disabled={importing || willImport === 0 || !afdelingerLoaded}>

          {importing ? (
            <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Importerer…</>
          ) : (
            <><Upload className="h-4 w-4 mr-2" /> Start import</>
          )}
        </Button>
      </div>
    </Card>
  );
}

function Trin5Tildeling({
  contactLists,
  sellers,
  chosenList,
  chosenSeller,
  setChosenList,
  setChosenSeller,
  importedCount,
  perRowMatchedCount,
  hasPerRowMapping,
  locationAssignmentCount,
  assigning,
  onBack,
  onAssign,
  onSkip,
}: {
  contactLists: { id: string; name: string }[];
  sellers: { id: string; full_name: string }[];
  chosenList: string;
  chosenSeller: string;
  setChosenList: (v: string) => void;
  setChosenSeller: (v: string) => void;
  importedCount: number;
  perRowMatchedCount: number;
  hasPerRowMapping: boolean;
  locationAssignmentCount: number;
  assigning: boolean;
  onBack: () => void;
  onAssign: () => void;
  onSkip: () => void;
}) {
  const sellerDisabled = hasPerRowMapping && perRowMatchedCount === importedCount;
  return (
    <Card className="p-6">
      <h2 className="font-semibold mb-1">Tildel til kontaktliste og sælger</h2>
      <p className="text-sm text-muted-foreground mb-4">
        {hasPerRowMapping
          ? `${perRowMatchedCount} af ${importedCount} virksomheder har et matchet sælgernummer fra CSV-filen. Vælg evt. en fallback-sælger for de øvrige.`
          : `${importedCount} importerede virksomheder tildeles den valgte kontaktliste og sælger.`}
        {locationAssignmentCount > 0 && (
          <>
            {" "}
            <span className="text-primary">
              📍 {locationAssignmentCount} tildelinger oprettes på specifikke afdelinger.
            </span>
          </>
        )}
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <div>
          <Label className="mb-1.5 block">Kontaktliste</Label>
          <Select value={chosenList} onValueChange={setChosenList}>
            <SelectTrigger><SelectValue placeholder="Vælg liste" /></SelectTrigger>
            <SelectContent>
              {contactLists.length === 0 ? (
                <SelectItem value="__none" disabled>Ingen aktive lister</SelectItem>
              ) : (
                contactLists.map((l) => (
                  <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="mb-1.5 block">
            {hasPerRowMapping ? "Fallback-sælger (valgfri)" : "Sælger"}
          </Label>
          <Select value={chosenSeller} onValueChange={setChosenSeller} disabled={sellerDisabled}>
            <SelectTrigger><SelectValue placeholder={sellerDisabled ? "Fra CSV" : "Vælg sælger"} /></SelectTrigger>
            <SelectContent>
              {sellers.length === 0 ? (
                <SelectItem value="__none" disabled>Ingen sælgere fundet</SelectItem>
              ) : (
                sellers.map((s) => (
                  <SelectItem key={s.id} value={s.id}>{s.full_name}</SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack} disabled={assigning}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Tilbage
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onSkip} disabled={assigning}>
            Spring over
          </Button>
          <Button
            onClick={onAssign}
            disabled={assigning || !chosenList || (!hasPerRowMapping && !chosenSeller)}
          >
            {assigning ? (
              <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Tildeler…</>
            ) : (
              <>Tildel <ArrowRight className="h-4 w-4 ml-2" /></>
            )}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "success" | "warning" | "destructive" | "muted";
}) {
  const toneClass = {
    success: "text-success",
    warning: "text-warning",
    destructive: "text-destructive",
    muted: "text-muted-foreground",
  }[tone];
  return (
    <Card className="p-4">
      <div className={`text-2xl font-semibold ${toneClass}`}>{value}</div>
      <div className="text-xs text-muted-foreground mt-1">{label}</div>
    </Card>
  );
}

function Trin1VismaUpload({ onFile }: { onFile: (f: File) => void }) {
  return (
    <Card className="p-8">
      <div className="text-center">
        <div className="mx-auto h-12 w-12 rounded-full bg-muted flex items-center justify-center mb-4">
          <FileUp className="h-6 w-6 text-muted-foreground" />
        </div>
        <h2 className="font-semibold mb-1">Upload din eksport fra Visma</h2>
        <p className="text-sm text-muted-foreground mb-4">
          Excel-fil (.xlsx/.xls) eller semikolon-separeret CSV fra Visma Debitorliste.
        </p>
        <div className="max-w-sm mx-auto">
          <Input
            type="file"
            accept=".xlsx,.xls,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
            }}
          />
        </div>

      </div>
    </Card>
  );
}

function Trin2VismaConfirm({
  report,
  filters,
  setFilters,
  rowCount,
  headers,
  mapping,
  sampleRows,
  dateFormatInfo,
  onBack,
  onNext,
}: {
  report: { matched: string[]; missing: string[] };
  filters: { excludeInternal: boolean; excludeForeign: boolean; fuldtUdtraek: boolean };
  setFilters: (f: { excludeInternal: boolean; excludeForeign: boolean; fuldtUdtraek: boolean }) => void;
  rowCount: number;
  headers: string[];
  mapping: Partial<Record<SystemField, string>>;
  sampleRows: ParsedRow[];
  dateFormatInfo: DateFormatDetection | null;
  onBack: () => void;
  onNext: () => void;
}) {
  // Bygger forhåndsvisning: hvert systemfelt → den header det blev koblet til
  // → de to første rækkers værdi for den header. Brugeren kan visuelt verificere
  // at fx cvr indeholder et 8-cifret tal, og name indeholder et virksomhedsnavn.
  const mappingRows = SYSTEM_FIELDS.filter((f) => mapping[f.key]).map((f) => {
    const hdr = mapping[f.key]!;
    return {
      field: f.key,
      label: f.label,
      header: hdr,
      sample1: sampleRows[0]?.[hdr] ?? "",
      sample2: sampleRows[1]?.[hdr] ?? "",
    };
  });
  const firmaInHeaders = headers.includes("Firma");
  const firmaSample1 = sampleRows[0]?.["Firma"] ?? "";
  const firmaSample2 = sampleRows[1]?.["Firma"] ?? "";

  // Kritiske felter: skal være mappet OG (for datoer) give en gyldig ISO-dato
  // efter parseDanishDate, ellers lander DB med NULL og kunde-status afledes forkert.
  const CRITICAL: { key: SystemField; label: string; expectedHeader: string }[] = [
    { key: "last_purchase_date", label: "Sidste varekøb → last_purchase_date", expectedHeader: "Sidste Varekøb" },
    { key: "created_in_visma", label: "Oprettet dato → created_in_visma", expectedHeader: "Oprettet dato" },
    { key: "visma_id", label: "Fakt. kunde → visma_id (upsert-nøgle)", expectedHeader: "Fakt. kunde" },
  ];
  const parseDateSample = (raw: string): string =>
    dateFormatInfo
      ? (parseDateWithFormat(raw, dateFormatInfo.format) ?? "")
      : (parseDanishDate(raw) ?? "");
  const criticalChecks = CRITICAL.map((c) => {
    const hdr = mapping[c.key];
    const raw1 = hdr ? (sampleRows[0]?.[hdr] ?? "").trim() : "";
    const raw2 = hdr ? (sampleRows[1]?.[hdr] ?? "").trim() : "";
    const parsed1 = c.key === "visma_id" ? raw1 : raw1 ? parseDateSample(raw1) : "";
    const parsed2 = c.key === "visma_id" ? raw2 : raw2 ? parseDateSample(raw2) : "";
    const ok = !!hdr && !!parsed1;
    return { ...c, hdr, raw1, raw2, parsed1, parsed2, ok };
  });


  return (
    <div className="space-y-4">
      <Card className="p-6 border-2">
        <h2 className="font-semibold mb-3">Feltkontrol — kritiske felter</h2>
        <p className="text-xs text-muted-foreground mb-3">
          Disse felter SKAL være mappet og (for datoer) give en parset ISO-værdi, ellers lander importen med tomme datoer / forkert kunde-status.
        </p>
        <div className="space-y-2">
          {criticalChecks.map((c) => (
            <div
              key={c.key}
              className={`flex items-start gap-3 p-3 rounded border ${
                c.ok ? "bg-success/5 border-success/30" : "bg-destructive/5 border-destructive/40"
              }`}
            >
              <span className="text-lg leading-none mt-0.5">{c.ok ? "✅" : "❌"}</span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">{c.label}</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  Forventet header: <span className="font-mono">{c.expectedHeader}</span> · Fundet:{" "}
                  <span className="font-mono">
                    {c.hdr ?? <span className="text-destructive">MANGLER</span>}
                  </span>
                </div>
                {c.hdr && (
                  <div className="text-xs mt-1 font-mono break-all">
                    <span className="text-muted-foreground">rå:</span> {c.raw1 || "—"}
                    {c.key !== "visma_id" && c.raw1 && (
                      <>
                        {" → "}
                        <span className={c.parsed1 ? "text-success" : "text-destructive"}>
                          {c.parsed1 || "kunne ikke parses"}
                        </span>
                      </>
                    )}
                    {c.raw2 && (
                      <span className="ml-3">
                        <span className="text-muted-foreground">rå2:</span> {c.raw2}
                        {c.key !== "visma_id" && c.parsed2 && (
                          <> → <span className="text-success">{c.parsed2}</span></>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        {dateFormatInfo && (
          <div className="mt-3 text-xs text-muted-foreground">
            Datoformat detekteret:{" "}
            <span className="font-medium text-foreground">
              {dateFormatInfo.format === "us" ? "amerikansk (M/D/Å)" : "dansk (D/M/Å)"}
            </span>
            {" — "}
            {dateFormatInfo.usEvidence + dateFormatInfo.dkEvidence} utvetydige eksempler
            {!dateFormatInfo.confident && (
              <span className="text-destructive"> — ⚠ ikke entydigt, kontrollér manuelt</span>
            )}
          </div>
        )}
      </Card>

      <Card className="p-6">
        <h2 className="font-semibold mb-3">Auto-mapping fra Visma-format</h2>
        <p className="text-sm mb-2">
          <span className="text-success font-medium">✅ {report.matched.length} kolonner</span>{" "}
          auto-matchet fra Visma-format ({rowCount.toLocaleString("da-DK")} rækker)
        </p>
        {report.missing.length > 0 && (
          <p className="text-sm text-muted-foreground">
            ⚠️ {report.missing.length} kolonner ikke fundet i filen: {report.missing.join(", ")}
          </p>
        )}
      </Card>

      <Card className="p-6">
        <h2 className="font-semibold mb-1">Verificér kolonne-mapping</h2>
        <p className="text-xs text-muted-foreground mb-3">
          Tjek at <span className="font-medium">CVR</span> indeholder et 8-cifret tal, og at <span className="font-medium">Navn</span> indeholder virksomhedsnavnet, FØR du importerer.
          Hvis en kolonne er koblet forkert, så ret kolonneoverskrifterne i Excel-filen og upload igen.
        </p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-56">Systemfelt</TableHead>
                <TableHead className="w-56">Kolonne i fil</TableHead>
                <TableHead>Eksempel række 1</TableHead>
                <TableHead>Eksempel række 2</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mappingRows.map((r) => (
                <TableRow key={r.field}>
                  <TableCell className="font-medium">{r.label}</TableCell>
                  <TableCell className="font-mono text-xs">{r.header}</TableCell>
                  <TableCell className="text-xs">{r.sample1 || <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="text-xs">{r.sample2 || <span className="text-muted-foreground">—</span>}</TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-muted/30">
                <TableCell className="font-medium">Firma (filter)</TableCell>
                <TableCell className="font-mono text-xs">
                  {firmaInHeaders ? "Firma" : <span className="text-destructive">MANGLER</span>}
                </TableCell>
                <TableCell className="text-xs">{firmaSample1 || <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="text-xs">{firmaSample2 || <span className="text-muted-foreground">—</span>}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
        {!firmaInHeaders && (
          <p className="text-xs text-destructive mt-3">
            ⚠️ Kolonnen "Firma" findes ikke i filen — uden den vil ALLE rækker blive afvist af firma-filteret.
          </p>
        )}
      </Card>

      <Card className="p-4 border-primary/30 bg-primary/5">
        <p className="text-sm">
          <span className="font-medium">Ufravigeligt filter:</span> kun rækker hvor <span className="font-mono">Firma = "10"</span> (Frellsen Kaffe) importeres. Alle andre firma-koder springes over.
        </p>
      </Card>


      <Card className="p-6">
        <h2 className="font-semibold mb-3">Filtreringsindstillinger</h2>
        <p className="text-xs text-muted-foreground mb-4">
          Slå filtre fra hvis du vil importere alle rækker.
        </p>
        <div className="space-y-3">
          <label className="flex items-start gap-3 text-sm cursor-pointer">
            <Checkbox
              checked={filters.excludeInternal}
              onCheckedChange={(v) => setFilters({ ...filters, excludeInternal: v === true })}
              className="mt-0.5"
            />
            <div>
              <div className="font-medium">Udeluk interne og personalekonti</div>
              <div className="text-xs text-muted-foreground">
                Kundeprisgruppe 1 indeholder "Personale" eller "Interne"
              </div>
            </div>
          </label>
          <label className="flex items-start gap-3 text-sm cursor-pointer">
            <Checkbox
              checked={filters.excludeForeign}
              onCheckedChange={(v) => setFilters({ ...filters, excludeForeign: v === true })}
              className="mt-0.5"
            />
            <div>
              <div className="font-medium">Udeluk udenlandske kunder</div>
              <div className="text-xs text-muted-foreground">
                Landnr. er hverken 1, 45 eller tom. Gælder kun afdeling 11 — afdeling 21 og 22
                importeres uanset landekode.
              </div>
            </div>
          </label>
          <label className="flex items-start gap-3 text-sm cursor-pointer">
            <Checkbox
              checked={filters.fuldtUdtraek}
              onCheckedChange={(v) => setFilters({ ...filters, fuldtUdtraek: v === true })}
              className="mt-0.5"
            />
            <div>
              <div className="font-medium">Filen er et fuldt udtræk</div>
              <div className="text-xs text-muted-foreground">Leveringsnumre i afdelingen, som ikke står i filen, markeres "Ikke i Aktør". Kreditspærrede kunder importeres altid og markeres "Spærret".</div>
            </div>
          </label>
        </div>
      </Card>

      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Tilbage
        </Button>
        <Button onClick={onNext}>
          Forhåndsvis <ArrowRight className="h-4 w-4 ml-2" />
        </Button>
      </div>
    </div>
  );
}
