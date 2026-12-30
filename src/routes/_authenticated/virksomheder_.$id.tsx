import { useQueryClient } from "@tanstack/react-query";
import { opfriskSoegegrundlag } from "@/components/company-filter/soegegrundlag-query";
import { gemSenestAabnet } from "@/lib/senest-aabnet";
import { useViewAs, useEffektivRolle } from "@/contexts/view-as-context";
import { KundeVaerdiLinje } from "@/components/sales/kunde-vaerdi";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CustomerStatusBadge } from "@/components/customer-status-info";
import { RingelisteBadge } from "@/components/ringeliste-badge";
import { hentRingelisteMap, udledRingelisteMaerke, type RingelisteInfo } from "@/lib/ringeliste-maerke";
import { MentionTextarea, NoteWithMentions } from "@/components/mention-textarea";
import {
  fetchMentionableUsers,
  createMentionNotifications,
  type MentionableUser,
} from "@/lib/mentions";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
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
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import {
  getCompanyDeletionStats,
  adminDeleteCompany,
} from "@/lib/admin-companies.functions";
import { getAgreementByKp1 } from "@/lib/agreements.functions";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  ArrowLeft,
  Building2,
  Phone,
  PhoneCall,
  Mail,
  Globe,
  MapPin,
  User,
  CalendarIcon,
  PlusCircle,
  FileText,
  ClipboardList,
  Trash2,
  AlertTriangle,
  ChevronRight,
  MoreHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { format, addDays } from "date-fns";
import { TilbudSektion } from "@/components/tilbud-sektion";
import { TilbudSendTil } from "@/components/tilbud-send-til";
import { beregnAarsvaerdi } from "@/lib/tilbud-vaerdi";
import { da } from "date-fns/locale";
import { cn } from "@/lib/utils";
import type { Database } from "@/integrations/supabase/types";
import { SourceBadges } from "@/components/source-badges";
import { AfdelingBadge } from "@/components/afdeling-badge";
import { KamMaerker, KamTopMaerke, VirksomhedKamVaelger } from "@/components/kam-maerker";
import { gruppeNavn } from "@/lib/aftale-visma";
import { CustomerCategoryBadge } from "@/components/customer-category-badge";
import { paenBy } from "@/components/virksomhed-liste";
import { LokationerSektion, type Location, type LocationContact } from "@/components/lokationer-sektion";
import { CompanySalesTab } from "@/components/sales/company-sales-tab";
import { CompanyUdviklingTab } from "@/components/sales/company-udvikling-tab";
import { DokumenterSektion } from "@/components/dokumenter-sektion";
import { KonkurrentaftaleSektion } from "@/components/konkurrentaftale-sektion";
import { DetVedVi } from "@/components/det-ved-vi";
import { BesoegtKnap } from "@/components/besoegt-knap";
import { KundeStop } from "@/components/kunde-stop";
import { KatalogKnap } from "@/components/katalog-knap";
import { KundeRytmeLinje } from "@/components/kunde-rytme-linje";
import { CompanyPricingSummary } from "@/components/company-pricing-summary";
import { KontaktpersonerSektion, type ContactRow } from "@/components/kontaktpersoner-sektion";
import { SoesterselskaberSektion } from "@/components/soesterselskaber-sektion";
import { KoncernSektion } from "@/components/koncern-sektion";
import { ForsyningsRelationerSektion } from "@/components/forsynings-relationer-sektion";
import { EfterfoelgerSektion, efterfoelgerQuery } from "@/components/efterfoelger-sektion";
import { RegistrerAktivitetDialogV2 } from "@/components/registrer-aktivitet-dialog-v2";
import { AiBriefingSektion, useCompanyBriefing } from "@/components/ai-briefing-sektion";
import { KundeSalgstal } from "@/components/sales/kunde-salgstal";
import { SammeCvrLink, HeleCvrLinje, useCvrEnhed, cvrGrupperQuery, cvrNorm } from "@/components/cvr-gruppe";
import { SaelgereLinje, DineLokationer } from "@/components/saelgere-linje";
import { adresseValg, lokAdresse, gyldigAktivitetsTid, tilLokalInput, MAKS_DAGE_TILBAGE } from "@/lib/adresse-grupper";
import { SortimentKort } from "@/components/sortiment-kort";
import { SkrivMailDialog } from "@/components/skriv-mail-dialog";

import { getActivityType, labelFor } from "@/lib/activity-types";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Target } from "lucide-react";
import { UdstyrBoks } from "@/components/udstyr/maskiner-service";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";



type ActivityType = Database["public"]["Enums"]["activity_type"];
type AssignmentStatus = Database["public"]["Enums"]["assignment_status"];

export const Route = createFileRoute("/_authenticated/virksomheder_/$id")({
  component: VirksomhedsKort,
  head: () => ({ meta: [
    { title: "Kundekort | Frellsen CRM" },
    { name: "description", content: "Kundeoplysninger, afdelinger, P-enheder og aktiviteter i Frellsen CRM." },
    { property: "og:title", content: "Kundekort | Frellsen CRM" },
    { property: "og:description", content: "Kundeoplysninger og afdelinger i Frellsen CRM." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

const customerTypeLabel: Record<string, string> = {
  nyt_emne: "Nyt emne",
  aktiv_kunde: "Aktiv kunde",
  sovende_kunde: "Sovende kunde",
  servicekunde: "Servicekunde",
  tidligere_kunde: "Tidligere kunde",
};
const customerTypeVariant: Record<string, "default" | "secondary" | "outline"> = {
  nyt_emne: "outline",
  aktiv_kunde: "default",
  sovende_kunde: "secondary",
  servicekunde: "secondary",
  tidligere_kunde: "secondary",
};

const activityTypes: { value: ActivityType; label: string }[] = [
  { value: "telefonopkald" as ActivityType, label: "Telefonopkald" },
  { value: "besøg", label: "Besøg" },
  { value: "email", label: "Email" },
  { value: "tilbud_sendt", label: "Tilbud sendt" },
  { value: "møde", label: "Møde" },
  { value: "ikke_truffet" as ActivityType, label: "Ikke truffet" },
  { value: "opfølgning_aftalt" as ActivityType, label: "Opfølgning aftalt" },
  { value: "andet" as ActivityType, label: "Andet" },
];



type Company = Database["public"]["Tables"]["companies"]["Row"];
type Contact = Database["public"]["Tables"]["contacts"]["Row"];
type Activity = Database["public"]["Tables"]["activities"]["Row"];
type Assignment = Database["public"]["Tables"]["contact_list_assignments"]["Row"];
type Opportunity = Database["public"]["Tables"]["sales_opportunities"]["Row"];

type TabKey = "oversigt" | "aktivitet" | "salg" | "udvikling" | "lokationer" | "relationer" | "aftaler" | "stamdata";


const firstFilled = (...values: Array<string | null | undefined>) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
};

function VirksomhedsKort() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  // Knapper og faner vises ud fra den valgte sælgers rolle under "Se som".
  const role = useEffektivRolle();
  // Under "Se som sælger" vises egne lokationer for den sælger, man ser som.
  const visUserId = useViewAs().effectiveUserId ?? user?.id ?? null;
  const isAdmin = role === "admin";
  const canWriteDocs = role === "admin" || role === "salgssupport";
  const [company, setCompany] = useState<Company | null>(null);
  const cvrEnhedQ = useCvrEnhed(company?.cvr);
  const cvrGrupperQ = useQuery({ ...cvrGrupperQuery, enabled: !!cvrNorm(company?.cvr) });
  const efterfoelgerQ = useQuery({ ...efterfoelgerQuery(id), enabled: !!id });
  // Afløst debitorpost (Visma-post erstattet af en nyere) → banner + skjulte signaler.
  const [afloestAf, setAfloestAf] = useState<{
    id: string;
    name: string;
    visma_id: string | null;
  } | null>(null);
  const skjulSignaler = !!afloestAf || !!efterfoelgerQ.data?.harAktivEfterfoelger;
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [ringelisteInfo, setRingelisteInfo] = useState<RingelisteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [locations, setLocations] = useState<Location[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [docCount, setDocCount] = useState(0);
  const [assignedSellerName, setAssignedSellerName] = useState<string | null>(null);
  const [sellers, setSellers] = useState<Array<{ id: string; full_name: string }>>([]);
  const [savingAssignee, setSavingAssignee] = useState(false);
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const [locationReloadKey, setLocationReloadKey] = useState(0);
  const [activityOpen, setActivityOpen] = useState(false);
  const briefingState = useCompanyBriefing(id);
  const [presetLocationId, setPresetLocationId] = useState<string | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [opportunityOpen, setOpportunityOpen] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [tilbudReload, setTilbudReload] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const [tab, setTab] = useState<TabKey>("oversigt");
  const [vismaExpanded, setVismaExpanded] = useState(() => {
    try {
      return localStorage.getItem("visma_data_expanded") === "true";
    } catch {
      return false;
    }
  });
  const toggleVisma = () => {
    const next = !vismaExpanded;
    setVismaExpanded(next);
    try {
      localStorage.setItem("visma_data_expanded", String(next));
    } catch {}
  };

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteStats, setDeleteStats] = useState<{
    activities: number;
    opportunities: number;
    quotes: number;
    assignments: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fetchDeleteStats = useServerFn(getCompanyDeletionStats);
  const deleteCompanyFn = useServerFn(adminDeleteCompany);
  const qc = useQueryClient();

  async function openDeleteDialog() {
    setDeleteStats(null);
    setDeleteOpen(true);
    try {
      const stats = await fetchDeleteStats({ data: { company_id: id } });
      setDeleteStats(stats);
    } catch (e: any) {
      toast.error("Kunne ikke hente statistik: " + e.message);
    }
  }

  async function confirmDelete() {
    setDeleting(true);
    try {
      await deleteCompanyFn({ data: { company_id: id } });
      void opfriskSoegegrundlag(qc);
      toast.success("Virksomhed slettet");
      setDeleteOpen(false);
      navigate({ to: "/virksomheder" });
    } catch (e: any) {
      toast.error("Sletning fejlede: " + e.message);
    } finally {
      setDeleting(false);
    }
  }

  // Ringeliste-mærkat: nyeste kontaktliste-tildeling for denne virksomhed
  useEffect(() => {
    let cancelled = false;
    hentRingelisteMap(supabase, [id])
      .then((m) => !cancelled && setRingelisteInfo(m.get(id) ?? null))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id]);

  const load = useCallback(async (stille?: unknown) => {
    // Stille genindlæsning (fx efter "Besøgt") må ikke skjule siden.
    if (stille !== true) setLoading(true);
    const [
      { data: c },
      { data: ct },
      { data: a },
      { data: asg },
      { data: locs },
      { data: opps },
      { count: dcount },
    ] = await Promise.all([
      supabase.from("companies").select("*").eq("id", id).maybeSingle(),
      supabase.from("contacts").select("*").eq("company_id", id).order("is_primary", { ascending: false }),
      supabase.from("activities").select("*, contact_list_assignments(contact_lists(name)), katalog_udsendelser(titel, aabnet_at, created_at)").eq("company_id", id).order("udfoert_at" as any, { ascending: false }),
      supabase.from("contact_list_assignments").select("*").eq("company_id", id),
      (supabase as any)
        .from("locations")
        .select("*")
        .eq("company_id", id)
        .order("is_primary", { ascending: false })
        .order("city", { ascending: true }),
      supabase
        .from("sales_opportunities")
        .select("*")
        .eq("company_id", id)
        .not("status_v2" as never, "in", "(vundet,tabt)")
        .order("created_at", { ascending: false }),
      supabase
        .from("company_documents")
        .select("id", { count: "exact", head: true })
        .eq("company_id", id),
    ]);
    setCompany(c ?? null);
    if (c) gemSenestAabnet(user?.id, { id: (c as any).id, name: (c as any).name, city: (c as any).city ?? null });
    // Spring P-enhedssynk-køen over for dette CVR (fire-and-forget, blokerer ikke visningen)
    const cvr8 = (c as any)?.cvr as string | null | undefined;
    if (cvr8 && /^\d{8}$/.test(cvr8)) {
      void (supabase.rpc as any)("penhed_sync_prioriter", { _cvr: cvr8 }).then(() => {}, () => {});
    }
    setContacts(ct ?? []);
    setActivities(a ?? []);
    setAssignments(asg ?? []);
    setLocations(((locs ?? []) as Location[]));
    setOpportunities((opps ?? []) as Opportunity[]);
    setDocCount(dcount ?? 0);

    const afloestId = (c as any)?.afloest_af_company_id ?? null;
    if (afloestId) {
      const { data: sup } = await supabase
        .from("companies")
        .select("id, name, visma_id")
        .eq("id", afloestId)
        .maybeSingle();
      setAfloestAf((sup as any) ?? null);
    } else {
      setAfloestAf(null);
    }

    // Hent navne på aktivitetsskrivere
    const creatorIds = Array.from(
      new Set((a ?? []).map((x: any) => x.created_by).filter(Boolean)),
    ) as string[];
    if (creatorIds.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, full_name")
        .in("id", creatorIds);
      const map: Record<string, string> = {};
      (profs ?? []).forEach((p: any) => {
        map[p.id] = p.full_name || "Ukendt bruger";
      });
      setUserNames(map);
    } else {
      setUserNames({});
    }

    // Hent navnet på den tildelte sælger (companies.assigned_to)
    const assignedId = (c as any)?.assigned_to as string | null | undefined;
    if (assignedId) {
      const { data: prof } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", assignedId)
        .maybeSingle();
      setAssignedSellerName(prof?.full_name ?? "Ukendt sælger");
    } else {
      setAssignedSellerName(null);
    }
    setLoading(false);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // Load sellers list (admin only) for reassignment
  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      const { data: roles } = await supabase
        .from("user_roles")
        .select("user_id")
        .in("role", ["saelger", "admin"] as any);
      const ids = Array.from(new Set((roles ?? []).map((r: any) => r.user_id)));
      if (ids.length === 0) { setSellers([]); return; }
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, full_name")
        .in("id", ids);
      const list = (profs ?? [])
        .map((p: any) => ({ id: p.id as string, full_name: (p.full_name as string) || "Uden navn" }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name, "da"));
      setSellers(list);
    })();
  }, [isAdmin]);

  async function reassignSeller(newId: string | null) {
    setSavingAssignee(true);
    const { error } = await supabase
      .from("companies")
      .update({ assigned_to: newId } as any)
      .eq("id", id);
    setSavingAssignee(false);
    if (error) { toast.error("Kunne ikke tildele: " + error.message); return; }
    void opfriskSoegegrundlag(qc);
    toast.success("Tildeling opdateret");
    await load();
  }


  // Sync tab with URL hash on mount
  const [initialOpenLocationId, setInitialOpenLocationId] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash.replace("#", "");
    if (["oversigt", "aktivitet", "lokationer", "relationer", "aftaler"].includes(hash)) {
      setTab(hash as TabKey);
    } else if (hash.startsWith("location-")) {
      setTab("lokationer");
      setInitialOpenLocationId(hash.slice("location-".length));
    }
  }, []);




  // Scroll to a specific activity if URL has #activity-<id>
  useEffect(() => {
    if (loading) return;
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    if (!hash.startsWith("#activity-")) return;
    const id = hash.slice(1);
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("ring-2", "ring-primary", "rounded");
        setTimeout(
          () => el.classList.remove("ring-2", "ring-primary", "rounded"),
          2500,
        );
      }
    });
  }, [loading, activities.length]);

  if (loading) {
    return <div className="p-8 text-sm text-muted-foreground">Indlæser…</div>;
  }
  if (!company) {
    return (
      <div className="p-8">
        <p className="text-sm text-muted-foreground mb-4">Virksomhed ikke fundet eller ingen adgang.</p>
        <Button variant="outline" onClick={() => navigate({ to: "/virksomheder" })}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Tilbage
        </Button>
      </div>
    );
  }

  const primaryContact = contacts.find((c) => c.is_primary) ?? contacts[0];
  const primaryLocation = locations.find((l) => l.is_primary) ?? locations[0];
  const phone = firstFilled(primaryContact?.phone, company.phone);
  const mapAddress = [firstFilled(primaryLocation?.address, company.address), firstFilled(primaryLocation?.zip, company.zip), firstFilled(primaryLocation?.city, company.city)].filter(Boolean).join(", ");
  const showLocations = () => {
    setTab("lokationer");
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("company-locations")?.scrollIntoView({ block: "start", behavior: "instant" })));
  };
  const stamdata = <Card className="p-5 h-fit min-w-0">
          <div className="flex items-start justify-between mb-3">
            <div className="bg-muted rounded-md p-2">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="flex flex-col items-end gap-1 min-w-0">
              <div className="flex flex-wrap items-center justify-end gap-1">
                <CustomerStatusBadge
                  type={company.customer_type}
                  variant={(customerTypeVariant[company.customer_type] as any) ?? "outline"}
                />
                <KamTopMaerke companyId={company.id} segment3={(company as any).customer_segment_3} />
              </div>
              <RingelisteBadge info={ringelisteInfo} />
            </div>
            {(company as any).kreditspaerret && <Badge variant="destructive">Spærret</Badge>}

          </div>
          <div className="flex items-start justify-between gap-2 mb-1">
            <h1 className="hidden md:block text-xl font-semibold leading-tight">
              {company.name}
              {(company as any).visma_enhed && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  · {(company as any).visma_enhed}
                </span>
              )}
            </h1>
          </div>
          <SammeCvrLink cvr={company.cvr} companyId={company.id} />
          <SourceBadges sources={(company as any).sources} />
          <div className="flex flex-wrap gap-1.5 mt-2">
            <AfdelingBadge afdelingNr={(company as any).afdeling_nr} />
            <KamMaerker companyId={company.id} segment1={(company as any).customer_segment_1} segment2={(company as any).customer_segment_2} segment3={(company as any).customer_segment_3} />
            <CustomerCategoryBadge category={(company as any).customer_category} />
          </div>
          <KundeRytmeLinje companyId={company.id} className="mt-2" />
          {company.cvr ? (
            <div className="mb-4" />
          ) : ((company as any).binding_status === "offentlig_aftale") ? (
            <div className="mt-2 mb-4 space-y-1 text-xs text-muted-foreground">
              {(company as any).ean_number && <div>EAN {(company as any).ean_number}</div>}
              {(company as any).parent_cvr && (
                <div>Overordnet organisation · CVR {(company as any).parent_cvr}</div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 mt-2 mb-4">
              <Badge variant="outline" className="bg-warning/10 text-warning border-warning/40">
                {(company as any).ean_number ? "Ingen CVR (EAN registreret)" : "Mangler CVR"}
              </Badge>
              {!(company as any).ean_number && (
                <AddCvrInline companyId={company.id} onAdded={(v) => setCompany({ ...company, cvr: v })} />
              )}
            </div>
          )}

          <DineLokationer locations={locations as any} userId={visUserId} hovedkontoSaelger={(company as any).assigned_to ?? null} />
          {/* Tildelt sælger — fremhævet */}
          <div className="mb-4 rounded-md border bg-muted/40 px-3 py-2 flex items-center gap-2">
            <User className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground leading-none">
                Tildelt sælger
              </div>
              {isAdmin ? (
                <div className="mt-1">
                  <Select
                    value={(company as any).assigned_to ?? "__none"}
                    onValueChange={(v) => reassignSeller(v === "__none" ? null : v)}
                    disabled={savingAssignee}
                  >
                    <SelectTrigger className="h-11 md:h-8 text-sm">
                      <SelectValue placeholder="Vælg sælger" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">Ikke tildelt</SelectItem>
                      {sellers.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.full_name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="text-sm font-medium truncate mt-0.5">
                  {assignedSellerName ?? (
                    <span className="text-muted-foreground italic font-normal">
                      Ikke tildelt
                    </span>
                  )}
                </div>
              )}
              <SaelgereLinje locations={locations as any} hovedkontoSaelger={(company as any).assigned_to ?? null} hovedkontoNavn={assignedSellerName} />
            </div>
          </div>
          {isAdmin && (
            <div className="mb-4 rounded-md border bg-muted/40 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground leading-none mb-1">KAM på virksomheden</div>
              <VirksomhedKamVaelger companyId={company.id} />
            </div>
          )}



          <div className="space-y-3 text-sm">
            {(() => {
              const primary = locations.find((l) => l.is_primary) ?? locations[0];
              const addr = firstFilled(primary?.address, company.address);
              const zip = firstFilled(primary?.zip, company.zip);
              const city = firstFilled(primary?.city, company.city);
              // Kommune kommer fra CVR-hovedadressen — vis den kun, når kontoens postnr. er det samme.
              const e = cvrEnhedQ.data;
              const kommune = e?.kommune && e.postnr && String(zip ?? "").trim() === e.postnr ? e.kommune : null;
              if (!addr && !zip && !city) return null;
              return (
                <Row icon={<MapPin className="h-4 w-4" />}>
                  {addr && <div>{addr}</div>}
                  <div className="text-muted-foreground">
                    {[zip, city].filter(Boolean).join(" ")}
                  </div>
                  {firstFilled(company.visma_enhed) && <div className="md:hidden text-xs text-muted-foreground break-words">{company.visma_enhed}</div>}
                  {kommune && (
                    <div className="text-xs text-muted-foreground">
                      {`${paenBy(kommune.replace(/\s+kommune$/i, "").toUpperCase())} Kommune`}
                    </div>
                  )}
                </Row>
              );
            })()}
            {company.phone && (
              <Row icon={<Phone className="h-4 w-4" />}>
                <a href={`tel:${company.phone}`} className="hover:underline">{company.phone}</a>
              </Row>
            )}
            {company.email && (
              <Row icon={<Mail className="h-4 w-4" />}>
                <a href={`mailto:${company.email}`} className="hover:underline break-all">{company.email}</a>
              </Row>
            )}
            {company.website && (
              <Row icon={<Globe className="h-4 w-4" />}>
                <a href={company.website.startsWith("http") ? company.website : `https://${company.website}`} target="_blank" rel="noreferrer" className="hover:underline break-all">
                  {company.website}
                </a>
              </Row>
            )}
          </div>

          <div className="border-t mt-4 pt-4 space-y-2 text-sm">
            {(() => {
              const e = cvrEnhedQ.data;
              const hele = (cvrGrupperQ.data?.get(cvrNorm(company.cvr) ?? "")?.antal_konti ?? 1) > 1 ? " (hele CVR)" : "";
              const branche = e?.fundet ? e.branchetekst : (company as any).main_branch_text;
              const kode = e?.fundet ? e.branchekode : (company as any).main_branch_code;
              const ansatte = e?.fundet ? e.ansatte : company.employees;
              return (
                <>
                  {e?.cvr_navn && <KV label="CVR-navn" value={e.cvr_navn} />}
                  {branche ? (
                    <KV label="Branche" value={branche + hele} />
                  ) : kode ? (
                    <KV label="Branchekode" value={kode + hele} />
                  ) : null}
                  {ansatte != null && <KV label="Medarbejdere" value={ansatte.toLocaleString("da-DK") + hele} />}
                </>
              );
            })()}
            {company.turnover_12m != null && (
              <KV label="Omsætning (12 mdr.)" value={`${Number(company.turnover_12m).toLocaleString("da-DK")} kr.`} />
            )}
            {(company as any).ean_number && company.cvr && <KV label="EAN-nummer" value={(company as any).ean_number} />}
            {(company as any).parent_cvr && company.cvr && <KV label="Overordnet CVR" value={(company as any).parent_cvr} />}
            {company.source && <KV label="Kilde" value={company.source} />}
          </div>

          

          {((company as any).created_in_visma ||
            company.last_purchase_date ||
            (company as any).customer_segment_1 ||
            (company as any).customer_segment_2 ||
            (company as any).customer_segment_3 ||
            company.visma_id ||
            (company as any).visma_delivery_id ||
            (company as any).contact_person ||
            (company as any).visma_notes ||
            (company as any).main_branch_text ||
            (company as any).main_branch_code ||
            (company as any).bi_branch_1_code) && (
            <div className="border-t mt-4 pt-4 text-sm">
              <button
                type="button"
                onClick={toggleVisma}
                className="w-full flex items-center justify-between cursor-pointer text-left mb-2"
              >
                <h3 className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
                  Visma-data
                </h3>
                <span className="text-xs text-muted-foreground">{vismaExpanded ? "∨" : "›"}</span>
              </button>
              {vismaExpanded && (
                <div className="space-y-2">
                  {(company as any).created_in_visma && (
                    <KV
                      label="Oprettet i Visma"
                      value={format(new Date((company as any).created_in_visma), "d. MMM yyyy", { locale: da })}
                    />
                  )}
                  {(company as any).customer_segment_1 && (
                    <KV label="Kundesegment 1" value={(company as any).customer_segment_1} />
                  )}
                  {(company as any).customer_segment_2 && (
                    <KV label="Kundesegment 2" value={(company as any).customer_segment_2} />
                  )}
                  {(company as any).customer_segment_3 && (
                    <KV label="Kundesegment 3" value={(company as any).customer_segment_3} />
                  )}
                  {((company as any).main_branch_text || (company as any).main_branch_code) && (
                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">Hovedbranche</span>
                      <span className="text-right">
                        <span className="font-medium block">
                          {(company as any).main_branch_text || (company as any).main_branch_code}
                        </span>
                        {(company as any).main_branch_text && (company as any).main_branch_code && (
                          <span className="text-muted-foreground text-xs block">
                            {(company as any).main_branch_code}
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                  {(company as any).bi_branch_1_code && (
                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">Bibranche</span>
                      <span className="font-medium text-right">
                        {(company as any).bi_branch_1_code}
                      </span>
                    </div>
                  )}
                  {company.visma_id && <KV label="Visma kundenr." value={company.visma_id} />}
                  {(company as any).visma_delivery_id && (
                    <KV label="Visma lev.nr." value={(company as any).visma_delivery_id} />
                  )}
                  {(company as any).contact_person && (
                    <KV label="Kontaktperson" value={(company as any).contact_person} />
                  )}
                  {(company as any).visma_notes && (
                    <div className="pt-1">
                      <div className="text-muted-foreground text-xs mb-1">Bemærkninger (Visma)</div>
                      <div className="whitespace-pre-line text-sm bg-muted/40 rounded-md px-2 py-1.5">
                        {(company as any).visma_notes}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </Card>;
  const opportunityCard = <Card className="p-5">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold flex items-center gap-2">
                    <Target className="h-4 w-4" /> Åbne salgsmuligheder
                  </h2>
                  {opportunities.length > 3 && (
                    <Link
                      to="/salgsmuligheder"
                      className="text-xs text-primary hover:underline"
                    >
                      Se alle →
                    </Link>
                  )}
                </div>
                {opportunities.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Ingen åbne salgsmuligheder.</p>
                ) : (
                  <div className="space-y-2">
                    {opportunities.slice(0, 3).map((o) => (
                      <div
                        key={o.id}
                        className="flex items-center justify-between text-sm border-b last:border-0 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{o.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {{ moede_booket: "Møde booket", tilbud_sendt: "Tilbud sendt", vundet: "Vundet", tabt: "Tabt" }[(o as any).status_v2 as string] ?? (o as any).status_v2}
                            {(o as any).moede_at &&
                              ` · møde ${format(new Date((o as any).moede_at), "d. MMM yyyy", { locale: da })}`}
                          </div>
                        </div>
                        {o.estimated_value != null && (
                          <span className="text-sm font-medium shrink-0 ml-3">
                            {Number(o.estimated_value).toLocaleString("da-DK")} kr.
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>;

  return (
    <div className="px-4 md:px-6 py-6 max-w-[1600px] mx-auto pb-24 md:pb-6">
      <div className="mb-4">
        <Link
          to="/virksomheder"
          className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center"
        >
          <ArrowLeft className="h-4 w-4 mr-1" /> Alle virksomheder
        </Link>
      </div>

      {afloestAf && (
        <Card className="mb-4 p-3 bg-muted/50 border-border">
          <p className="text-sm text-muted-foreground">
            Afløst af{" "}
            <Link
              to="/virksomheder/$id"
              params={{ id: afloestAf.id }}
              className="font-medium text-foreground hover:underline"
            >
              {afloestAf.name}
            </Link>
            {afloestAf.visma_id ? ` · ${afloestAf.visma_id}` : ""}
          </p>
        </Card>
      )}

      <EfterfoelgerSektion companyId={company.id} isAdmin={isAdmin} editable={false} />

      <div className="md:hidden mb-4" data-testid="company-mobile-header">
        <div className="space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)_fit-content(60%)] items-start gap-2">
            <h1 className="min-w-0 break-words text-lg font-semibold leading-tight">{company.name}</h1>
            <div className="flex flex-col items-end gap-1 min-w-0">
              <div className="flex flex-wrap items-center justify-end gap-1">
                <CustomerStatusBadge type={company.customer_type} variant={(customerTypeVariant[company.customer_type] as any) ?? "outline"} />
                <KamTopMaerke companyId={company.id} segment3={(company as any).customer_segment_3} />
              </div>
              <RingelisteBadge info={ringelisteInfo} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground truncate">{company.cvr ? `CVR ${company.cvr}` : "Ingen CVR"}</p>
          <KamMaerker companyId={company.id} segment1={(company as any).customer_segment_1} segment2={(company as any).customer_segment_2} segment3={(company as any).customer_segment_3} className="" />
          {primaryContact && <div className="flex min-w-0 items-center gap-2 text-sm"><User className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words">{primaryContact.name}</span></div>}
          {phone && <a href={`tel:${phone}`} className="block text-xs text-muted-foreground">{phone}</a>}
          <div className={`grid ${phone ? "grid-cols-3" : "grid-cols-2"} gap-2 min-w-0`}>
            <BesoegtKnap companyId={company.id} locations={locations as any} compact className="h-11 min-w-0 w-full px-2 gap-1 text-sm [&_svg]:mr-0 [&_svg]:h-4 [&_svg]:w-4" onSaved={() => void load(true)} />
            {phone && <Button asChild variant="outline" className="h-11 min-w-0 px-2 gap-1"><a href={`tel:${phone}`}><Phone className="h-4 w-4 shrink-0" />Ring</a></Button>}
            <Button asChild variant="outline" className="h-11 min-w-0 px-2 gap-1"><a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapAddress)}`} target="_blank" rel="noreferrer"><MapPin className="h-4 w-4 shrink-0" />Navigér</a></Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="h-11 min-w-0" onClick={() => { setPresetLocationId(null); setActivityOpen(true); }}><PlusCircle className="h-4 w-4 shrink-0" />Aktivitet</Button>
            <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
              <SheetTrigger asChild><Button variant="outline" className="h-11 min-w-0">Flere <MoreHorizontal className="h-4 w-4 shrink-0" /></Button></SheetTrigger>
              <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-lg px-4 pt-5 pb-[max(1rem,env(safe-area-inset-bottom))] [&>button]:flex [&>button]:h-11 [&>button]:w-11 [&>button]:items-center [&>button]:justify-center [&>button]:top-2 [&>button]:right-2" aria-describedby={undefined}>
                <SheetHeader className="min-h-11 justify-center pr-12 text-left mb-4"><SheetTitle>Flere handlinger</SheetTitle></SheetHeader>
                <div className="space-y-2 [&_svg]:mr-0 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
                  <Button variant="outline" className="h-12 w-full justify-start gap-3 px-4 text-sm font-medium shadow-none" onClick={() => { setMoreOpen(false); setMailOpen(true); }}><Mail />Mail</Button>
                  <KatalogKnap companyId={company.id} onSaved={() => void load(true)} className="h-12 justify-start gap-3 px-4 text-sm font-medium shadow-none" />
                  <Button variant="outline" className="h-12 w-full justify-start gap-3 px-4 text-sm font-medium shadow-none" onClick={() => { setMoreOpen(false); setOpportunityOpen(true); }}><PlusCircle />Opret salgsmulighed</Button>
                  <Button variant="outline" className="h-12 w-full justify-start gap-3 px-4 text-sm font-medium shadow-none" onClick={() => setQuoteOpen(true)}><FileText />Registrér tilbud</Button>
                </div>
                <div className="mt-4 border-t pt-4 space-y-3 [&_svg]:mr-0 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
                  <KundeStop companyId={company.id} onChanged={() => void load(true)} buttonClassName="h-12 justify-start gap-3 px-4 text-sm font-medium shadow-none" />
                  <KundeRytmeLinje companyId={company.id} className="px-1 leading-relaxed" />
                </div>
                {isAdmin && <div className="mt-4 border-t pt-2"><Button variant="ghost" className="h-12 w-full justify-start gap-3 px-4 text-sm font-medium text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => { setMoreOpen(false); void openDeleteDialog(); }}><Trash2 className="h-4 w-4 shrink-0" />Slet virksomhed</Button></div>}
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </div>
      {/* MOBIL møde-brief — vises kun på telefon, øverst, så sælgeren straks ser
          firma, status, AI-brief og kan starte aktivitet/mail uden at scrolle. */}
      <div className="hidden md:block lg:hidden mb-4">
        <Card className="p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <h1 className="text-lg font-semibold leading-tight min-w-0 break-words">
              {company.name}
              {(company as any).visma_enhed && (
                <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                  · {(company as any).visma_enhed}
                </span>
              )}
            </h1>
            <div className="flex flex-col items-end gap-1 shrink-0 max-w-[60%]">
              <div className="flex flex-wrap items-center justify-end gap-1">
                <CustomerStatusBadge
                  type={company.customer_type}
                  variant={(customerTypeVariant[company.customer_type] as any) ?? "outline"}
                />
                <KamTopMaerke companyId={company.id} segment3={(company as any).customer_segment_3} />
              </div>
              <RingelisteBadge info={ringelisteInfo} />
              <AfdelingBadge afdelingNr={(company as any).afdeling_nr} />
            </div>
          </div>
          <SammeCvrLink cvr={company.cvr} companyId={company.id} />
          <KamMaerker companyId={company.id} segment1={(company as any).customer_segment_1} segment2={(company as any).customer_segment_2} segment3={(company as any).customer_segment_3} className="" />
          <KundeRytmeLinje companyId={company.id} />
          <div className="grid grid-cols-2 gap-2">
            <BesoegtKnap companyId={company.id} locations={locations as any} onSaved={() => void load(true)} />
            <KatalogKnap companyId={company.id} onSaved={() => void load(true)} />
          </div>
          <KundeStop companyId={company.id} onChanged={() => void load(true)} />
          <div className="grid grid-cols-3 gap-2">
            <Button size="sm" onClick={() => { setPresetLocationId(null); setActivityOpen(true); }}>
              <PlusCircle className="h-4 w-4 mr-1.5" /> Aktivitet
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMailOpen(true)}>
              <Mail className="h-4 w-4 mr-1.5" /> Mail
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                  <MoreHorizontal className="h-4 w-4 mr-1.5" /> Flere
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setOpportunityOpen(true)}>
                  <PlusCircle className="h-4 w-4 mr-2" /> Opret salgsmulighed
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() =>
                    setQuoteOpen(true)
                  }
                >
                  <FileText className="h-4 w-4 mr-2" /> Registrér tilbud
                </DropdownMenuItem>
                {isAdmin && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={openDeleteDialog}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Slet virksomhed
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="grid grid-cols-1 gap-1.5 text-sm border-t pt-3">
            {(() => {
              const c = contacts.find((c) => c.is_primary) ?? contacts[0];
              return c ? (
                <div className="flex items-start gap-2">
                  <User className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-medium truncate">{c.name}</div>
                    <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3">
                      {c.phone && <a href={`tel:${c.phone}`} className="hover:underline">{c.phone}</a>}
                      {c.email && <a href={`mailto:${c.email}`} className="hover:underline break-all">{c.email}</a>}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-muted-foreground">Ingen kontaktperson registreret</div>
              );
            })()}
            {company.phone && (
              <div className="flex items-center gap-2 text-xs">
                <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <a href={`tel:${company.phone}`} className="hover:underline">{company.phone}</a>
              </div>
            )}
          </div>
        </Card>
      </div>

      <div className={tab === "lokationer" ? "grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-6" : "grid grid-cols-1 lg:grid-cols-[320px_1fr_300px] gap-6"}>
        {/* VENSTRE — Stamdata (rykkes ned på mobil; brief'en dækker top) */}
        <div className="hidden md:block order-3 lg:order-1 min-w-0">{stamdata}</div>

        {/* MIDTEN — Faner */}
        <div className="space-y-4 min-w-0 order-2 lg:order-2">
          <Tabs value={tab === "udvikling" && !isAdmin ? "oversigt" : tab} onValueChange={(v) => setTab(v as TabKey)}>
            {(() => {
              const allTabs = [
                { v: "oversigt", label: "Oversigt" },
                { v: "aktivitet", label: "Aktivitet" },
                { v: "salg", label: "Salg" },
                ...(isAdmin ? [{ v: "udvikling", label: "Udvikling" }] : []),
                { v: "lokationer", label: "Afdelinger" },
                { v: "relationer", label: "Relationer" },
                { v: "aftaler", label: "Aftaler & tilbud", kort: "Aftaler" },
              ];
              const mobilePrimary = ["oversigt", "salg", "lokationer", "aftaler"];
              const mobileMore = [...allTabs.filter((t) => !mobilePrimary.includes(t.v)), { v: "stamdata", label: "Stamdata" }];
              const triggerCls =
                "flex-shrink-0 whitespace-nowrap rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-primary data-[state=active]:shadow-none data-[state=active]:bg-transparent px-3 md:px-4 min-h-11 md:min-h-0 py-2";
              const activeInMore = mobileMore.some((t) => t.v === tab);
              return (
                <>
                  {/* Desktop: alle faner */}
                  <TabsList className="hidden md:flex bg-transparent p-0 h-auto border-b w-full justify-start rounded-none overflow-x-auto scrollbar-hide flex-nowrap">
                    {allTabs.map((t) => (
                      <TabsTrigger key={t.v} value={t.v} className={triggerCls}>
                        {t.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {/* Mobil: 3 primære + Mere */}
                  <TabsList className="md:hidden bg-transparent p-0 h-auto border-b w-full justify-start rounded-none flex-nowrap flex">
                     {mobilePrimary
                      .map((v) => allTabs.find((t) => t.v === v)!)
                      .map((t) => (
                        <TabsTrigger key={t.v} value={t.v} className={`${triggerCls} flex-1 min-w-0 basis-0 overflow-hidden !px-0.5 text-sm justify-center text-center`}>
                          <span className="truncate">{(t as any).kort ?? t.label}</span>
                        </TabsTrigger>
                      ))}
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label="Flere visninger"
                        className={`${triggerCls} !px-0 w-10 shrink-0 inline-flex items-center justify-center ${
                          activeInMore ? "border-primary text-primary" : "text-muted-foreground"
                        }`}
                      >
                        <MoreHorizontal className="h-5 w-5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {mobileMore.map((t) => (
                          <DropdownMenuItem
                            key={t.v}
                            onClick={() => setTab(t.v as TabKey)}
                            className={tab === t.v ? "bg-accent" : ""}
                          >
                            {t.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TabsList>
                </>
              );
            })()}

            {/* FANE: Oversigt */}
            <TabsContent value="oversigt" className="space-y-4 mt-4">
              {!afloestAf && <div className="hidden md:block text-muted-foreground md:[&_p]:text-sm"><KundeVaerdiLinje companyId={company.id} /></div>}
              {!afloestAf && (
                <KundeSalgstal
                  companyId={company.id}
                  onMachinesClick={showLocations}
                  alleLokIds={locations.map((l) => l.id)}
                  egneLokIds={locations.filter((l: any) => visUserId && l.saelger_user_id === visUserId).map((l) => l.id)}
                />
              )}
              <DetVedVi companyId={company.id} />
              <div className="hidden md:block"><HeleCvrLinje cvr={company.cvr} /></div>
              <div className="hidden md:block"><KonkurrentaftaleSektion companyId={company.id} /></div>

              {!afloestAf && (
                <div className="hidden md:block"><SortimentKort
                  companyId={company.id}
                  afdelingNr={(company as any).afdeling_nr}
                /></div>
              )}



              <Card className="p-5">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold flex items-center gap-2">
                    <ClipboardList className="h-4 w-4" /> Seneste aktiviteter
                  </h2>
                  {activities.length > 3 && (
                    <button
                      className="text-xs text-primary hover:underline"
                      onClick={() => setTab("aktivitet")}
                    >
                      Se alle ({activities.length}) →
                    </button>
                  )}
                </div>
                {activities.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Ingen aktiviteter endnu.</p>
                ) : (
                  <div className="space-y-3">
                    {activities.slice(0, 3).map((a) => (
                      <ActivityRow key={a.id} a={a} locations={locations} userNames={userNames} isAdmin={isAdmin} userId={user?.id ?? null} onDeleted={load} />

                    ))}
                  </div>
                )}
              </Card>

              <div className="hidden md:block">{opportunityCard}</div>

              {!afloestAf && <div className="hidden md:block"><AiBriefingSektion state={briefingState} /></div>}
              <div className="md:hidden border-t pt-3">
                <Button variant="ghost" className="w-full h-11 justify-between px-0" aria-expanded={extraOpen} onClick={() => setExtraOpen((v) => !v)}>Flere oplysninger<ChevronRight className={cn("h-4 w-4", extraOpen && "rotate-90")} /></Button>
                {extraOpen && <div className="space-y-4 pt-3"><HeleCvrLinje cvr={company.cvr} /><KonkurrentaftaleSektion companyId={company.id} />{!afloestAf && <SortimentKort companyId={company.id} afdelingNr={(company as any).afdeling_nr} />}{opportunityCard}{!afloestAf && <AiBriefingSektion state={briefingState} />}</div>}
              </div>
            </TabsContent>


            {/* FANE: Aktivitet */}
            <TabsContent value="aktivitet" className="mt-4">
              <Card className="p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-semibold flex items-center gap-2">
                    <ClipboardList className="h-4 w-4" /> Aktivitetslog
                  </h2>
                  <Button size="sm" onClick={() => { setPresetLocationId(null); setActivityOpen(true); }}>
                    <PlusCircle className="h-4 w-4 mr-1.5" /> Registrér aktivitet
                  </Button>
                </div>
                {activities.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Ingen aktiviteter endnu.</p>
                ) : (
                  <div className="space-y-4">
                    {activities.map((a) => (
                      <ActivityRow key={a.id} a={a} locations={locations} userNames={userNames} isAdmin={isAdmin} userId={user?.id ?? null} onDeleted={load} />
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>

            {/* FANE: Salg */}
            <TabsContent value="salg" className="space-y-4 mt-4">
              <CompanySalesTab
                companyId={company.id}
                onMachinesClick={showLocations}
                totalLocations={locations.length}
                locationIds={locations.map((l) => l.id)}
                egneLokIds={locations.filter((l: any) => visUserId && l.saelger_user_id === visUserId).map((l) => l.id)}
                skjulSignaler={skjulSignaler}
              />
            </TabsContent>

            {/* FANE: Udvikling */}
            {isAdmin && <TabsContent value="udvikling" className="space-y-4 mt-4">
              <CompanyUdviklingTab
                companyId={company.id}
                locations={locations}
                locationIds={locations.map((l) => l.id)}
                skjulSignaler={skjulSignaler}
              />
              <UdstyrBoks companyId={company.id} />
            </TabsContent>}

            {/* FANE: Lokationer */}
            <TabsContent value="lokationer" id="company-locations" className="space-y-4 mt-4 scroll-mt-16">
              <LokationerSektion
                companyId={company.id}
                isAdmin={isAdmin}
                reloadKey={locationReloadKey}
                initialOpenLocationId={initialOpenLocationId}
                companyFallbackAddress={company.address}
                companyFallbackZip={company.zip}
                companyFallbackCity={company.city}
                cvr={company.cvr}
                afdelingNr={(company as any).afdeling_nr ?? null}
                companyName={company.name}
                assignedTo={(company as any).assigned_to ?? null}
                contactsByLocation={(() => {
                  const m = new Map<string, LocationContact[]>();
                  for (const c of contacts as ContactRow[]) {
                    if (!c.location_id) continue;
                    const arr = m.get(c.location_id) ?? [];
                    arr.push({ id: c.id, name: c.name, phone: c.phone, email: c.email });
                    m.set(c.location_id, arr);
                  }
                  return m;
                })()}
                onRegisterActivity={(locationId) => {
                  setPresetLocationId(locationId);
                  setActivityOpen(true);
                }}
              />



            </TabsContent>

            {/* FANE: Relationer */}
            <TabsContent value="relationer" className="space-y-4 mt-4">
              <EfterfoelgerSektion companyId={company.id} isAdmin={isAdmin} />
              <KontaktpersonerSektion
                companyId={company.id}
                companyName={company.name}
                contacts={contacts as ContactRow[]}
                locations={locations}
                onReload={load}
              />
              <ForsyningsRelationerSektion companyId={company.id} />
              <KoncernSektion cvr={company.cvr}>
                <SoesterselskaberSektion companyId={company.id} cvr={company.cvr} />
              </KoncernSektion>
            </TabsContent>

            {/* FANE: Aftaler */}
            <TabsContent value="aftaler" className="space-y-6 mt-4">
              <TilbudSektion companyId={company.id} reloadKey={tilbudReload} />
              <AgreementCardSection segment1={(company as any).customer_segment_1 ?? null} variant="top" />
              <CompanyPricingSummary companyId={company.id} />
              <DokumenterSektion companyId={company.id} canWrite={canWriteDocs} />
              <div className="border-t border-border" />
              <KonkurrentaftaleSektion companyId={company.id} />
            </TabsContent>

            <TabsContent value="stamdata" className="md:hidden mt-4">{stamdata}</TabsContent>
          </Tabs>
        </div>




        {/* HØJRE — Handlingspanel (kun pc; mobil bruger brief'en + "Flere") */}
        <Card className={`p-5 h-fit lg:sticky lg:top-6 hidden lg:block order-4 lg:order-3 ${tab === "lokationer" ? "lg:col-start-1" : ""}`}>

          <h2 className="font-semibold mb-4">Handlinger</h2>
          <div className="space-y-2">
            <BesoegtKnap companyId={company.id} locations={locations as any} onSaved={() => void load(true)} />
            <KatalogKnap companyId={company.id} onSaved={() => void load(true)} />
            <Button className="w-full justify-start" onClick={() => { setPresetLocationId(null); setActivityOpen(true); }}>
              <PlusCircle className="h-4 w-4 mr-2" /> Registrér aktivitet
            </Button>
            <Button variant="outline" className="w-full justify-start" onClick={() => setMailOpen(true)}>
              <Mail className="h-4 w-4 mr-2" /> Skriv mail
            </Button>
            <Button variant="outline" className="w-full justify-start" onClick={() => setOpportunityOpen(true)}>
              <PlusCircle className="h-4 w-4 mr-2" /> Opret salgsmulighed
            </Button>
            <Button
              variant="outline"
              className="w-full justify-start"
              onClick={() =>
                setQuoteOpen(true)
              }
            >
              <FileText className="h-4 w-4 mr-2" /> Registrér tilbud
            </Button>
            {isAdmin && (
              <div className="pt-4 mt-2 border-t">
                <Button
                  variant="destructive"
                  className="w-full justify-start"
                  onClick={openDeleteDialog}
                >
                  <Trash2 className="h-4 w-4 mr-2" /> Slet virksomhed
                </Button>
              </div>
            )}
          </div>
        </Card>
      </div>

      <RegistrerAktivitetDialog
        open={activityOpen}
        onOpenChange={(v) => { setActivityOpen(v); if (!v) setPresetLocationId(null); }}
        companyId={company.id}
        userId={user?.id ?? ""}
        assignments={assignments}
        locations={locations}
        presetLocationId={presetLocationId}
        ringelisteInfo={ringelisteInfo}
        onSaved={() => { load(); setLocationReloadKey((k) => k + 1); }}
      />
      <OpretSalgsmulighedDialog
        open={opportunityOpen}
        onOpenChange={setOpportunityOpen}
        companyId={company.id}
        userId={user?.id ?? ""}
        onSaved={load}
      />
      <RegistrerTilbudDialog
        open={quoteOpen}
        onOpenChange={setQuoteOpen}
        companyId={company.id}
        userId={user?.id ?? ""}
        onSaved={() => { load(); setTilbudReload((n) => n + 1); }}
        onCrmTilbud={() => navigate({ to: "/tilbud/ny", search: { companyId: company.id } })}
      />
      <SkrivMailDialog
        open={mailOpen}
        onOpenChange={setMailOpen}
        companyId={company.id}
        companyName={company.name}
        contactName={contacts.find((c) => c.is_primary)?.name ?? contacts[0]?.name ?? null}
        contactEmail={contacts.find((c) => c.is_primary)?.email ?? contacts[0]?.email ?? null}
        locationId={null}
        onLogged={load}
      />

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Slet virksomhed?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Er du sikker? Dette sletter virksomheden og al tilknyttet data permanent.
                  Dette kan ikke fortrydes.
                </p>
                {deleteStats === null ? (
                  <p className="text-xs text-muted-foreground">Henter statistik…</p>
                ) : (
                  (deleteStats.activities > 0 || deleteStats.opportunities > 0) && (
                    <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                      <strong>Advarsel:</strong> Denne virksomhed har{" "}
                      {deleteStats.activities} aktiviteter og {deleteStats.opportunities}{" "}
                      salgsmuligheder som også vil blive slettet
                      {deleteStats.quotes > 0 && <>, samt {deleteStats.quotes} tilbud</>}.
                    </div>
                  )
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Annullér</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                confirmDelete();
              }}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? "Sletter…" : "Slet permanent"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ActivityRow({ a, locations, userNames, isAdmin, userId, onDeleted }: { a: Activity; locations: Location[]; userNames: Record<string, string>; isAdmin?: boolean; userId?: string | null; onDeleted?: () => void }) {
  const udfoert = new Date(((a as any).udfoert_at ?? a.created_at) as string);
  const registreret = new Date(a.created_at);
  const flyttet = Math.abs(udfoert.getTime() - registreret.getTime()) > 5 * 60000;
  const maaRette = isAdmin || (!!userId && (a as any).created_by === userId);
  const [retOpen, setRetOpen] = useState(false);
  const [nyTid, setNyTid] = useState("");
  async function gemTid() {
    const d = new Date(nyTid);
    if (!gyldigAktivitetsTid(d)) {
      toast.error(`Vælg en dato inden for de seneste ${MAKS_DAGE_TILBAGE} dage — ikke i fremtiden`);
      return;
    }
    const { error } = await supabase.from("activities").update({ udfoert_at: d.toISOString() } as any).eq("id", a.id);
    if (error) return toast.error("Kunne ikke ændre dato: " + error.message);
    toast.success("Dato ændret");
    setRetOpen(false);
    onDeleted?.();
  }
  const loc = (a as any).location_id
    ? locations.find((l) => l.id === (a as any).location_id)
    : null;
  const authorName = (a as any).created_by ? userNames[(a as any).created_by] : null;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    setDeleting(true);
    const { error } = await supabase.from("activities").delete().eq("id", a.id);
    setDeleting(false);
    if (error) {
      toast.error("Kunne ikke slette aktivitet: " + error.message);
      return;
    }
    toast.success("Aktivitet slettet");
    setConfirmOpen(false);
    onDeleted?.();
  }

  return (
    <div
      id={`activity-${a.id}`}
      className="border-l-2 border-primary/30 pl-3 scroll-mt-24 transition-shadow"
    >
      <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {(() => {
            const def = getActivityType(a.activity_type as any);
            if (def) {
              const Icon = def.Icon;
              return (
                <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full", def.bg, def.color)}>
                  <Icon className="h-3.5 w-3.5" />
                  {def.label}
                </span>
              );
            }
            return (
              <Badge variant="outline" className="capitalize">
                {labelFor(a.activity_type)}
              </Badge>
            );
          })()}
          {(a as any).contact_list_assignments?.contact_lists?.name && (
            <span className="text-[11px] text-muted-foreground border rounded px-1.5 py-0.5">
              Kontaktliste: {(a as any).contact_list_assignments.contact_lists.name}{authorName ? ` · ${authorName}` : ""}
            </span>
          )}
          {loc && (
            <Badge variant="secondary" className="text-xs gap-1">
              <MapPin className="h-3 w-3" />
              {lokAdresse(loc as any) || "Afdeling"}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {authorName && (
            <span className="inline-flex items-center gap-1">
              <User className="h-3 w-3" />
              {authorName}
            </span>
          )}
          <span title={flyttet ? `Registreret ${format(registreret, "d. MMM yyyy HH:mm", { locale: da })}` : undefined}>
            {format(udfoert, "d. MMM yyyy HH:mm", { locale: da })}
            {flyttet && <span className="ml-1">(reg. {format(registreret, "d. MMM HH:mm", { locale: da })})</span>}
          </span>
          {maaRette && (
            <Popover open={retOpen} onOpenChange={(o) => { setRetOpen(o); if (o) setNyTid(tilLokalInput(udfoert)); }}>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-muted-foreground" aria-label="Ændr dato">
                  <CalendarIcon className="h-3.5 w-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 space-y-2" align="end">
                <Label className="text-xs">Dato og klokkeslæt</Label>
                <Input
                  type="datetime-local"
                  value={nyTid}
                  min={tilLokalInput(new Date(Date.now() - MAKS_DAGE_TILBAGE * 86400000))}
                  max={tilLokalInput(new Date())}
                  onChange={(e) => setNyTid(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground">Op til {MAKS_DAGE_TILBAGE} dage tilbage. Registreringstiden gemmes stadig.</p>
                <Button size="sm" className="w-full" onClick={() => void gemTid()}>Gem dato</Button>
              </PopoverContent>
            </Popover>
          )}
          {isAdmin && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-muted-foreground hover:text-destructive"
              onClick={() => setConfirmOpen(true)}
              aria-label="Slet aktivitet"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
      {a.note && <NoteWithMentions text={a.note} />}
      {(a as any).katalog_udsendelser?.map((u: { titel: string | null; aabnet_at: string | null }, i: number) => (
        <p key={i} className="text-xs text-muted-foreground mt-1">
          {u.titel ?? "Katalog"}: {u.aabnet_at ? `Åbnet ${format(new Date(u.aabnet_at), "d. MMM yyyy HH:mm", { locale: da })}` : "Ikke åbnet"}
        </p>
      ))}
      {(a.next_action || a.next_followup_date) && (
        <div className="mt-2 text-xs bg-muted/50 rounded px-2 py-1.5">
          <span className="font-medium">Næste: </span>
          {a.next_action}
          {a.next_followup_date && (
            <span className="text-muted-foreground">
              {" — "}
              {format(new Date(a.next_followup_date), "d. MMM yyyy", { locale: da })}
            </span>
          )}
        </div>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Slet aktivitet?</AlertDialogTitle>
            <AlertDialogDescription>
              Denne handling kan ikke fortrydes. Aktiviteten fjernes permanent fra virksomheden.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Annullér</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDelete(); }}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? "Sletter…" : "Slet"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}


function Row({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {

  return (
    <div className="flex gap-2">
      <div className="text-muted-foreground mt-0.5">{icon}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function KV({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:flex md:justify-between gap-3">
      <span className="min-w-0 text-muted-foreground break-words">{label}</span>
      <span className="min-w-0 font-medium text-right break-words">{value}</span>
    </div>
  );
}

function DatoVælger({
  value,
  onChange,
  placeholder = "Vælg dato",
}: {
  value?: Date;
  onChange: (d?: Date) => void;
  placeholder?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn("w-full justify-start text-left font-normal", !value && "text-muted-foreground")}
        >
          <CalendarIcon className="mr-2 h-4 w-4" />
          {value ? format(value, "d. MMMM yyyy", { locale: da }) : <span>{placeholder}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={value}
          onSelect={onChange}
          initialFocus
          locale={da}
          className={cn("p-3 pointer-events-auto")}
        />
      </PopoverContent>
    </Popover>
  );
}

function RegistrerAktivitetDialog({
  open,
  onOpenChange,
  companyId,
  userId,
  assignments,
  locations,
  presetLocationId,
  ringelisteInfo = null,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  companyId: string;
  userId: string;
  assignments: Assignment[];
  locations: Location[];
  presetLocationId: string | null;
  ringelisteInfo?: RingelisteInfo | null;
  onSaved: () => void;
}) {
  const [type, setType] = useState<ActivityType | "">("");
  const [note, setNote] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextDate, setNextDate] = useState<Date | undefined>();
  const [updateStatus, setUpdateStatus] = useState<AssignmentStatus | "">("");
  const [assignmentId, setAssignmentId] = useState<string>(assignments[0]?.id ?? "");
  const [locationId, setLocationId] = useState<string>("__general");
  const [tid, setTid] = useState<string>(() => tilLokalInput(new Date()));
  const valg = useMemo(() => adresseValg(locations as any, userId), [locations, userId]);
  const [saving, setSaving] = useState(false);
  const [users, setUsers] = useState<MentionableUser[]>([]);

  useEffect(() => {
    if (open) {
      setType("");
      setNote("");
      setNextAction("");
      setNextDate(undefined);
      setUpdateStatus("");
      setAssignmentId(assignments[0]?.id ?? "");
      {
        const g = presetLocationId ? adresseValg(locations as any, userId).find((v) => v.locIds.includes(presetLocationId)) : null;
        // Standard: primær adresse (kan skiftes i feltet nedenfor).
        const prim = locations.find((l) => l.is_primary) ?? (locations.length === 1 ? locations[0] : null);
        const pg = prim ? adresseValg(locations as any, userId).find((v) => v.locIds.includes(prim.id)) : null;
        setLocationId(g ? g.kontoId : pg ? pg.kontoId : "__general");
      }
      setTid(tilLokalInput(new Date()));
      fetchMentionableUsers(userId).then(setUsers);
    }
  }, [open, assignments, userId, presetLocationId]);

  // Kontaktliste-status ændres kun via "Registrér udfald" på listen.
  const requiresFollowup = false;

  async function save() {
    if (!type) {
      toast.error("Vælg en aktivitetstype");
      return;
    }
    if (requiresFollowup && (!nextAction.trim() || !nextDate)) {
      toast.error("Status kræver både næste handling og opfølgningsdato");
      return;
    }
    const valgtTid = new Date(tid);
    if (!gyldigAktivitetsTid(valgtTid)) {
      toast.error(`Vælg en dato inden for de seneste ${MAKS_DAGE_TILBAGE} dage — ikke i fremtiden`);
      return;
    }
    setSaving(true);
    const trimmedNote = note.trim();
    const { data: inserted, error } = await supabase
      .from("activities")
      .insert({
        company_id: companyId,
        created_by: userId,
        activity_type: type as ActivityType,
        note: trimmedNote || null,
        next_action: nextAction.trim() || null,
        next_followup_date: nextDate ? format(nextDate, "yyyy-MM-dd") : null,
        contact_list_assignment_id: assignmentId || null,
        location_id: locationId === "__general" ? null : locationId,
        udfoert_at: valgtTid.toISOString(),
      } as any)
      .select("id")
      .single();
    if (error) {
      toast.error("Kunne ikke gemme aktivitet: " + error.message);
      setSaving(false);
      return;
    }
    // @mentions → notifikationer
    if (trimmedNote) {
      const n = await createMentionNotifications({
        note: trimmedNote,
        users,
        senderId: userId,
        companyId,
        activityId: inserted?.id ?? null,
      });
      if (n > 0) {
        toast.success(
          n === 1
            ? "1 kollega notificeret"
            : `${n} kolleger notificeret`,
        );
      }
    }
    toast.success("Aktivitet gemt");
    setSaving(false);
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-lg min-w-0 grid-cols-[minmax(0,1fr)] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-lg p-4 sm:p-6 [&>button:last-child]:flex [&>button:last-child]:h-11 [&>button:last-child]:w-11 [&>button:last-child]:items-center [&>button:last-child]:justify-center [&>button:last-child]:right-2 [&>button:last-child]:top-2">
        <DialogHeader>
          <DialogTitle className="pr-8 text-left leading-6">Registrér aktivitet</DialogTitle>
        </DialogHeader>
        {(() => {
          const m = ringelisteInfo ? udledRingelisteMaerke(ringelisteInfo) : null;
          return m?.aktiv ? (
            <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <PhoneCall className="h-3.5 w-3.5 shrink-0" />
              Står på en aktiv ringeliste ({ringelisteInfo!.listeNavn ?? "ukendt liste"})
            </div>
          ) : null;
        })()}
        <div className="min-w-0 space-y-4 [&>div]:min-w-0 [&_input]:min-w-0 [&_input]:max-w-full [&_input]:h-11 sm:[&_input]:h-9 [&_textarea]:min-w-0 [&_textarea]:max-w-full">
          <div>
            <Label className="mb-1.5 block">Aktivitetstype *</Label>
            <Select value={type} onValueChange={(v) => setType(v as ActivityType)}>
              <SelectTrigger className="h-11 min-w-0 sm:h-9 [&>span]:min-w-0 [&>span]:truncate [&>svg]:shrink-0"><SelectValue placeholder="Vælg type" /></SelectTrigger>
              <SelectContent>
                {activityTypes.map((t) => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {locations.length > 0 && (
            <div>
              <Label className="mb-1.5 block">Hvilken afdeling gælder dette?</Label>
              <Select value={locationId} onValueChange={setLocationId}>
                <SelectTrigger className="h-11 min-w-0 sm:h-9 [&>span]:min-w-0 [&>span]:truncate [&>svg]:shrink-0"><SelectValue /></SelectTrigger>
                <SelectContent className="max-w-[calc(100vw-2rem)] [&_[role=option]]:whitespace-normal [&_[role=option]]:break-words">
                  <SelectItem value="__general">Hele virksomheden (generelt)</SelectItem>
                  {valg.map((v) => (
                    <SelectItem key={v.key} value={v.kontoId}>
                      {v.label}
                      {v.egen ? " · din" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label className="mb-1.5 block">Dato og klokkeslæt</Label>
            <Input
              type="datetime-local"
              value={tid}
              min={tilLokalInput(new Date(Date.now() - MAKS_DAGE_TILBAGE * 86400000))}
              max={tilLokalInput(new Date())}
              onChange={(e) => setTid(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground mt-1">Op til {MAKS_DAGE_TILBAGE} dage tilbage.</p>
          </div>
          <div>
            <Label className="mb-1.5 block">
              Note <span className="text-xs text-muted-foreground font-normal">— skriv @ for at tagge en kollega</span>
            </Label>
            <MentionTextarea
              value={note}
              onChange={setNote}
              users={users}
              rows={3}
              placeholder="Hvad skete der? Tag kolleger med @Fornavn"
            />
          </div>
          <div>
            <Label className="mb-1.5 block">
              Næste handling {requiresFollowup && <span className="text-destructive">*</span>}
            </Label>
            <Input
              value={nextAction}
              onChange={(e) => setNextAction(e.target.value)}
              placeholder="Fx: ring tilbage med tilbud"
            />
          </div>
          <div>
            <Label className="mb-1.5 block">
              Næste opfølgningsdato {requiresFollowup && <span className="text-destructive">*</span>}
            </Label>
            <DatoVælger value={nextDate} onChange={setNextDate} />
          </div>
          {requiresFollowup && (
            <p className="text-xs text-muted-foreground">
              Statussen kræver, at både næste handling og opfølgningsdato udfyldes.
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-0 [&_button]:h-11 sm:[&_button]:h-9 [&_button]:min-w-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annullér</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Gemmer…" : "Gem aktivitet"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OpretSalgsmulighedDialog({
  open,
  onOpenChange,
  companyId,
  userId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  companyId: string;
  userId: string;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [closeDate, setCloseDate] = useState<Date | undefined>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) { setName(""); setValue(""); setCloseDate(undefined); }
  }, [open]);

  async function save() {
    if (!name.trim()) { toast.error("Angiv et navn"); return; }
    setSaving(true);
    const { error } = await supabase.from("sales_opportunities").insert({
      company_id: companyId,
      assigned_to: userId,
      name: name.trim(),
      estimated_value: value ? Number(value) : null,
      expected_close_date: closeDate ? format(closeDate, "yyyy-MM-dd") : null,
    });
    setSaving(false);
    if (error) { toast.error("Fejl: " + error.message); return; }
    toast.success("Salgsmulighed oprettet");
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Opret salgsmulighed</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div>
            <Label className="mb-1.5 block">Navn *</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Fx: Espressomaskine til kantine" />
          </div>
          <div>
            <Label className="mb-1.5 block">Forventet værdi (kr.)</Label>
            <Input type="number" value={value} onChange={(e) => setValue(e.target.value)} />
          </div>
          <div>
            <Label className="mb-1.5 block">Forventet lukkedato</Label>
            <DatoVælger value={closeDate} onChange={setCloseDate} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annullér</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Gemmer…" : "Opret"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RegistrerTilbudDialog({
  open,
  onOpenChange,
  companyId,
  userId,
  onSaved,
  onCrmTilbud,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  companyId: string;
  userId: string;
  onSaved: () => void;
  onCrmTilbud: () => void;
}) {
  const [mode, setMode] = useState<"pdf" | "manuel">("pdf");
  const [number, setNumber] = useState("");
  const [value, setValue] = useState("");
  const [sent, setSent] = useState<Date | undefined>(new Date());
  const [expiry, setExpiry] = useState<Date | undefined>();
  const [notes, setNotes] = useState("");
  const [fil, setFil] = useState<File | null>(null);
  const [forbrug, setForbrug] = useState("");
  const [faste, setFaste] = useState("0");
  const [expiryRoert, setExpiryRoert] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saelgerId, setSaelgerId] = useState<string>(userId);
  const [saelgere, setSaelgere] = useState<{ id: string; full_name: string }[]>([]);
  const [trin, setTrin] = useState<1 | 2>(1);
  const [nytQuoteId, setNytQuoteId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode("pdf"); setNumber(""); setValue(""); setSent(new Date()); setNotes("");
      setTrin(1); setNytQuoteId(null);
      setFil(null); setForbrug(""); setFaste("0"); setExpiryRoert(false);
      setExpiry(addDays(new Date(), 30));
      // Sælgerliste + default: åben salgsmuligheds assigned_to → virksomhedens sælger → den indloggede.
      (async () => {
        const [{ data: roller }, { data: opps }, { data: comp }] = await Promise.all([
          supabase.from("user_roles").select("user_id").in("role", ["saelger", "admin", "salgssupport"]),
          supabase.from("sales_opportunities").select("assigned_to").eq("company_id", companyId).in("status_v2", ["moede_booket", "tilbud_sendt"]).order("updated_at", { ascending: false }).limit(1),
          supabase.from("companies").select("assigned_to").eq("id", companyId).single(),
        ]);
        const ids = Array.from(new Set((roller ?? []).map((r) => r.user_id)));
        const { data: profs } = ids.length
          ? await supabase.from("profiles").select("id,full_name").in("id", ids)
          : { data: [] };
        const liste = (profs ?? []).sort((a, b) => a.full_name.localeCompare(b.full_name));
        setSaelgere(liste);
        const def = opps?.[0]?.assigned_to ?? (comp as any)?.assigned_to ?? userId;
        setSaelgerId(def ?? userId);
      })();
    }
  }, [open, companyId, userId]);

  useEffect(() => {
    if (mode === "pdf" && !expiryRoert && sent) setExpiry(addDays(sent, 30));
  }, [sent, mode, expiryRoert]);

  const aarsvaerdi = beregnAarsvaerdi(Number(forbrug || 0), Number(faste || 0));

  async function save() {
    if (mode === "pdf") {
      if (!fil) return toast.error("Vælg PDF");
      if (!number.trim()) return toast.error("Tilbudsnummer mangler");
      if (!sent) return toast.error("Dato sendt mangler");
      if (forbrug === "" || Number(forbrug) < 0) return toast.error("Forventet forbrug pr. måned mangler");
    }
    setSaving(true);
    let pdfPath: string | null = null;
    if (mode === "pdf" && fil) {
      pdfPath = `${companyId}/${crypto.randomUUID()}.pdf`;
      const up = await supabase.storage.from("quote-documents").upload(pdfPath, fil, { contentType: "application/pdf", upsert: false });
      if (up.error) { setSaving(false); toast.error("Upload fejlede: " + up.error.message); return; }
    }
    const { data: nyt, error } = await supabase.from("quotes").insert({
      company_id: companyId,
      created_by: userId,
      saelger_id: saelgerId || userId,
      quote_number: number.trim() || null,
      estimated_value: mode === "pdf" ? aarsvaerdi : value ? Number(value) : null,
      sent_date: sent ? format(sent, "yyyy-MM-dd") : null,
      expiry_date: expiry ? format(expiry, "yyyy-MM-dd") : null,
      notes: notes.trim() || null,
      status: "sendt",
      pdf_path: pdfPath,
      forbrug_pr_maaned: mode === "pdf" ? Number(forbrug) : null,
      faste_pr_maaned: mode === "pdf" ? Number(faste || 0) : null,
    }).select("id").single();
    setSaving(false);
    if (error || !nyt) {
      if (pdfPath) await supabase.storage.from("quote-documents").remove([pdfPath]);
      toast.error("Fejl: " + (error?.message ?? "ukendt fejl")); return;
    }
    toast.success("Tilbud registreret");
    if (mode === "pdf") {
      // Trin 2: vælg modtagere i samme dialog. onSaved ventes til dialogen lukkes,
      // fordi load() ellers genmounter dialogen og nulstiller trin 2.
      setNytQuoteId(nyt.id);
      setTrin(2);
    } else {
      onOpenChange(false);
      onSaved();
    }
  }

  function luk(v: boolean) {
    if (!v && trin === 2) onSaved();
    onOpenChange(v);
  }

  return (
    <Dialog open={open} onOpenChange={luk}>
      <DialogContent>
        <DialogHeader><DialogTitle>{trin === 1 ? "Registrér tilbud" : "Send til"}</DialogTitle></DialogHeader>
        {trin === 2 && nytQuoteId ? (
          <TilbudSendTil quoteId={nytQuoteId} companyId={companyId} onLuk={() => luk(false)} />
        ) : (
        <>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant={mode === "pdf" ? "default" : "outline"} onClick={() => setMode("pdf")}>Upload sendt tilbud (PDF)</Button>
            <Button type="button" variant="outline" onClick={() => { onOpenChange(false); onCrmTilbud(); }}>Byg tilbud med varelinjer</Button>
          </div>
          {mode === "pdf" && (
            <div>
              <Label className="mb-1.5 block">PDF *</Label>
              <Input type="file" accept="application/pdf,.pdf" onChange={(e) => setFil(e.target.files?.[0] ?? null)} />
            </div>
          )}
          <div>
            <Label className="mb-1.5 block">Tilbudsnummer{mode === "pdf" ? " *" : ""}</Label>
            <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Fx: 18749" />
          </div>
          <div>
            <Label className="mb-1.5 block">Ansvarlig sælger</Label>
            <Select value={saelgerId} onValueChange={setSaelgerId}>
              <SelectTrigger aria-label="Ansvarlig sælger">
                <SelectValue placeholder="Vælg sælger" />
              </SelectTrigger>
              <SelectContent>
                {saelgere.map((s) => (
                  <SelectItem key={s.id} value={s.id}>{s.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {mode === "pdf" ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="mb-1.5 block">Forventet forbrug pr. måned (kr.) *</Label>
                <Input type="number" min={0} value={forbrug} onChange={(e) => setForbrug(e.target.value)} />
                <p className="text-xs text-muted-foreground mt-1">Kaffe, kakao, topping m.m. ud fra mødet</p>
              </div>
              <div>
                <Label className="mb-1.5 block">Faste beløb pr. måned (kr.)</Label>
                <Input type="number" min={0} value={faste} onChange={(e) => setFaste(e.target.value)} />
                <p className="text-xs text-muted-foreground mt-1">Serviceaftale, leje</p>
              </div>
              <p className="col-span-2 text-sm font-semibold">Årsværdi: {aarsvaerdi.toLocaleString("da-DK")} kr.</p>
            </div>
          ) : (
            <div>
              <Label className="mb-1.5 block">Værdi (kr.)</Label>
              <Input type="number" value={value} onChange={(e) => setValue(e.target.value)} />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="mb-1.5 block">Sendt{mode === "pdf" ? " *" : ""}</Label>
              <DatoVælger value={sent} onChange={setSent} />
            </div>
            <div>
              <Label className="mb-1.5 block">Udløber</Label>
              <DatoVælger value={expiry} onChange={(d) => { setExpiryRoert(true); setExpiry(d); }} />
            </div>
          </div>
          <div>
            <Label className="mb-1.5 block">Noter</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annullér</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Gemmer…" : "Gem tilbud"}</Button>
        </DialogFooter>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AddCvrInline({ companyId, onAdded }: { companyId: string; onAdded: (cvr: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  if (!open) {
    return (
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(true)}>
        Tilføj CVR
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 8))}
        placeholder="8 cifre"
        className="h-7 w-28 text-xs"
      />
      <Button
        size="sm"
        className="h-7 text-xs"
        disabled={value.length !== 8 || saving}
        onClick={async () => {
          setSaving(true);
          const { error } = await supabase
            .from("companies")
            .update({ cvr: value })
            .eq("id", companyId);
          setSaving(false);
          if (error) {
            toast.error(error.message.includes("unique") ? "CVR findes allerede" : "Kunne ikke gemme CVR");
            return;
          }
          void opfriskSoegegrundlag(qc);
          toast.success("CVR tilføjet");
          onAdded(value);
          setOpen(false);
        }}
      >
        Gem
      </Button>
      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(false)}>
        Annullér
      </Button>
    </div>
  );
}

function AgreementCardSection({ segment1, variant = "panel" }: { segment1: string | null; variant?: "panel" | "top" }) {
  const kp1 = segment1?.match(/^(\d+)/)?.[1] ?? null;
  const getByKp1 = useServerFn(getAgreementByKp1);
  const q = useQuery({
    enabled: !!kp1,
    queryKey: ["agreement-by-kp1", kp1],
    queryFn: () =>
      getByKp1({ data: { kp1: kp1! } }) as Promise<
        { id: string; name: string; is_public_sector: boolean } | null
      >,
  });
  if (!kp1 || !q.data) return null;
  const a = q.data;
  return (
    <div className={variant === "top" ? "text-sm" : "border-t mt-4 pt-4 text-sm"}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground mb-2">
        Tilknyttet aftale
      </div>
      <Link
        to="/aftaler/$id"
        params={{ id: a.id }}
        className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 hover:bg-accent/50 transition-colors"
      >
        <span className="font-medium truncate">
          {gruppeNavn(segment1) ?? a.name} <span className="font-mono text-xs font-normal text-muted-foreground">KP1 {kp1}</span>
        </span>
        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
      </Link>
      {a.is_public_sector && (
        <div className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-warning-foreground shrink-0 mt-0.5" />
          <span>
            <strong>Offentlig aftale</strong> — kunden må kun bestille varer
            i aftalen.
          </span>
        </div>
      )}
    </div>
  );
}
