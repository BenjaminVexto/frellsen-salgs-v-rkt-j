import { useState } from "react";
import { hentAlle } from "@/lib/hent-alle";
import { egneListeOpfoelgninger, type Opfoelgning, type OpkaldEjer } from "@/lib/dashboard-opfoelgning";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  CalendarCheck,
  Flame,
  ListChecks,
  Building2,
  ArrowRight,
  FileText,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { format, isToday, parseISO, addDays } from "date-fns";
import { da } from "date-fns/locale";
import { FakturaImportAdvarsel } from "@/components/import-status";
import { PersonalGreeting } from "@/components/sales/personal-greeting";
import { MyMonthZone } from "@/components/sales/my-month-zone";
import { AftalerTilForlaengelse } from "@/components/forlaengelse/aftaler-til-forlaengelse";
export const Route = createFileRoute("/_authenticated/dashboard")({
  component: DashboardPage,
  head: () => ({ meta: [
    { title: "Mit overblik — Frellsen Salgsoversigt" },
    { name: "description", content: "Egne opfølgninger, salgsmuligheder og kundesignaler i Frellsen CRM." },
    { property: "og:title", content: "Mit overblik — Frellsen Salgsoversigt" },
    { property: "og:description", content: "Egne opfølgninger og kundesignaler i Frellsen CRM." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});


function DashboardPage() {
  const auth = useAuth();
  const { afdelingFilter } = useAfdeling();
  const { effectiveUserId, isImpersonating, viewAsName } = useViewAs();
  const userId = effectiveUserId ?? auth.user?.id;

  const today = new Date().toISOString().slice(0, 10);

  // Mens admin "ser som" sælger, opfører dashboardet sig som om brugeren ikke er admin
  // (så de samme seller-scoping-filtre gælder).
  // Salgssupport behandles som admin: team-bredt overblik på tværs af sælgere.
  const isSupport = auth.role === "salgssupport";
  const isAdmin = (auth.role === "admin" || isSupport) && !isImpersonating;

  const followupsQuery = useQuery({
    enabled: !!userId,
    queryKey: ["dashboard-followups", userId, isAdmin, afdelingFilter],
    queryFn: async () => {
      if (!userId) return [];
      const assignments = await hentAlle((from, to) => {
        let q = supabase
        .from("contact_list_assignments")
        .select(
          "id, company_id, contact_list_id, status, priority, next_followup_date, next_action_note, assigned_to, company:companies!inner(id, name, city, afdeling_nr)"
        )
        .not("next_followup_date", "is", null)
        .is("overtaget_at" as any, null) // på pause (overtaget af egen liste) er ikke en opfølgning
        .order("id");
      if (!isAdmin) q = q.eq("assigned_to", userId);
      if (afdelingFilter != null) q = q.eq("company.afdeling_nr", afdelingFilter);
      return q.range(from, to) as any;
      });
      let listRows = assignments as Array<Opfoelgning & { company_id: string; contact_list_id: string; status: string }>;
      if (!isAdmin && listRows.length) {
        const logs: OpkaldEjer[] = [];
        const ids = [...new Set(listRows.map((r) => r.company_id))];
        for (let i = 0; i < ids.length; i += 150) {
          logs.push(...await hentAlle<OpkaldEjer>((from, to) => supabase.from("kontaktliste_opkald")
            .select("company_id,contact_list_id,user_id,rolle,udfald")
            .in("company_id", ids.slice(i, i + 150)).order("created_at", { ascending: false }).order("id")
            .range(from, to) as any));
        }
        listRows = egneListeOpfoelgninger(listRows, logs, userId);
      }
      const ownActivities = await hentAlle<any>((from, to) => {
        let q = supabase.from("activities").select("id,note,next_followup_date,contact_list_assignment_id,company:companies!inner(id,name,city,afdeling_nr)")
          .not("next_followup_date", "is", null).order("id");
        if (!isAdmin) q = q.eq("created_by", userId);
        if (afdelingFilter != null) q = q.eq("company.afdeling_nr", afdelingFilter);
        return q.range(from, to) as any;
      });
      const assignmentIds = new Set(listRows.map((r) => r.id));
      const activities: Opfoelgning[] = ownActivities
        .filter((a) => !a.contact_list_assignment_id || !assignmentIds.has(a.contact_list_assignment_id))
        .map((a) => ({ id: `activity:${a.id}`, company: a.company, next_followup_date: a.next_followup_date, next_action_note: a.note }));
      return [...listRows, ...activities].sort((a, b) => (a.next_followup_date ?? "").localeCompare(b.next_followup_date ?? ""));
    },
  });

  const hotOppsQuery = useQuery({
    enabled: !!userId,
    queryKey: ["dashboard-hot-opps", userId, isAdmin, afdelingFilter],
    queryFn: async () => {
      let q = supabase
        .from("sales_opportunities")
        .select(
          "id, name, status, estimated_value, next_followup_date, company:companies(id, name, afdeling_nr)"
        )
        .in("status_v2" as never, ["tilbud_sendt", "moede_booket"] as never)
        .order("next_followup_date", { ascending: true, nullsFirst: false });
      if (!isAdmin) q = q.eq("assigned_to", userId!);
      const { data, error } = await q;
      if (error) throw error;
      // Uden virksomhed: vises efter ejer/sælger (filtret ovenfor), ikke afdeling.
      return (data ?? []).filter(
        (o: any) => afdelingFilter == null || !o.company || o.company.afdeling_nr === afdelingFilter,
      );
    },
  });

  const listsQuery = useQuery({
    enabled: !!userId,
    queryKey: ["dashboard-lists", userId, isAdmin, afdelingFilter],
    queryFn: async () => {
      // hent unikke kontaktlister via assignments (team-bredt for admin/support)
      const assignments = await hentAlle((f, t) => {
        let q = supabase
          .from("contact_list_assignments")
          .select("contact_list_id, status, contact_list:contact_lists(id, name, is_active), company:companies!inner(afdeling_nr)")
          .is("overtaget_at" as any, null);
        if (!isAdmin) q = q.eq("assigned_to", userId!);
        if (afdelingFilter != null) q = q.eq("company.afdeling_nr", afdelingFilter);
        return q.order("id").range(f, t) as any;
      });

      const byList = new Map<
        string,
        { id: string; name: string; total: number; progressed: number }
      >();
      (assignments ?? []).forEach((a: any) => {
        const list = a.contact_list;
        if (!list || !list.is_active) return;
        const entry = byList.get(list.id) ?? {
          id: list.id,
          name: list.name,
          total: 0,
          progressed: 0,
        };
        entry.total += 1;
        if (a.status && a.status !== "ny") {
          entry.progressed += 1;
        }
        byList.set(list.id, entry);
      });
      return Array.from(byList.values());
    },
  });


  const expiringDocsQuery = useQuery({
    enabled: !!userId,
    queryKey: ["dashboard-expiring-agreements", userId, isAdmin, afdelingFilter],
    queryFn: async () => {
      const in90 = new Date();
      in90.setDate(in90.getDate() + 90);
      const to = in90.toISOString().slice(0, 10);

      // Ikke-admin: begræns til brugerens egne tildelte virksomheder
      let allowedCompanyIds: string[] | null = null;
      if (!isAdmin) {
        const PAGE = 1000;
        const ids: string[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase
            .from("companies")
            .select("id")
            .eq("assigned_to", userId!)
            .range(from, from + PAGE - 1);
          if (error) throw error;
          const page = data ?? [];
          for (const c of page as any[]) ids.push(c.id);
          if (page.length < PAGE) break;
        }
        allowedCompanyIds = ids;
        if (!ids.length) {
          return { customers: [], prospects: [] };
        }
      }

      const CHUNK = 150;
      async function fetchInChunks<T>(
        ids: string[],
        queryFn: (slice: string[]) => PromiseLike<{ data: T[] | null; error: any }>,
      ): Promise<T[]> {
        const out: T[] = [];
        for (let i = 0; i < ids.length; i += CHUNK) {
          const slice = ids.slice(i, i + CHUNK);
          const { data, error } = await queryFn(slice);
          if (error) throw error;
          out.push(...((data ?? []) as T[]));
        }
        return out;
      }

      let docsData: any[];
      let compData: any[];

      if (allowedCompanyIds) {
        [docsData, compData] = await Promise.all([
          fetchInChunks<any>(allowedCompanyIds, (slice) =>
            supabase
              .from("company_documents")
              .select("id, filename, document_type, expires_at, company_id, companies(id, name, city)")
              .not("expires_at", "is", null)
              .gte("expires_at", today)
              .lte("expires_at", to)
              .in("company_id", slice),
          ),
          fetchInChunks<any>(allowedCompanyIds, (slice) =>
            supabase
              .from("competitor_assignments")
              .select(
                "id, contract_expires_at, company_id, competitor_id, competitors(name), companies(id, name, city)",
              )
              .not("contract_expires_at", "is", null)
              .is("afsluttet_dato", null)
              .gte("contract_expires_at", today)
              .lte("contract_expires_at", to)
              .in("company_id", slice),
          ),
        ]);
        docsData = docsData.sort((a, b) =>
          String(a.expires_at).localeCompare(String(b.expires_at)),
        );
        compData = compData.sort((a, b) =>
          String(a.contract_expires_at).localeCompare(String(b.contract_expires_at)),
        );
      } else {
        let docsQ = supabase
          .from("company_documents")
          .select("id, filename, document_type, expires_at, company_id, companies!inner(id, name, city, afdeling_nr)")
          .not("expires_at", "is", null)
          .gte("expires_at", today)
          .lte("expires_at", to)
          .order("expires_at", { ascending: true });
        let compQ = supabase
          .from("competitor_assignments")
          .select(
            "id, contract_expires_at, company_id, competitor_id, competitors(name), companies!inner(id, name, city, afdeling_nr)",
          )
          .not("contract_expires_at", "is", null)
          .is("afsluttet_dato", null)
          .gte("contract_expires_at", today)
          .lte("contract_expires_at", to)
          .order("contract_expires_at", { ascending: true });
        if (afdelingFilter != null) {
          docsQ = docsQ.eq("companies.afdeling_nr", afdelingFilter);
          compQ = compQ.eq("companies.afdeling_nr", afdelingFilter);
        }
        const [docsRes, compRes] = await Promise.all([docsQ, compQ]);
        if (docsRes.error) throw docsRes.error;
        if (compRes.error) throw compRes.error;
        docsData = docsRes.data ?? [];
        compData = compRes.data ?? [];
      }

      const customers = docsData.map((d: any) => ({
        kind: "doc" as const,
        id: `doc-${d.id}`,
        date: d.expires_at as string,
        companyId: d.company_id as string,
        companyName: d.companies?.name ?? "Ukendt",
        title: d.filename as string,
        subtitle: d.document_type as string,
      })).slice(0, 10);
      const prospects = compData.map((c: any) => ({
        kind: "competitor" as const,
        id: `comp-${c.id}`,
        date: c.contract_expires_at as string,
        companyId: c.company_id as string,
        companyName: c.companies?.name ?? "Ukendt",
        title: c.competitors?.name ?? "Konkurrent",
        subtitle: "Konkurrentaftale",
      })).slice(0, 10);

      return { customers, prospects };
    },
  });

  const mineEmnerQuery = useQuery({
    enabled: !!userId,
    queryKey: ["dashboard-mine-emner", userId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sales_opportunities")
        .select("id, name, status, ansatte_estimat, company:companies(id, name)")
        .eq("assigned_to", userId)
        .eq("status", "emne")
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as MitEmne[];
    },
  });
  const mineEmner = mineEmnerQuery.data ?? [];

  // Dagens opfølgninger først, derefter de overskredne med den ældste først.
  const overdue = (followupsQuery.data ?? []).filter(
    (f) => f.next_followup_date && f.next_followup_date < today
  );
  const todays = (followupsQuery.data ?? []).filter(
    (f) => f.next_followup_date === today
  );

  const opfoelgninger = [...todays, ...overdue];
  const expiringProspects = expiringDocsQuery.data?.prospects ?? [];

  return (
    <div className="px-3 sm:px-4 md:px-8 py-4 sm:py-6 md:py-8 max-w-7xl mx-auto pb-24 md:pb-8">
      {auth.role === "admin" && !isImpersonating && <FakturaImportAdvarsel />}
      <PersonalGreeting firstName={auth.fullName ? auth.fullName.split(" ")[0] : null} followupsToday={todays.length} />

      {/* 2. AFTALER DER SKAL FORLÆNGES — det vigtigste på forsiden */}
      {userId && (
        <div className="mb-6 md:mb-8 min-w-0">
          <AftalerTilForlaengelse userId={userId} afdelingNr={afdelingFilter} />
        </div>
      )}

      {/* 3. OPFØLGNINGER + NYE EMNER */}
      <div
        className={`grid grid-cols-1 [&>*]:min-w-0 gap-4 md:gap-6 mb-6 md:mb-8 items-start ${
          mineEmner.length > 0 ? "md:grid-cols-2" : ""
        }`}
      >
        <OpfoelgningerCard
          title={isAdmin ? "Opfølgninger (team)" : "Mine opfølgninger"}
          items={opfoelgninger}
          today={today}
          loading={followupsQuery.isLoading}
          error={followupsQuery.isError}
        />
        {mineEmner.length > 0 && <MineEmnerCard emner={mineEmner} />}
      </div>

      {/* 4. MÅNEDENS TAL */}
      <div className="mb-4 md:mb-6">
        <MyMonthZone teamScope={isAdmin} />
      </div>

      {/* 4. KOMPAKT TÆLLER-RÆKKE */}
      <div className="grid gap-2 sm:gap-3 grid-cols-2 lg:grid-cols-3">
        <CompactStat
          to="/virksomheder"
          icon={<Flame className="h-4 w-4" />}
          tone="warning"
          title={isAdmin ? "Varme muligheder" : "Varme muligheder"}
          count={hotOppsQuery.data?.length ?? 0}
          loading={hotOppsQuery.isLoading}
        />
        <CompactStat
          to="/kontaktlister"
          icon={<ListChecks className="h-4 w-4" />}
          tone="primary"
          title={isAdmin ? "Kontaktlister" : "Mine kontaktlister"}
          count={listsQuery.data?.length ?? 0}
          loading={listsQuery.isLoading}
        />
        <CompactStat
          to="/virksomheder"
          icon={<FileText className="h-4 w-4" />}
          tone="warning"
          title="Emner – konkurrentaftaler"
          count={expiringProspects.length}
          loading={expiringDocsQuery.isLoading}
        />
      </div>



    </div>
  );
}

function CompactStat({
  to,
  icon,
  tone,
  title,
  count,
  loading,
}: {
  to: string;
  icon: React.ReactNode;
  tone: "destructive" | "success" | "warning" | "primary";
  title: string;
  count: number;
  loading?: boolean;
}) {
  const toneStyles: Record<string, string> = {
    destructive: "bg-destructive/10 text-destructive",
    success: "bg-success/10 text-success",
    warning: "bg-warning/15 text-warning-foreground",
    primary: "bg-primary/10 text-primary",
  };
  return (
    <Link
      to={to}
      className="group"
    >
      <Card className="px-3 py-2.5 sm:px-4 sm:py-3 min-h-[64px] sm:min-h-[72px] flex items-center gap-2 sm:gap-3 hover:bg-accent/40 transition-colors">
        <div className={`h-8 w-8 sm:h-9 sm:w-9 shrink-0 rounded-md flex items-center justify-center ${toneStyles[tone]}`}>
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] sm:text-xs text-muted-foreground leading-tight line-clamp-2 sm:truncate">{title}</div>
          <div className="text-sm font-semibold text-foreground tabular-nums">
            {loading ? "…" : `${count} ${count === 1 ? "post" : "poster"}`}
          </div>
        </div>
        <ArrowRight className="hidden sm:block h-4 w-4 text-muted-foreground shrink-0 group-hover:text-foreground transition-colors" />
      </Card>

    </Link>
  );
}


type MitEmne = {
  id: string;
  name: string | null;
  status: string;
  ansatte_estimat: number | null;
  company: { id: string; name: string } | null;
};

const OPFOELGNINGER_VIST = 8;

/** Dagens og overskredne opfølgninger i ét kort. */
function OpfoelgningerCard({
  title,
  items,
  today,
  loading,
  error,
}: {
  title: string;
  items: any[];
  today: string;
  loading: boolean;
  error: boolean;
}) {
  const [alle, setAlle] = useState(false);
  const count = items.length;
  const iDag = items.filter((i) => i.next_followup_date === today).length;
  const overskredne = count - iDag;
  const viste = alle ? items : items.slice(0, OPFOELGNINGER_VIST);
  return (
    <Card className="p-4 md:p-6">
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 mb-3 md:mb-4">
        <div className="h-8 w-8 sm:h-9 sm:w-9 shrink-0 rounded-md flex items-center justify-center bg-muted text-muted-foreground">
          <CalendarCheck className="h-4 w-4 sm:h-5 sm:w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-semibold text-foreground leading-tight truncate">
            {title}
          </h2>
          <p className="text-xs text-muted-foreground">
            {loading
              ? "Henter…"
              : error
                ? "Kunne ikke hentes"
                : `${iDag} i dag · ${overskredne} ${overskredne === 1 ? "overskredet" : "overskredne"}`}
          </p>
        </div>
      </div>

      <div className="min-h-[60px]">
        {loading ? (
          <div className="space-y-2">
            <div className="h-10 bg-muted/60 rounded animate-pulse" />
            <div className="h-10 bg-muted/60 rounded animate-pulse" />
          </div>
        ) : error ? (
          <p className="text-sm text-destructive py-2" role="alert">
            Opfølgningerne kunne ikke hentes. Prøv at genindlæse siden.
          </p>
        ) : count === 0 ? (
          <p className="text-sm text-muted-foreground py-2">
            Ingen opfølgninger i dag og ingen overskredne.
          </p>
        ) : (
          <div>
            {viste.map((item) => {
              const erIDag = item.next_followup_date === today;
              return (
                <FollowupRow
                  key={item.id}
                  company={item.company?.name ?? "Ukendt"}
                  meta={item.company?.city}
                  dateLabel={
                    erIDag
                      ? "I dag"
                      : format(parseISO(item.next_followup_date), "d. MMM", { locale: da })
                  }
                  note={item.next_action_note}
                  overskredet={!erIDag}
                  companyId={item.company?.id}
                />
              );
            })}
            {count > OPFOELGNINGER_VIST && (
              <button
                type="button"
                onClick={() => setAlle((v) => !v)}
                className="mt-2 w-full flex items-center justify-center gap-1 text-xs font-medium text-primary hover:underline py-2"
              >
                {alle ? (
                  <>
                    Vis færre <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    Vis alle {count} <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function FollowupRow({
  company,
  meta,
  dateLabel,
  note,
  overskredet,
  companyId,
}: {
  company: string;
  meta?: string | null;
  dateLabel: string;
  note?: string | null;
  overskredet: boolean;
  companyId?: string;
}) {
  if (!companyId) return null;
  return (
    <Link
      to="/virksomheder/$id"
      params={{ id: companyId }}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 py-2.5 border-b border-border last:border-0 hover:bg-accent/40 -mx-2 px-2 rounded-md transition-colors"
    >
      <div className="min-w-0">
        <div className="text-sm font-medium text-foreground truncate">{company}</div>
        <div className="text-xs text-muted-foreground truncate">
          {meta ? `${meta} · ` : ""}
          {note ?? "Ingen note"}
        </div>
      </div>
      <span
        className={`text-xs whitespace-nowrap ${
          overskredet ? "text-destructive font-medium" : "text-foreground font-medium"
        }`}
      >
        {dateLabel}
      </span>
    </Link>
  );
}

function statusLabel(status: string) {
  const map: Record<string, string> = {
    ny: "Ny",
    behovsafdækning: "Behovsafdækning",
    møde_demo: "Møde / demo",
    tilbud_under_udarbejdelse: "Tilbud under udarb.",
    tilbud_sendt: "Tilbud sendt",
    opfølgning: "Opfølgning",
    vundet: "Vundet",
    tabt: "Tabt",
    sat_på_pause: "På pause",
  };
  return map[status] ?? status;
}


function MineEmnerCard({ emner }: { emner: MitEmne[] }) {
  return (
    <Card className="p-4 md:p-6">
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold">Nye emner til dig ({emner.length})</h2>
        <Link to="/salgsmuligheder" className="text-xs text-muted-foreground hover:underline">
          Se i Salgsmuligheder
        </Link>
      </div>
      <ul className="divide-y text-sm">
        {emner.map((o) => (
          <li key={o.id} className="py-1.5">
            {o.company?.id ? (
              <Link to="/virksomheder/$id" params={{ id: o.company.id }} className="font-medium hover:underline">
                {o.company.name}
              </Link>
            ) : (
              <span className="font-medium">{o.company?.name}</span>
            )}
            <div className="text-xs text-muted-foreground">
              {o.name}
              {o.ansatte_estimat != null ? ` · ~${o.ansatte_estimat} ansatte` : ""}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
