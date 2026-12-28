export type CompanyRow = {
  id: string;
  name: string;
  visma_enhed?: string | null;
  cvr: string | null;
  address: string | null;
  city: string | null;
  zip: string | null;
  municipality: string | null;
  customer_type: string;
  sources: string[] | null;
  customer_segment_1?: string | null;
  customer_segment_2: string | null;
  customer_segment_3?: string | null;
  afdeling_nr?: number | null;

  last_purchase_date: string | null;
  last_sales_date: string | null;
  last_consumable_sales_date: string | null;
  has_active_equipment: boolean | null;
  employees: number | null;
  is_public: boolean | null;
  binding_status: string | null;
  customer_category: string | null;
  visma_id?: string | null;
  visma_delivery_id?: string | null;
  afloest_af_company_id?: string | null;
};

export type AssignmentRow = { company_id: string; assigned_to: string | null };

export type LocationLite = {
  city: string | null;
  address: string | null;
  zip: string | null;
  visma_delivery_no: string | null;
  saelger_user_id?: string | null;
  /** Koblede CVR P-numre og P-enhedsnavne — så lokationen kan søges frem på dem. */
  p_numre?: string[];
  penhed_navne?: string[];
};

export type EquipmentSummary = {
  hasLeased: boolean;
  hasFreeLoan: boolean;
  hasService: boolean;
  hasAny: boolean;
  machineTypes: string[];
};

export type Seller = { id: string; full_name: string };

export type FilterState = {
  customerTypes: string[];
  sources: string[];
  assignment: "all" | "unassigned" | "assigned" | "specific";
  assignedToUserId: string;
  machines: string[];
  machineTypeQuery: string;
  city: string;
  municipality: string;
  zipFrom: string;
  zipTo: string;
  lastPurchase: string[];
  employeeRanges: string[];
  binding: "all" | "udbud" | "offentlig_aftale" | "andre";
  visAfloeste: boolean;
  /** "alle" | "mine" | "ikke_tildelt" | <bruger-id> */
  saelger: string;
  /** Matcher by, kommune og postnummer */
  omraade: string;
  /** Kun virksomheder på en aktiv ringeliste (ikke ringet / ring igen) */
  paaRingeliste: boolean;
};

export const DEFAULT_FILTERS: FilterState = {
  customerTypes: [],
  sources: [],
  assignment: "all",
  assignedToUserId: "",
  machines: [],
  machineTypeQuery: "",
  city: "",
  municipality: "",
  zipFrom: "",
  zipTo: "",
  lastPurchase: [],
  employeeRanges: [],
  binding: "all",
  visAfloeste: false,
  saelger: "alle",
  omraade: "",
  paaRingeliste: false,
};

export function normalizeFilterConfig(input: any): FilterState {
  const cfg = { ...(input ?? {}) };
  // Bagudkompat: gammelt felt machineStatus → nyt machines
  if (Array.isArray(cfg.machineStatus) && !cfg.machines) {
    cfg.machines = cfg.machineStatus.filter((v: string) =>
      ["leased", "none"].includes(v),
    );
    delete cfg.machineStatus;
  }
  return { ...DEFAULT_FILTERS, ...cfg };
}

export function isFilterActive(f: FilterState): boolean {
  return (
    f.customerTypes.length > 0 ||
    f.sources.length > 0 ||
    f.assignment !== "all" ||
    f.machines.length > 0 ||
    f.machineTypeQuery.trim() !== "" ||
    f.city.trim() !== "" ||
    f.municipality !== "" ||
    f.zipFrom !== "" ||
    f.zipTo !== "" ||
    f.lastPurchase.length > 0 ||
    f.employeeRanges.length > 0 ||
    f.binding !== "all" ||
    f.visAfloeste ||
    f.saelger !== "alle" ||
    f.omraade.trim() !== "" ||
    f.paaRingeliste
  );
}
