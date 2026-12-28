import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";
import { SideFaner } from "@/components/side-faner";
import { AftalerTilForlaengelse } from "@/components/forlaengelse/aftaler-til-forlaengelse";
import { startPerioder } from "@/lib/aftale-forlaengelse";
import { AFTALER_FANER, valgtFane } from "@/lib/hovedmenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  FileText,
  FileCheck2,
  FileWarning,
  FileX2,
  Pencil,
  Trash2,
  Loader2,
  Search,
  Building2,
} from "lucide-react";
import { toast } from "sonner";
import { format, parseISO, differenceInDays } from "date-fns";
import { da } from "date-fns/locale";
import {
  listAgreements,
  listVismaGrupper,
  createAgreement,
  updateAgreement,
  deleteAgreement,
  setAgreementType,
  deriveAgreementTypeFromName,
  type AgreementType,
} from "@/lib/agreements.functions";
import { listPricingKp2Groups } from "@/lib/agreement-pricing.functions";
import { hentKamOversigt, saetKam } from "@/lib/kam.functions";
import { gruppeKam, type KamRaekke } from "@/lib/kam";
import { kodeTekst } from "@/lib/aftale-visma";
import { KamVaelger } from "@/components/kam-vaelger";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/aftaler/")({
  validateSearch: (s: Record<string, unknown>): { fane?: string; perioder?: string } => ({
    ...(typeof s["fane"] === "string" && s["fane"] ? { fane: s["fane"] } : {}),
    ...(typeof s["perioder"] === "string" && s["perioder"] ? { perioder: s["perioder"] } : {}),
  }),
  component: AftalerSide,
});

function AftalerSide() {
  const { fane } = Route.useSearch();
  const navigate = Route.useNavigate();
  const aktiv = valgtFane(AFTALER_FANER, fane);
  return (
    <>
      <SideFaner
        label="Aftaler"
        className="max-w-7xl"
        faner={AFTALER_FANER}
        aktiv={aktiv}
        onSkift={(v) => navigate({ to: ".", search: v === "aftaler" ? {} : { fane: v } })}
      />
      {aktiv === "forlaenges" ? <SkalForlaenges /> : <AftalerPage />}
    </>
  );
}

/** Indholdet fra den tidligere side /forlaengelser, med startfiltre fra forsidens links. */
function SkalForlaenges() {
  const auth = useAuth();
  const { afdelingFilter } = useAfdeling();
  const { effectiveUserId } = useViewAs();
  const { perioder } = Route.useSearch();
  const userId = effectiveUserId ?? auth.user?.id;
  const valgte = startPerioder(perioder);
  return (
    <div className="px-3 sm:px-4 md:px-8 py-4 sm:py-6 max-w-5xl mx-auto pb-24 md:pb-8">
      {userId && (
        <AftalerTilForlaengelse
          key={perioder ?? ""}
          userId={userId}
          afdelingNr={afdelingFilter}
          {...(valgte.length ? { startPerioder: valgte } : {})}
        />
      )}
    </div>
  );
}

type Agreement = {
  id: string;
  name: string;
  kp1_code: string | null;
  kp2_code: string | null;
  valid_from: string | null;
  valid_to: string | null;
  is_public_sector: boolean;
  maskiner_folger_hovedaftale: boolean;
  /** false = der er ikke taget stilling til hakket på denne aftale (rækken er oprettet automatisk). */
  maskinudloeb_afgjort?: boolean;
  ansvarlig_id?: string | null;
  governing_party_name: string | null;
  governing_party_company_id: string | null;
  notes: string | null;
  document_path: string | null;
  document_filename: string | null;
  company_count: number;
  active_count?: number;
  aftale_type: AgreementType;
  aftale_type_manuel: boolean;
};

type TypeFilter = "all" | "offentlig" | "erhverv" | "ski";

const TYPE_TABS: { value: TypeFilter; label: string }[] = [
  { value: "all", label: "Alle" },
  { value: "offentlig", label: "Offentlige" },
  { value: "erhverv", label: "Erhverv" },
  { value: "ski", label: "SKI" },
];

const TYPE_LABEL: Record<AgreementType, string> = {
  offentlig: "Offentlig",
  erhverv: "Erhverv",
  ski: "SKI",
  ukendt: "Ukendt",
};

function getStatus(validTo: string | null): {
  color: string;
  label: string;
} {
  if (!validTo) return { color: "bg-muted-foreground/40", label: "Ingen udløb" };
  const days = differenceInDays(parseISO(validTo), new Date());
  if (days < 0) return { color: "bg-destructive", label: "Udløbet" };
  if (days <= 30) return { color: "bg-yellow-500", label: "Udløber snart" };
  return { color: "bg-green-600", label: "Gyldig" };
}

function AftalerPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const isAdmin = auth.role === "admin";
  const listFn = useServerFn(listAgreements);
  const deleteFn = useServerFn(deleteAgreement);
  const listKp2Fn = useServerFn(listPricingKp2Groups);

  type PriceGroup = {
    code: string;
    label: string;
    raw: string;
    count: number;
    fra: string | null;
    til: string | null;
    agreement: { id: string } | null;
  };

  const [rows, setRows] = useState<Agreement[]>([]);
  const [kp2Groups, setKp2Groups] = useState<PriceGroup[]>([]);
  const [kp1Groups, setKp1Groups] = useState<PriceGroup[]>([]);
  const [customerSpecificCount, setCustomerSpecificCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [onlyMissingDoc, setOnlyMissingDoc] = useState(false);
  const [onlyUdenKam, setOnlyUdenKam] = useState(false);
  const vismaFn = useServerFn(listVismaGrupper);
  const kamFn = useServerFn(hentKamOversigt);
  const saetKamFn = useServerFn(saetKam);
  type Antal = { konti: number; aktive: number };
  const [visma, setVisma] = useState<{ navn: Record<"kp1" | "kp2", Record<string, string>>; antal: Record<"kp1" | "kp2", Record<string, Antal>> } | null>(null);
  const [kam, setKam] = useState<{ grupper: KamRaekke[]; navne: Record<string, string> }>({ grupper: [], navne: {} });
  const [gemmerKam, setGemmerKam] = useState<string | null>(null);
  const setTypeFn = useServerFn(setAgreementType);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<Agreement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agreement | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [data, v, k, groups] = await Promise.all([
        listFn() as Promise<Agreement[]>,
        vismaFn(),
        kamFn(),
        listKp2Fn() as Promise<{
          kp2: PriceGroup[];
          kp1: PriceGroup[];
          customerSpecificCount: number;
          generalCount: number;
        }>,
      ]);
      setRows(data);
      setVisma(v);
      setKam(k);
      setKp2Groups(groups.kp2);
      setKp1Groups(groups.kp1);
      setCustomerSpecificCount(groups.customerSpecificCount);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke hente aftaler");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  type Row = {
    kind: "agreement" | "kp2" | "kp1";
    key: string;
    name: string;
    kp_label: string | null;
    count: number;
    aktive: number;
    kam_id: string | null;
    kam_maal: { type: "aftale"; id: string } | { type: "gruppe"; niveau: "kp1" | "kp2"; kode: string };
    fra: string | null;
    til: string | null;
    has_doc: boolean;
    aftale_type: AgreementType;
    aftale_type_manuel: boolean;
    agreement: Agreement | null;
    onOpen: () => void;
  };

  const allRows: Row[] = useMemo(() => {
    const fromAgreements: Row[] = rows.map((a) => ({
      kind: "agreement",
      key: `a:${a.id}`,
      name: a.name,
      kp_label: kodeTekst(a),
      count: a.company_count,
      aktive: a.active_count ?? 0,
      kam_id:
        a.ansvarlig_id ??
        (a.kp2_code && !a.kp1_code ? gruppeKam("kp2", a.kp2_code, [], kam.grupper) : a.kp1_code && !a.kp2_code ? gruppeKam("kp1", a.kp1_code, [], kam.grupper) : null),
      kam_maal: { type: "aftale", id: a.id },
      fra: a.valid_from,
      til: a.valid_to,
      has_doc: !!a.document_path,
      aftale_type: a.aftale_type,
      aftale_type_manuel: a.aftale_type_manuel,
      agreement: a,
      onOpen: () => navigate({ to: "/aftaler/$id", params: { id: a.id } }),
    }));
    const agreementKp2s = new Set(
      rows.map((r) => r.kp2_code?.trim()).filter(Boolean) as string[],
    );
    const agreementKp1s = new Set(
      rows.map((r) => r.kp1_code?.trim()).filter(Boolean) as string[],
    );
    const fromKp2: Row[] = kp2Groups
      .filter((g) => !agreementKp2s.has(g.code))
      .map((g) => ({
        kind: "kp2",
        key: `kp2:${g.code}`,
        name: visma?.navn.kp2[g.code] ?? g.label,
        kp_label: `KP2 ${g.code}`,
        count: visma?.antal.kp2[g.code]?.konti ?? 0,
        aktive: visma?.antal.kp2[g.code]?.aktive ?? 0,
        kam_id: gruppeKam("kp2", g.code, rows, kam.grupper),
        kam_maal: { type: "gruppe", niveau: "kp2", kode: g.code },
        fra: g.fra,
        til: g.til,
        has_doc: false,
        aftale_type: deriveAgreementTypeFromName(visma?.navn.kp2[g.code] ?? g.label),
        aftale_type_manuel: false,
        agreement: null,
        onOpen: () =>
          navigate({ to: "/aftaler/kp2/$code", params: { code: g.code } }),
      }));
    const fromKp1: Row[] = kp1Groups
      .filter((g) => !agreementKp1s.has(g.code))
      .map((g) => ({
        kind: "kp1",
        key: `kp1:${g.code}`,
        name: visma?.navn.kp1[g.code] ?? g.label,
        kp_label: `KP1 ${g.code}`,
        count: visma?.antal.kp1[g.code]?.konti ?? 0,
        aktive: visma?.antal.kp1[g.code]?.aktive ?? 0,
        kam_id: gruppeKam("kp1", g.code, rows, kam.grupper),
        kam_maal: { type: "gruppe", niveau: "kp1", kode: g.code },
        fra: g.fra,
        til: g.til,
        has_doc: false,
        aftale_type: deriveAgreementTypeFromName(visma?.navn.kp1[g.code] ?? g.label),
        aftale_type_manuel: false,
        agreement: null,
        onOpen: () =>
          navigate({ to: "/aftaler/kp1/$code", params: { code: g.code } }),
      }));
    return [...fromAgreements, ...fromKp2, ...fromKp1].sort((a, b) =>
      a.name.localeCompare(b.name, "da", { sensitivity: "base" }),
    );
  }, [rows, kp2Groups, kp1Groups, navigate, visma, kam]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((r) => {
      if (typeFilter !== "all" && r.aftale_type !== typeFilter) return false;
      if (onlyMissingDoc && r.has_doc) return false;
      if (onlyUdenKam && r.kam_id) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        (r.kp_label ?? "").toLowerCase().includes(q)
      );
    });
  }, [allRows, search, typeFilter, onlyMissingDoc, onlyUdenKam]);

  const totalCount = allRows.length;
  const missingDocCount = allRows.filter((r) => !r.has_doc).length;
  const udenKamCount = allRows.filter((r) => !r.kam_id).length;

  // Valg af KAM gemmes straks. Serveren afgør, hvor det gemmes, og opretter aldrig en aftale for det.
  const vaelgKam = async (r: Row, id: string | null) => {
    setGemmerKam(r.key);
    try {
      await saetKamFn({ data: { maal: r.kam_maal, kam_user_id: id } });
      const [data, k] = await Promise.all([listFn() as Promise<Agreement[]>, kamFn()]);
      setRows(data);
      setKam(k);
      toast.success(id ? "KAM er gemt" : "KAM er fjernet");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme KAM");
    } finally {
      setGemmerKam(null);
    }
  };

  const typeCounts = useMemo(() => {
    const base: Record<TypeFilter, number> = {
      all: allRows.length,
      offentlig: 0,
      erhverv: 0,
      ski: 0,
    };
    for (const r of allRows) {
      if (r.aftale_type === "offentlig" || r.aftale_type === "erhverv" || r.aftale_type === "ski") {
        base[r.aftale_type] += 1;
      }
    }
    return base;
  }, [allRows]);

  const groupedByType = useMemo(() => {
    const order: AgreementType[] = ["offentlig", "erhverv", "ski", "ukendt"];
    const groups: { type: AgreementType; rows: Row[] }[] = [];
    for (const t of order) {
      const items = filteredRows.filter((r) => r.aftale_type === t);
      if (items.length) groups.push({ type: t, rows: items });
    }
    return groups;
  }, [filteredRows]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteFn({ data: { id: deleteTarget.id } });
      toast.success("Oplysningerne er fjernet.");
      setDeleteTarget(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke slette");
    }
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <FileText className="h-6 w-6" /> Aftaler
          </h1>
          <p className="text-sm text-muted-foreground">
            {totalCount} prisaftaler fra Visma · {missingDocCount} mangler dokument · {udenKamCount} uden KAM
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mb-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Søg på aftalenavn eller kode"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <Checkbox
            checked={onlyMissingDoc}
            onCheckedChange={(v) => setOnlyMissingDoc(v === true)}
          />
          <FileWarning className="h-4 w-4 text-yellow-600" />
          Mangler dokument
        </label>
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <Checkbox
            checked={onlyUdenKam}
            onCheckedChange={(v) => setOnlyUdenKam(v === true)}
          />
          Uden KAM
        </label>
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {TYPE_TABS.map((t) => (
          <Button
            key={t.value}
            variant={typeFilter === t.value ? "default" : "outline"}
            size="sm"
            onClick={() => setTypeFilter(t.value)}
          >
            {t.label}
            <span className="ml-1.5 text-xs opacity-70">
              {typeCounts[t.value] ?? 0}
            </span>
          </Button>
        ))}
      </div>

      {loading ? (
        <div className="py-12 flex justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : totalCount === 0 ? (
        <Card className="p-10 text-center">
          <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">
            Der er ingen prisaftaler i Visma endnu.
          </p>
        </Card>
      ) : filteredRows.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-8">
          Ingen aftaler matcher filtreringen.
        </p>
      ) : (
        <div className="space-y-6">
          {groupedByType.map((group) => (
            <div key={group.type}>
              <div className="flex items-baseline justify-between mb-2">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {TYPE_LABEL[group.type]}
                </h2>
                <span className="text-xs text-muted-foreground">
                  {group.rows.length}
                </span>
              </div>
              <Card className="overflow-hidden p-0">
                <ul className="divide-y divide-border/60">
                  {group.rows.map((r) => {
                    const status = getStatus(r.til);
                    return (
                      <li
                        key={r.key}
                        role="button"
                        tabIndex={0}
                        onClick={r.onOpen}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") r.onOpen();
                        }}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 hover:bg-muted/50 cursor-pointer text-sm"
                      >
                        {r.has_doc ? (
                          <FileCheck2
                            className="h-4 w-4 text-green-700 shrink-0"
                            aria-label="Aftaledokument uploadet"
                          />
                        ) : (
                          <FileX2
                            className="h-4 w-4 text-yellow-600 shrink-0"
                            aria-label="Mangler aftaledokument"
                          />
                        )}
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${status.color}`}
                          title={status.label}
                          aria-label={status.label}
                        />
                        <span className="flex-1 min-w-[9rem] truncate font-medium">
                          {r.name}
                          {r.aftale_type_manuel && (
                            <span
                              className="ml-1 text-[10px] opacity-50"
                              title="Type sat manuelt"
                            >
                              ·m
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground whitespace-nowrap hidden sm:inline">
                          <strong className="text-foreground">{r.aktive}</strong> aktive / {r.count} virks.
                        </span>
                        <span className="text-xs text-muted-foreground whitespace-nowrap hidden md:inline">
                          {r.fra
                            ? format(parseISO(r.fra), "d/M yy", { locale: da })
                            : "—"}{" "}
                          →{" "}
                          {r.til
                            ? format(parseISO(r.til), "d/M yy", { locale: da })
                            : "∞"}
                        </span>
                        {r.agreement?.maskiner_folger_hovedaftale && (
                          <Badge
                            variant="secondary"
                            className="text-[10px] font-normal text-muted-foreground shrink-0 hidden sm:inline-flex"
                            title="Maskinerne kører videre under hovedaftalen og vises ikke på sælgernes udløbslister."
                          >
                            Ingen kontakt ved maskinudløb
                          </Badge>
                        )}
                        {r.kp_label && (
                          <Badge
                            variant="outline"
                            className="font-mono text-[10px] text-muted-foreground shrink-0"
                          >
                            {r.kp_label}
                          </Badge>
                        )}
                        {(isAdmin || r.kam_id) && (
                          <div
                            className="flex items-center gap-1 shrink-0 max-sm:w-full max-sm:justify-end"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            <KamVaelger
                              vaerdi={r.kam_id}
                              navn={r.kam_id ? (kam.navne[r.kam_id] ?? null) : null}
                              kanRette={isAdmin}
                              optaget={gemmerKam === r.key}
                              label={`KAM for ${r.name}`}
                              onVaelg={(id) => void vaelgKam(r, id)}
                            />
                            {isAdmin && r.agreement && (<>
                            <Select
                              value={r.aftale_type}
                              onValueChange={async (v) => {
                                try {
                                  await setTypeFn({
                                    data: {
                                      id: r.agreement!.id,
                                      aftale_type: v as AgreementType,
                                    },
                                  });
                                  toast.success("Type opdateret");
                                  await load();
                                } catch (e) {
                                  toast.error(
                                    e instanceof Error
                                      ? e.message
                                      : "Kunne ikke opdatere",
                                  );
                                }
                              }}
                            >
                              <SelectTrigger className="h-7 w-[110px] text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {(Object.keys(TYPE_LABEL) as AgreementType[]).map(
                                  (t) => (
                                    <SelectItem
                                      key={t}
                                      value={t}
                                      className="text-xs"
                                    >
                                      {TYPE_LABEL[t]}
                                    </SelectItem>
                                  ),
                                )}
                              </SelectContent>
                            </Select>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditing(r.agreement);
                                setEditOpen(true);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteTarget(r.agreement);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                            </>)}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </div>
          ))}
        </div>
      )}

      {customerSpecificCount > 0 && typeFilter === "all" && !search.trim() && !onlyMissingDoc && !onlyUdenKam && (
        <div className="mt-8">
          <Card className="p-4 flex items-center gap-3 bg-muted/30">
            <Building2 className="h-5 w-5 text-muted-foreground shrink-0" />
            <div className="flex-1 text-sm">
              <strong>{customerSpecificCount}</strong> kunder har egne pris-aftaler
              (kundespecifikke prismatrix-linjer).{" "}
              <span className="text-muted-foreground">
                Vises på det enkelte virksomhedskort, ikke som selvstændig aftale.
              </span>
            </div>
            <Link
              to="/virksomheder"
              className="text-sm underline whitespace-nowrap"
            >
              Søg virksomhed →
            </Link>
          </Card>
        </div>
      )}


      <EditDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        agreement={editing}
        onSaved={load}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Fjern oplysningerne?</AlertDialogTitle>
            <AlertDialogDescription>
              CRM'ets oplysninger på "{deleteTarget?.name}" fjernes: dokument, gyldighed, noter, KAM og hakket om maskinudløb.
              Aftalen står fortsat på listen, fordi den kommer fra Visma.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annullér</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Fjern</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function EditDialog({
  open,
  onOpenChange,
  agreement,
  initialValues,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  agreement: Agreement | null;
  initialValues?: Partial<Agreement>;
  onSaved: (result?: { id?: string }) => void | Promise<void>;
}) {
  const createFn = useServerFn(createAgreement);
  const updateFn = useServerFn(updateAgreement);

  const navn = agreement?.name ?? initialValues?.name ?? "";
  const koder = { kp1_code: agreement?.kp1_code ?? initialValues?.kp1_code ?? null, kp2_code: agreement?.kp2_code ?? initialValues?.kp2_code ?? null };
  const [validFrom, setValidFrom] = useState("");
  const [validTo, setValidTo] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [maskinerFolger, setMaskinerFolger] = useState(false);
  // Har administratoren taget stilling til hakket? Hvis ikke, sendes det ikke med, og udløbslisterne ændres ikke.
  const [hakAfgjort, setHakAfgjort] = useState(true);
  const [ansvarligId, setAnsvarligId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (agreement) {
      setValidFrom(agreement.valid_from ?? "");
      setValidTo(agreement.valid_to ?? "");
      setIsPublic(agreement.is_public_sector);
      setMaskinerFolger(agreement.maskiner_folger_hovedaftale ?? false);
      setHakAfgjort(agreement.maskinudloeb_afgjort !== false);
      setAnsvarligId(agreement.ansvarlig_id ?? null);
      setNotes(agreement.notes ?? "");
    } else {
      setValidFrom(initialValues?.valid_from ?? "");
      setValidTo(initialValues?.valid_to ?? "");
      setIsPublic(initialValues?.is_public_sector ?? false);
      setMaskinerFolger(false);
      setHakAfgjort(false);
      setAnsvarligId(initialValues?.ansvarlig_id ?? null);
      setNotes(initialValues?.notes ?? "");
    }
  }, [open, agreement, initialValues]);

  const submit = async () => {
    setBusy(true);
    // Navn og KP-koder kommer fra Visma og kan ikke rettes her.
    const payload = {
      name: navn.trim() || undefined,
      kp1_code: koder.kp1_code,
      kp2_code: koder.kp2_code,
      valid_from: validFrom || null,
      valid_to: validTo || null,
      is_public_sector: isPublic,
      maskiner_folger_hovedaftale: hakAfgjort ? maskinerFolger : undefined,
      ansvarlig_id: ansvarligId,
      notes: notes.trim() || null,
    };
    try {
      if (agreement) {
        await updateFn({ data: { id: agreement.id, ...payload } });
        toast.success("Aftalen er opdateret.");
      } else {
        const result = await createFn({ data: payload }) as { id: string };
        toast.success("Aftalen er opdateret.");
        onOpenChange(false);
        await onSaved(result);
        return;
      }
      onOpenChange(false);
      await onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Rediger aftale</DialogTitle>
          <DialogDescription>
            Aftaledokument uploades på selve aftalesiden.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded-md border bg-muted/30 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Aftale i Visma</div>
            <div className="font-medium text-sm">
              {navn}
              {kodeTekst(koder) && <span className="ml-2 font-mono text-xs text-muted-foreground">{kodeTekst(koder)}</span>}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Gyldig fra</Label>
              <Input
                type="date"
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
              />
            </div>
            <div>
              <Label>Gyldig til</Label>
              <Input
                type="date"
                value={validTo}
                onChange={(e) => setValidTo(e.target.value)}
              />
            </div>
          </div>
          <div className="flex items-start gap-2 pt-1">
            <Checkbox
              id="maskiner-folger-hovedaftale"
              checked={hakAfgjort && maskinerFolger}
              onCheckedChange={(c) => {
                setHakAfgjort(true);
                setMaskinerFolger(c === true);
              }}
            />
            <div className="space-y-1">
              <Label
                htmlFor="maskiner-folger-hovedaftale"
                className="cursor-pointer"
              >
                Kontakt ikke kunden ved maskinudløb
              </Label>
              <p className="text-xs text-muted-foreground">
                Maskinerne kører videre under hovedaftalen og vises ikke på
                sælgernes udløbslister.
              </p>
              {!hakAfgjort && (
                <p className="text-xs text-muted-foreground" data-testid="hak-ikke-afgjort">
                  Der er ikke taget stilling på denne aftale: kunderne følger deres øvrige aftale.{" "}
                  <button type="button" className="underline" onClick={() => { setHakAfgjort(true); setMaskinerFolger(false); }}>
                    Kontakt kunderne som normalt
                  </button>
                </p>
              )}
            </div>
          </div>
          <div>
            <Label className="mb-1.5 block">KAM</Label>
            <KamVaelger vaerdi={ansvarligId} kanRette onVaelg={setAnsvarligId} className="h-9 w-full text-sm" />
          </div>
          <div className="flex items-start gap-2 pt-1">
            <Checkbox
              id="is-public"
              checked={isPublic}
              onCheckedChange={(c) => setIsPublic(c === true)}
            />
            <div className="space-y-1">
              <Label htmlFor="is-public" className="cursor-pointer">
                Offentlig aftale
              </Label>
              {isPublic && (
                <p className="text-xs text-yellow-700 dark:text-yellow-400 flex items-start gap-1">
                  <FileWarning className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                  Kunder på denne aftale kan kun bestille varer inkluderet i
                  aftalen.
                </p>
              )}
            </div>
          </div>
          <div>
            <Label>Noter</Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              maxLength={5000}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Annullér
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Gem
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
