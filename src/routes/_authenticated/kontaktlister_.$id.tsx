import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CustomerStatusBadge } from "@/components/customer-status-info";

import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowLeft,
  ArrowUpDown,
  Loader2,
  AlertTriangle,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { LISTE_STATUSSER, STATUS_LABEL, statusTekst, type ListeStatus } from "@/lib/telemarketing";
import { UdfaldDialog } from "@/components/kontaktliste/udfald-dialog";
import { Download, Globe } from "lucide-react";
import { hentAlle } from "@/lib/hent-alle";
import { tidligereKundeTekst } from "@/lib/salesbot/oplagte";
import { formatTelefon, telHref, webHref, telefonNumre } from "@/lib/telefon";
import { Ringevisning } from "@/components/telemarketing/ringevisning";
import { BureauPanel } from "@/components/telemarketing/bureau-panel";
import { AgentFilter } from "@/components/kontaktliste/agent-filter";
import { TilfoejEmner } from "@/components/kontaktliste/tilfoej-emner";
import { KundetjekStatistik } from "@/components/kontaktliste/kundetjek-statistik";
import { matcherAgent, type AgentFilter as AgentValg } from "@/lib/agent-code";
import { OplaegDialog, sikkerKildeUrl } from "@/components/kontaktliste/oplaeg-dialog";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Checkbox } from "@/components/ui/checkbox";
import { salesbotListeStatus } from "@/lib/salesbot.functions";
import { SalesbotHandlinger, SalesbotRaekkeStatus } from "@/components/kontaktliste/salesbot-handlinger";

export const Route = createFileRoute("/_authenticated/kontaktlister_/$id")({
  head: () => ({ meta: [
    { title: "Kontaktliste | Frellsen CRM" },
    { name: "description", content: "Kontaktliste med kunder, noter, status og opfølgning i Frellsen CRM." },
    { property: "og:title", content: "Kontaktliste | Frellsen CRM" },
    { property: "og:description", content: "Kunder, noter, status og opfølgning på Frellsens kontaktlister." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: KontaktlisteSide,
});

function KontaktlisteSide() {
  const auth = useAuth();
  const { id } = Route.useParams();
  if (auth.loading) return <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />;
  if (auth.role === "telemarketing") return <Ringevisning listId={id} />;
  return <KontaktlisteDetalje />;
}

const STATUS_OPTIONS: { value: AssignmentStatus; label: string }[] = LISTE_STATUSSER.map((v) => ({ value: v, label: STATUS_LABEL[v] }));

const PRIORITY_OPTIONS: { value: PriorityLevel; label: string }[] = [
  { value: "høj", label: "Høj" },
  { value: "middel", label: "Middel" },
  { value: "lav", label: "Lav" },
];

const CUSTOMER_TYPE_LABEL: Record<string, string> = {
  nyt_emne: "Nyt emne",
  aktiv_kunde: "Aktiv kunde",
  sovende_kunde: "Sovende kunde",
  servicekunde: "Servicekunde",
  tidligere_kunde: "Tidligere kunde",
};

type AssignmentStatus = ListeStatus;

type PriorityLevel = "høj" | "middel" | "lav";


type Row = {
  id: string;
  company_id: string;
  status: AssignmentStatus;
  status_aarsag: string | null;
  antal_forsoeg: number;
  agent_code: string | null;
  tilfoejet_af_ringer: boolean;
  tilfoejet_agent_code: string | null;
  anledning: string | null;
  anledning_url: string | null;
  anledning_dato: string | null;
  oplaeg: string | null;
  /** På pause: overtaget af en egen liste. Status bevares, men rækken tæller ikke med. */
  overtaget_at: string | null;
  overtaget_liste: string | null;
  kontakter: { id: string; navn: string; titel: string | null; telefon: string | null; email: string | null }[];
  priority: PriorityLevel;
  next_followup_date: string | null;
  next_action_note: string | null;
  assigned_to: string | null;
  location_id: string | null;
  location_city: string | null;
  location_phone: string | null;
  location_address: string | null;
  location_zip: string | null;
  kontakt: { name: string; title: string | null; phone: string | null; email: string | null } | null;
  company: {
    name: string;
    city: string | null;
    employees: number | null;
    customer_type: string;
    phone: string | null;
    email: string | null;
    website: string | null;
    address: string | null;
    zip: string | null;
    last_purchase_date?: string | null;
    last_sales_date?: string | null;
  };
  seller_name: string;
  last_activity_at: string | null;
  last_activity_type: string | null;
  seneste_note: { note: string; at: string; bruger: string } | null;
};

function KontaktlisteDetalje() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const auth = useAuth();
  const isAdmin = auth.role === "admin";

  const [list, setList] = useState<{
    name: string;
    description: string | null;
    purpose: string | null;
    liste_type: string | null;
  } | null>(null);
  const [overlap, setOverlap] = useState<Map<string, { navn: string; pause: boolean }>>(new Map());
  const [oplaegRow, setOplaegRow] = useState<Row | null>(null);
  const [valgt, setValgt] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  // filters
  const [fStatus, setFStatus] = useState<string>("alle");
  const [fPriority, setFPriority] = useState<string>("alle");
  const [fSeller, setFSeller] = useState<string>("alle");
  const [fAgent, setFAgent] = useState<AgentValg>("alle");
  const [fOnlyMine, setFOnlyMine] = useState(false);
  const [fOverdue, setFOverdue] = useState(false);
  const [fKunTlf, setFKunTlf] = useState(false);
  const [fRinger, setFRinger] = useState(false);

  // sort
  const [sortKey, setSortKey] = useState<string>("company");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const [udfaldRow, setUdfaldRow] = useState<Row | null>(null);
  const [statRefresh, setStatRefresh] = useState(0);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = async () => {
    setLoading(true);
    const [{ data: listData }, assigns] = await Promise.all([
      supabase
        .from("contact_lists")
        .select("name, description, purpose, liste_type")
        .eq("id", id)
        .maybeSingle(),
      hentAlle<any>((f, t) =>
        supabase
          .from("contact_list_assignments")
          .select(
            "id, company_id, status, status_aarsag, antal_forsoeg, priority, next_followup_date, next_action_note, assigned_to, location_id, tilfoejet_af_ringer, tilfoejet_agent_code, anledning, anledning_url, anledning_dato, oplaeg, overtaget_at, overtaget_af_liste_id, companies(name, city, employees, customer_type, phone, email, website, address, zip, last_purchase_date, last_sales_date)",
          )
          .eq("contact_list_id", id)
          .order("id")
          .range(f, t) as any,
      ).catch((e) => { toast.error("Kunne ikke hente listen: " + (e?.message ?? e)); return [] as any[]; }),
    ]);
    setList(listData as any);
    // Egne lister: vis om emnet også står på en af bureauets aktive ringelister
    if ((listData as any)?.liste_type === "intern") {
      const { data: ov } = await (supabase as any).rpc("interne_emner_overlap", { _list: id });
      setOverlap(new Map(((ov ?? []) as any[]).map((o) => [o.company_id as string, { navn: o.liste_navn as string, pause: !!o.paa_pause }])));
    } else setOverlap(new Map());
    // Seneste aktivitet pr. virksomhed uanset kilde (samme kilde for alle roller)
    const { data: senesteData } = await (supabase as any).rpc("tm_seneste_aktivitet", { _list: id });
    const noteMap = new Map<string, { note: string | null; at: string; bruger: string | null; agent_code: string | null }>(
      Object.entries((senesteData ?? {}) as Record<string, any>),
    );

    // Navne på de egne lister, der har overtaget rækker (kan være skjult for sælgeren → "en egen liste")
    const overtagIds = Array.from(new Set((assigns ?? []).map((a: any) => a.overtaget_af_liste_id).filter(Boolean) as string[]));
    const overtagNavn = new Map<string, string>();
    if (overtagIds.length) {
      const { data: ol } = await supabase.from("contact_lists").select("id, name").in("id", overtagIds);
      (ol ?? []).forEach((l) => overtagNavn.set(l.id, l.name));
    }

    const userIds = Array.from(
      new Set(
        [...(assigns ?? []).map((a) => a.assigned_to)].filter(Boolean) as string[],
      ),
    );
    const companyIds = (assigns ?? []).map((a) => a.company_id);
    const locationIds = Array.from(
      new Set(
        (assigns ?? []).map((a: any) => a.location_id).filter(Boolean) as string[],
      ),
    );

    const [{ data: profs }, { data: acts }, { data: locs }, { data: kontakter }] = await Promise.all([
      userIds.length
        ? supabase.from("profiles").select("id, full_name").in("id", userIds)
        : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
      companyIds.length
        ? (async () => {
            const CHUNK = 150;
            const out: any[] = [];
            for (let i = 0; i < companyIds.length; i += CHUNK) {
              const slice = companyIds.slice(i, i + CHUNK);
              const { data } = await supabase
                .from("activities")
                .select("company_id, created_at:udfoert_at, activity_type")
                .in("company_id", slice)
                .order("udfoert_at" as any, { ascending: false });
              if (data) out.push(...data);
            }
            return { data: out };
          })()
        : Promise.resolve({ data: [] as any[] }),
      (async () => {
        const out: any[] = [];
        for (let i = 0; i < locationIds.length; i += 200) {
          const { data } = await (supabase as any).from("locations").select("id, city, phone, address, zip").in("id", locationIds.slice(i, i + 200));
          if (data) out.push(...data);
        }
        return { data: out };
      })(),
      (async () => {
        const out: any[] = [];
        for (let i = 0; i < companyIds.length; i += 200) {
          const slice = companyIds.slice(i, i + 200);
          const data = await hentAlle<any>((f, t) =>
            supabase.from("contacts").select("id, company_id, name, title, phone, email, is_primary").in("company_id", slice).order("id").range(f, t) as any,
          ).catch(() => []);
          out.push(...data);
        }
        return { data: out };
      })(),
    ]);
    const kontaktMap = new Map<string, any>();
    const alleKontakter = new Map<string, { id: string; navn: string; titel: string | null; telefon: string | null; email: string | null }[]>();
    for (const k of [...(kontakter ?? [])].sort((a: any, b: any) => Number(!!b.is_primary) - Number(!!a.is_primary))) {
      const arr = alleKontakter.get(k.company_id) ?? [];
      arr.push({ id: k.id, navn: k.name, titel: k.title, telefon: k.phone, email: k.email });
      alleKontakter.set(k.company_id, arr);
      const cur = kontaktMap.get(k.company_id);
      if (!cur || (k.is_primary && !cur.is_primary)) kontaktMap.set(k.company_id, k);
    }
    const pMap = new Map((profs ?? []).map((p) => [p.id, p.full_name]));
    const locMap = new Map<string, any>((locs ?? []).map((l: any) => [l.id as string, l]));
    const lastActMap = new Map<string, { at: string; type: string }>();
    for (const a of acts ?? []) {
      if (!lastActMap.has(a.company_id)) {
        lastActMap.set(a.company_id, {
          at: a.created_at,
          type: a.activity_type,
        });
      }
    }

    const result: Row[] = (assigns ?? []).map((a: any) => ({
      id: a.id,
      company_id: a.company_id,
      status: a.status,
      status_aarsag: a.status_aarsag ?? null,
      antal_forsoeg: a.antal_forsoeg ?? 0,
      agent_code: noteMap.get(a.company_id)?.agent_code ?? null,
      tilfoejet_af_ringer: !!a.tilfoejet_af_ringer,
      tilfoejet_agent_code: a.tilfoejet_agent_code ?? null,
      anledning: a.anledning ?? null,
      anledning_url: a.anledning_url ?? null,
      anledning_dato: a.anledning_dato ?? null,
      oplaeg: a.oplaeg ?? null,
      overtaget_at: a.overtaget_at ?? null,
      overtaget_liste: a.overtaget_at ? (overtagNavn.get(a.overtaget_af_liste_id) ?? "en egen liste") : null,
      kontakter: alleKontakter.get(a.company_id) ?? [],
      priority: a.priority,
      next_followup_date: a.next_followup_date,
      next_action_note: a.next_action_note,
      assigned_to: a.assigned_to,
      location_id: a.location_id ?? null,
      location_city: a.location_id ? (locMap.get(a.location_id)?.city ?? null) : null,
      location_phone: a.location_id ? (locMap.get(a.location_id)?.phone ?? null) : null,
      location_address: a.location_id ? (locMap.get(a.location_id)?.address ?? null) : null,
      location_zip: a.location_id ? (locMap.get(a.location_id)?.zip ?? null) : null,
      kontakt: (() => {
        const k = kontaktMap.get(a.company_id);
        return k ? { name: k.name, title: k.title, phone: k.phone, email: k.email } : null;
      })(),
      company: a.companies ?? {
        name: "?",
        city: null,
        employees: null,
        customer_type: "nyt_emne",
        phone: null,
        email: null,
        website: null,
        address: null,
        zip: null,
      },
      seller_name: a.assigned_to ? pMap.get(a.assigned_to) ?? "Ukendt" : "—",
      last_activity_at: lastActMap.get(a.company_id)?.at ?? null,
      last_activity_type: lastActMap.get(a.company_id)?.type ?? null,
      seneste_note: (() => {
        const n = noteMap.get(a.company_id);
        return n ? { note: n.note ?? "", at: n.at, bruger: n.bruger ?? "" } : null;
      })(),
    }));
    setRows(result);
    setLoading(false);
  };

  useEffect(() => {
    if (!auth.loading) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, auth.loading]);

  const sellers = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach(
      (r) => r.assigned_to && m.set(r.assigned_to, r.seller_name),
    );
    return Array.from(m, ([id, name]) => ({ id, name }));
  }, [rows]);

  // Hvis alle rækker har samme sælger (eller ingen), skjules Sælger-kolonnen.
  const ensSaelgerId = useMemo<string | null | undefined>(() => {
    if (!rows.length) return undefined;
    const first = rows[0].assigned_to ?? null;
    return rows.every((r) => (r.assigned_to ?? null) === first) ? first : undefined;
  }, [rows]);
  const skjulSaelgerKolonne = ensSaelgerId !== undefined;
  const ensSaelgerNavn = skjulSaelgerKolonne && ensSaelgerId ? rows[0].seller_name : null;

  const today = new Date().toISOString().slice(0, 10);
  const erIntern = list?.liste_type === "intern";
  // SalesBot: kun admin på egne lister. Status hentes igen hvert 5. sekund, mens der er job i gang.
  const visSalesbot = erIntern && isAdmin;
  const hentSalesbotStatus = useServerFn(salesbotListeStatus);
  const sbStatus = useQuery({
    queryKey: ["salesbot-liste", id],
    queryFn: () => hentSalesbotStatus({ data: { list_id: id } }),
    enabled: visSalesbot,
    refetchInterval: (q) => (q.state.data?.job.some((j) => j.status === "koe" || j.status === "koerer") ? 5000 : false),
  });
  const sbAabne = sbStatus.data?.job.filter((j) => j.status === "koe" || j.status === "koerer").length ?? 0;
  const [sbForrige, setSbForrige] = useState(0);
  useEffect(() => {
    // Når et job er blevet færdigt, hentes listen igen, så ny kontaktperson, anledning og oplæg vises.
    if (sbAabne < sbForrige) void load();
    setSbForrige(sbAabne);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sbAabne]);

  const filtered = useMemo(() => {
    let arr = rows;
    if (fStatus !== "alle") arr = arr.filter((r) => r.status === fStatus);
    if (fPriority !== "alle") arr = arr.filter((r) => r.priority === fPriority);
    arr = arr.filter(r => matcherAgent(r.agent_code, fAgent));
    if (fRinger) arr = arr.filter((r) => r.tilfoejet_af_ringer);
    if (fKunTlf) arr = arr.filter((r) => telefonNumre(r.location_phone, r.company.phone).length > 0);
    if (isAdmin && fSeller !== "alle")
      arr = arr.filter((r) => r.assigned_to === fSeller);
    if (isAdmin && fOnlyMine)
      arr = arr.filter((r) => r.assigned_to === auth.user?.id);
    if (fOverdue)
      arr = arr.filter(
        (r) => !r.overtaget_at && r.next_followup_date && r.next_followup_date < today,
      );

    const dir = sortDir === "asc" ? 1 : -1;
    arr = [...arr].sort((a, b) => {
      // Rækker på pause står altid nederst
      if (!!a.overtaget_at !== !!b.overtaget_at) return a.overtaget_at ? 1 : -1;
      const getKey = (r: Row): string | number => {
        switch (sortKey) {
          case "company":
            return r.company.name.toLowerCase();
          case "city":
            return (r.company.city ?? "").toLowerCase();
          case "employees":
            return r.company.employees ?? 0;
          case "customer_type":
            return r.company.customer_type;
          case "seller":
            return r.seller_name.toLowerCase();
          case "status":
            return r.status;
          case "priority":
            return r.priority;
          case "followup":
            return r.next_followup_date ?? "9999";
          case "last_activity":
            return r.last_activity_at ?? "";
          default:
            return "";
        }
      };
      const av = getKey(a),
        bv = getKey(b);
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
    return arr;
  }, [rows, fStatus, fPriority, fSeller, fAgent, fOnlyMine, fOverdue, fKunTlf, fRinger, sortKey, sortDir, isAdmin, auth.user?.id, today]);

  const eksporterCsv = () => {

    const hoved = ["Virksomhed", "Telefon", "E-mail", "Hjemmeside", "Adresse", "Postnr.", "By", "Kontaktperson", "Kontaktperson titel", "Ansatte", "Sælger", "Status", "Prioritet", "Næste opfølgning"];
    const linjer = filtered.map((r) => [
      r.company.name,
      telefonNumre(r.location_phone, r.company.phone).map(formatTelefon).join(" / "),
      r.company.email ?? r.kontakt?.email ?? "",
      r.company.website ?? "",
      r.location_address ?? r.company.address ?? "",
      r.location_zip ?? r.company.zip ?? "",
      r.location_city ?? r.company.city ?? "",
      r.kontakt?.name ?? "",
      r.kontakt?.title ?? "",
      r.company.employees ?? "",
      r.seller_name,
      r.overtaget_at ? `Overtaget af ${r.overtaget_liste}` : statusTekst(r.status, r.status_aarsag, r.antal_forsoeg),
      r.priority,
      r.next_followup_date ?? "",
    ]);
    const esc = (v: unknown) => {
      const t = String(v ?? "");
      return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const csv = "\ufeff" + [hoved, ...linjer].map((l) => l.map(esc).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(list?.name ?? "kontaktliste").replace(/[^\wæøåÆØÅ ,.-]/g, "_")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Rækker på pause tæller ikke i antal eller fremdrift
  const aktive = rows.filter((r) => !r.overtaget_at);
  const antalOvertaget = rows.length - aktive.length;
  const total = aktive.length;
  const kontaktet = aktive.filter(
    (r) => r.status !== "ny",
  ).length;
  const pct = total > 0 ? Math.round((kontaktet / total) * 100) : 0;

  const toggleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const onPriorityChange = async (row: Row, p: PriorityLevel) => {
    const { error } = await supabase
      .from("contact_list_assignments")
      .update({ priority: p })
      .eq("id", row.id);
    if (error) toast.error(error.message);
    else {
      setRows((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, priority: p } : r)),
      );
    }
  };

  const doDelete = async () => {
    setDeleting(true);
    const { error: aErr } = await supabase
      .from("contact_list_assignments")
      .delete()
      .eq("contact_list_id", id);
    if (aErr) {
      toast.error("Kunne ikke slette tildelinger: " + aErr.message);
      setDeleting(false);
      return;
    }
    const { error } = await supabase
      .from("contact_lists")
      .delete()
      .eq("id", id);
    if (error) {
      toast.error(error.message);
      setDeleting(false);
      return;
    }
    setDeleting(false);
    toast.success("Kontaktliste slettet");
    navigate({ to: "/kontaktlister" });
  };

  return (
    <div className="px-4 md:px-8 py-8 max-w-[1600px] mx-auto pb-24 md:pb-8">
      <Button
        variant="ghost"
        size="sm"
        className="mb-4"
        onClick={() => navigate({ to: "/kontaktlister" })}
      >
        <ArrowLeft className="h-4 w-4 mr-1" /> Tilbage til kontaktlister
      </Button>

      {isAdmin && list && <BureauPanel listId={id} refreshKey={statRefresh} intern={erIntern} />}

      {loading ? (
        <div className="p-12 flex justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : !list ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Kontaktliste ikke fundet eller du har ikke adgang.
        </Card>
      ) : (
        <>
          <Card className="p-6 mb-4">
            <h1 className="text-2xl font-semibold">{list.name}</h1>
            {list.description && (
              <p className="text-sm text-muted-foreground mt-1">
                {list.description}
              </p>
            )}
            {list.purpose && (
              <div className="mt-3 p-3 rounded-md bg-primary/5 border border-primary/30 text-sm">
                <div className="text-xs font-semibold uppercase text-primary mb-1">
                  Formål / instruktion fra admin
                </div>
                <p className="whitespace-pre-wrap">{list.purpose}</p>
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
              <Progress value={pct} className="h-2 flex-1 max-w-md" />
              <span className="text-sm text-muted-foreground whitespace-nowrap">
                {kontaktet} af {total} kontaktet ({pct}%)
                {antalOvertaget > 0 && <span className="ml-1.5 text-xs" title="På pause – overtaget af en egen liste">+{antalOvertaget} overtaget</span>}
              </span>
              {ensSaelgerNavn && (
                <span className="text-sm text-muted-foreground whitespace-nowrap">
                  Sælger: {ensSaelgerNavn}
                </span>
              )}
              {isAdmin && <TilfoejEmner listId={id} onDone={() => void load()} />}
              {isAdmin && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2 className="h-4 w-4 mr-1" /> Slet liste
                </Button>
              )}
            </div>
          </Card>

          {isAdmin && <KundetjekStatistik listId={id} />}
          <Card className="p-4 mb-4">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs">Status</Label>
                <Select value={fStatus} onValueChange={setFStatus}>
                  <SelectTrigger className="w-[170px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="alle">Alle</SelectItem>
                    {STATUS_OPTIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Prioritet</Label>
                <Select value={fPriority} onValueChange={setFPriority}>
                  <SelectTrigger className="w-[170px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="alle">Alle</SelectItem>
                    {PRIORITY_OPTIONS.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {isAdmin && (
                <div>
                  <Label className="text-xs">Sælger</Label>
                  <Select value={fSeller} onValueChange={setFSeller}>
                    <SelectTrigger className="w-[170px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="alle">Alle</SelectItem>
                      {sellers.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {isAdmin && (
                <label className="flex items-center gap-2 text-sm whitespace-nowrap">
                  <Switch checked={fOnlyMine} onCheckedChange={setFOnlyMine} />
                  Kun mine
                </label>
              )}
              <AgentFilter value={fAgent} onChange={setFAgent} />
              <label className="flex items-center gap-2 text-sm whitespace-nowrap">
                <Switch checked={fOverdue} onCheckedChange={setFOverdue} />
                Kun overskredet
              </label>
              {isAdmin && rows.some((r) => r.tilfoejet_af_ringer) && (
                <label className="flex items-center gap-2 text-sm whitespace-nowrap">
                  <Switch checked={fRinger} onCheckedChange={setFRinger} />
                  Tilføjet af ringer
                </label>
              )}
              <label className="flex items-center gap-2 text-sm whitespace-nowrap">
                <Switch checked={fKunTlf} onCheckedChange={setFKunTlf} />
                Kun med telefon
              </label>
              <div className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
                {filtered.filter((r) => !r.overtaget_at).length} af {total}
                {antalOvertaget > 0 && <span className="text-xs">+{antalOvertaget} overtaget</span>}
                <Button size="sm" variant="outline" onClick={eksporterCsv}>
                  <Download className="h-4 w-4 mr-1" /> CSV
                </Button>
              </div>
            </div>
          </Card>

          {visSalesbot && (
            <Card className="p-3 mb-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="text-sm font-medium">SalesBot</span>
                {sbStatus.isError ? (
                  <span className="text-sm text-destructive">SalesBots status kunne ikke hentes.</span>
                ) : (
                  <SalesbotHandlinger
                    status={sbStatus.data}
                    valgte={rows.filter((r) => valgt.has(r.id)).map((r) => ({ id: r.id, harOplaeg: !!r.oplaeg?.trim() }))}
                    onBestilt={() => { setValgt(new Set()); void sbStatus.refetch(); }}
                  />
                )}
              </div>
            </Card>
          )}
          <Card className="overflow-auto max-h-[calc(100vh-260px)] [&>div]:overflow-visible">
              <Table
                className="table-fixed"
                style={{ minWidth: (skjulSaelgerKolonne ? 980 : 1090) + (erIntern ? 230 : 0) + (visSalesbot ? 40 : 0) }}
              >
                <colgroup>
                  {visSalesbot && <col className="w-[40px]" />}
                  <col className="w-[240px]" />
                  {erIntern && <col className="w-[230px]" />}
                  <col className="w-[170px]" />
                  <col className="w-[170px]" />
                  <col className="w-[80px]" />
                  {!skjulSaelgerKolonne && <col className="w-[110px]" />}
                  <col className="w-[220px]" />
                  <col className="w-[100px]" />
                  <col />
                </colgroup>
                <TableHeader className="sticky top-0 z-10 bg-card [&_th]:bg-card">
                  <TableRow>
                    {visSalesbot && (
                      <TableHead className="px-2">
                        <Checkbox
                          aria-label="Vælg alle viste emner"
                          checked={filtered.length > 0 && filtered.every((r) => valgt.has(r.id))}
                          onCheckedChange={(v) => setValgt(v === true ? new Set(filtered.map((r) => r.id)) : new Set())}
                        />
                      </TableHead>
                    )}
                    <SortableHead
                      label="Virksomhed"
                      k="company"
                      sortKey={sortKey}
                      sortDir={sortDir}
                      onSort={toggleSort}
                    />
                    {erIntern && <TableHead>Grund til at ringe</TableHead>}
                    <TableHead>Telefon / e-mail</TableHead>
                    <TableHead>Kontaktperson</TableHead>
                    <SortableHead
                      label="Ansatte"
                      k="employees"
                      sortKey={sortKey}
                      sortDir={sortDir}
                      onSort={toggleSort}
                    />
                    {!skjulSaelgerKolonne && (
                      <SortableHead
                        label="Sælger"
                        k="seller"
                        sortKey={sortKey}
                        sortDir={sortDir}
                        onSort={toggleSort}
                      />
                    )}
                    <SortableHead label="Status" k="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                    <SortableHead label="Prioritet" k="priority" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                    <SortableHead
                      label="Opfølgning / note"
                      k="followup"
                      sortKey={sortKey}
                      sortDir={sortDir}
                      onSort={toggleSort}
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={(skjulSaelgerKolonne ? 8 : 9) + (erIntern ? 1 : 0) + (visSalesbot ? 1 : 0)}
                        className="text-center text-sm text-muted-foreground py-12"
                      >
                        Ingen virksomheder matcher filtrene.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filtered.map((r) => {
                      const overdue =
                        r.next_followup_date && r.next_followup_date < today;
                      const statusTekstFull = statusTekst(r.status, r.status_aarsag, r.antal_forsoeg) + (r.agent_code ? ` · Agent ${r.agent_code}` : "");
                      return (
                        <TableRow key={r.id} className={r.overtaget_at ? "text-muted-foreground bg-muted/40 [&_a]:text-muted-foreground" : undefined}>
                          {visSalesbot && (
                            <TableCell className="px-2 align-top">
                              <Checkbox
                                aria-label={`Vælg ${r.company.name}`}
                                checked={valgt.has(r.id)}
                                onCheckedChange={(v) =>
                                  setValgt((gl) => {
                                    const ny = new Set(gl);
                                    if (v === true) ny.add(r.id);
                                    else ny.delete(r.id);
                                    return ny;
                                  })
                                }
                              />
                            </TableCell>
                          )}
                          <TableCell className="font-medium align-top">
                            <div className="line-clamp-2" title={r.company.name}>
                              <Link
                                to="/virksomheder/$id"
                                params={{ id: r.company_id }}
                                className="hover:underline text-primary"
                              >
                                {r.company.name}
                              </Link>
                              {isAdmin && r.tilfoejet_af_ringer && (
                                <Badge variant="secondary" className="ml-1.5 text-[10px] px-1.5 py-0 align-middle">Tilføjet af ringer{r.tilfoejet_agent_code ? ` · ${r.tilfoejet_agent_code}` : ""}</Badge>
                              )}
                              {r.company.website && (
                                <a
                                  href={webHref(r.company.website)}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={r.company.website}
                                  className="ml-1.5 inline-flex align-middle text-muted-foreground hover:text-primary"
                                >
                                  <Globe className="h-3.5 w-3.5" />
                                </a>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground font-normal min-w-0">
                              <span className="truncate">
                                {r.location_city && r.location_city !== r.company.city ? `📍 ${r.location_city}` : (r.company.city ?? "")}
                              </span>
                              <CustomerStatusBadge
                                type={r.company.customer_type}
                                variant="outline"
                                className="text-[10px] px-1.5 py-0 whitespace-nowrap shrink-0"
                              />
                            </div>
                            {erIntern && r.company.customer_type === "tidligere_kunde" && (
                              <div className="mt-0.5">
                                <Badge className="bg-warning px-1.5 py-0 text-[10px] font-medium text-warning-foreground hover:bg-warning">
                                  {tidligereKundeTekst([r.company.last_purchase_date, r.company.last_sales_date].filter(Boolean).sort().at(-1) ?? null)}
                                </Badge>
                              </div>
                            )}
                            {erIntern && overlap.has(r.company_id) && (
                              <div className="mt-0.5 text-xs font-normal text-muted-foreground truncate" title={overlap.get(r.company_id)!.navn}>
                                {overlap.get(r.company_id)!.pause ? "Overtaget fra ringeliste" : "Også på ringeliste"}: {overlap.get(r.company_id)!.navn}
                              </div>
                            )}
                            {visSalesbot && <SalesbotRaekkeStatus status={sbStatus.data} assignmentId={r.id} />}
                          </TableCell>
                          {erIntern && (
                            <TableCell className="text-xs align-top">
                              {r.anledning ? (
                                <div className="line-clamp-2 text-sm" title={r.anledning}>{r.anledning}</div>
                              ) : !r.oplaeg ? (
                                <span className="text-muted-foreground">—</span>
                              ) : null}
                              {(r.anledning_dato || sikkerKildeUrl(r.anledning_url)) && (
                                <div className="mt-0.5 flex items-center gap-2 text-muted-foreground">
                                  {r.anledning_dato && <span>{new Date(r.anledning_dato).toLocaleDateString("da-DK")}</span>}
                                  {sikkerKildeUrl(r.anledning_url) && (
                                    <a href={sikkerKildeUrl(r.anledning_url)!} target="_blank" rel="noreferrer" className="text-primary hover:underline">Kilde</a>
                                  )}
                                </div>
                              )}
                              {(r.oplaeg || r.anledning) && (
                                <Button size="sm" variant="outline" className="mt-1.5 h-7 px-2.5 text-xs" onClick={() => setOplaegRow(r)}>
                                  Oplæg
                                </Button>
                              )}
                            </TableCell>
                          )}
                          <TableCell className="text-sm align-top">
                            {(() => {
                              const n = telefonNumre(r.location_phone, r.company.phone);
                              if (!n.length) return <div className="text-xs text-muted-foreground">—</div>;
                              return n.map((t, i) => (
                                <div key={t} className={`whitespace-nowrap ${i ? "text-xs text-muted-foreground" : ""}`}>
                                  <a href={telHref(t)} className="hover:underline">{formatTelefon(t)}</a>
                                </div>
                              ));
                            })()}
                            {r.company.email && (
                              <a href={`mailto:${r.company.email}`} className="block truncate text-xs text-muted-foreground hover:underline" title={r.company.email}>{r.company.email}</a>
                            )}
                          </TableCell>
                          <TableCell className="text-sm align-top">
                            {r.kontakt ? (
                              <div title={`${r.kontakt.name}${r.kontakt.title ? ` · ${r.kontakt.title}` : ""}`}>
                                <div className="truncate">{r.kontakt.name}</div>
                                {r.kontakt.title && <div className="text-xs text-muted-foreground truncate">{r.kontakt.title}</div>}
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-sm align-top">{r.company.employees ?? "—"}</TableCell>
                          {!skjulSaelgerKolonne && (
                            <TableCell className="text-sm align-top">
                              <span className="block truncate" title={r.seller_name}>{r.seller_name}</span>
                            </TableCell>
                          )}
                          <TableCell className="align-top">
                            {r.overtaget_at ? (
                              <div className="text-sm" title={`Status før overtagelsen: ${statusTekstFull}`}>
                                <span className="font-medium break-words">Overtaget af {r.overtaget_liste}</span>
                                <span className="block text-xs">{statusTekstFull}</span>
                              </div>
                            ) : (
                            <div className="flex flex-col items-start gap-2">
                              <span
                                className="text-sm font-medium max-w-full break-words"
                                title={statusTekstFull}
                              >
                                {statusTekstFull}
                              </span>
                              <Button size="sm" variant="outline" className="h-8 px-3 text-xs" onClick={() => setUdfaldRow(r)}>
                                Registrér udfald
                              </Button>
                            </div>
                            )}
                          </TableCell>
                          <TableCell className="align-top">
                            <Select
                              value={r.priority}
                              onValueChange={(v) =>
                                onPriorityChange(r, v as PriorityLevel)
                              }
                              disabled={!!r.overtaget_at}
                            >
                              <SelectTrigger className="h-8 w-[96px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {PRIORITY_OPTIONS.map((p) => (
                                  <SelectItem key={p.value} value={p.value}>
                                    {p.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="text-xs align-top">
                            {r.next_followup_date && !r.overtaget_at ? (
                              <div className={`inline-flex items-center gap-1 whitespace-nowrap ${overdue ? "text-destructive font-medium" : ""}`}>
                                {overdue && <AlertTriangle className="h-3 w-3" />}
                                Næste: {new Date(r.next_followup_date).toLocaleDateString("da-DK")}
                              </div>
                            ) : null}
                            {r.seneste_note && (() => {
                              const linje = `${new Date(r.seneste_note.at).toLocaleDateString("da-DK")}${r.seneste_note.bruger ? ` · ${r.seneste_note.bruger}` : ""}${r.seneste_note.note ? ` · ${r.seneste_note.note}` : ""}`;
                              return <div className="line-clamp-2 text-muted-foreground" title={linje}>{linje}</div>;
                            })()}
                            {(!r.next_followup_date || r.overtaget_at) && !r.seneste_note && (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>

          </Card>
        </>
      )}

      {udfaldRow && (
        <UdfaldDialog
          listId={id}
          virksomhed={{
            company_id: udfaldRow.company_id,
            navn: udfaldRow.company.name,
            telefon: telefonNumre(udfaldRow.location_phone, udfaldRow.company.phone)[0] ?? null,
            kontakter: udfaldRow.kontakter,
          }}
          opretKontakt={async (navn, titel, telefon, email) => {
            const { data, error } = await supabase.from("contacts").insert({ company_id: udfaldRow.company_id, name: navn, title: titel, phone: telefon, email, kilde: "telemarketing" }).select("id").single();
            if (error) { toast.error(error.message); return null; }
            return data.id;
          }}
          onClose={() => setUdfaldRow(null)}
          onDone={() => { setUdfaldRow(null); setStatRefresh((n) => n + 1); void load(); }}
        />
      )}

      {oplaegRow && (
        <OplaegDialog
          virksomhed={oplaegRow.company.name}
          anledning={oplaegRow.anledning}
          anledningUrl={oplaegRow.anledning_url}
          anledningDato={oplaegRow.anledning_dato}
          oplaeg={oplaegRow.oplaeg}
          kontakt={oplaegRow.kontakt}
          onClose={() => setOplaegRow(null)}
        />
      )}

      <Dialog open={deleteOpen} onOpenChange={(o) => !o && setDeleteOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Slet kontaktliste</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Er du sikker på, at du vil slette listen <strong>{list?.name}</strong>?<br />
            Alle {total} tildelinger fjernes permanent.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Annullér
            </Button>
            <Button variant="destructive" onClick={doDelete} disabled={deleting}>
              {deleting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Slet liste
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SortableHead({
  label,
  k,
  sortKey,
  sortDir,
  onSort,
}: {
  label: string;
  k: string;
  sortKey: string;
  sortDir: "asc" | "desc";
  onSort: (k: string) => void;
}) {
  const active = sortKey === k;
  return (
    <TableHead aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onSort(k)}
        className="h-auto p-0 gap-1 hover:bg-transparent text-inherit font-medium"
      >
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${active ? "text-primary" : "text-muted-foreground/50"}`}
        />
        {active && <span className="text-xs">{sortDir === "asc" ? "↑" : "↓"}</span>}
      </Button>
    </TableHead>
  );
}
