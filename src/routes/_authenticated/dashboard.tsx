import { useState } from "react";
import { NytTilDig } from "@/components/nyt-til-dig";
import { hentAlle } from "@/lib/hent-alle";
import { egneListeOpfoelgninger, type Opfoelgning, type OpkaldEjer } from "@/lib/dashboard-opfoelgning";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";
import { format, parseISO } from "date-fns";
import { da } from "date-fns/locale";
import { FakturaImportAdvarsel } from "@/components/import-status";
import { AftalerTilForlaengelse } from "@/components/forlaengelse/aftaler-til-forlaengelse";
import { UgensFemKort } from "@/components/ugens-fem/ugens-fem-kort";
import { TeamOversigt } from "@/components/ugens-fem/team-oversigt";
import { hentUgensFem } from "@/lib/ugens-fem.functions";
import { beloebTekst, hilsen, koebenhavnDato, type UgensFemSvar } from "@/lib/ugens-fem";
import { getMyMonthlySales } from "@/lib/sales.functions";
import { fmtKr } from "@/lib/sales-utils";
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
  const { effectiveUserId, isImpersonating, viewAsName, viewAsUserId } = useViewAs();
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


  // Åbne emner på aktive egne lister (ikke på pause). Emner tæller ikke med i kopperne.
  const interneEmnerQuery = useQuery({
    enabled: !!userId && !isAdmin,
    queryKey: ["dashboard-interne-emner", userId],
    queryFn: async () => {
      const rows = await hentAlle<any>((f, t) =>
        supabase
          .from("contact_list_assignments")
          .select("id, status, contact_list:contact_lists!inner(id, name, liste_type, is_active)")
          .eq("assigned_to", userId!)
          .eq("contact_list.liste_type" as any, "intern")
          .eq("contact_list.is_active", true)
          .is("overtaget_at" as any, null)
          .order("id")
          .range(f, t) as any,
      );
      const lister = new Map<string, { id: string; navn: string; antal: number }>();
      for (const r of rows) {
        if (AFSLUTTET.has(r.status) || !r.contact_list) continue;
        const l = lister.get(r.contact_list.id) ?? { id: r.contact_list.id, navn: r.contact_list.name, antal: 0 };
        l.antal += 1;
        lister.set(l.id, l);
      }
      return [...lister.values()].sort((a, b) => b.antal - a.antal);
    },
  });

  const seSomUserId = isImpersonating ? (effectiveUserId ?? null) : null;
  const hentKopper = useServerFn(hentUgensFem);
  const ugensNoegle = ["ugens-fem", auth.user?.id, seSomUserId] as const;
  const ugensQuery = useQuery({
    enabled: !!userId && !isAdmin,
    queryKey: ugensNoegle,
    queryFn: () => hentKopper({ data: { seSomUserId } }),
  });

  const salgFn = useServerFn(getMyMonthlySales);
  const salgQuery = useQuery({
    enabled: !!userId,
    queryKey: ["my-month-sales", viewAsUserId, isAdmin, afdelingFilter],
    queryFn: () => salgFn({ data: { viewAsUserId, teamScope: isAdmin, afdelingNr: afdelingFilter } }),
  });

  const fornavn = isImpersonating ? (viewAsName?.split(" ")[0] ?? null) : auth.fullName ? (auth.fullName.split(" ")[0] ?? null) : null;
  const iDag = ugensQuery.data?.today ?? koebenhavnDato(new Date());
  const maaned = (
    <MaanedIndtilNu
      team={isAdmin}
      salg={salgQuery.data ? { kunder: salgQuery.data.companies, omsaetning: salgQuery.data.revenue } : null}
      fejl={salgQuery.isError}
      varme={hotOppsQuery.data?.length ?? null}
      lister={listsQuery.data?.length ?? null}
    />
  );

  return (
    <div className="bg-forside min-h-screen -mt-12 pt-12 md:mt-0 md:pt-0">
      <div className="px-4 sm:px-6 md:px-10 py-6 md:py-10 max-w-7xl mx-auto pb-24 md:pb-12">
        {auth.role === "admin" && !isImpersonating && <div className="mb-5"><FakturaImportAdvarsel /></div>}

        <header className="mb-6 md:mb-8 max-w-4xl">
          <p className="text-sm text-muted-foreground">{hilsen(fornavn, iDag)}</p>
          <h1 className="mt-2 font-display font-bold text-foreground text-[34px] leading-[1.08] md:text-[52px] md:leading-[1.04] text-balance">
            {isAdmin ? "Sådan går det med ugens fem." : ugensQuery.isError ? "Ugens fem kunne ikke hentes." : (ugensQuery.data?.overskrift ?? "\u00a0")}
          </h1>
        </header>

        {auth.user && <NytTilDig seSomUserId={seSomUserId} kanAendre={!isImpersonating} />}

        {isAdmin ? (
          <div className="space-y-8 [&>*]:min-w-0">
            <TeamOversigt afdelingNr={afdelingFilter} />
            {userId && <AftalerTilForlaengelse userId={userId} afdelingNr={afdelingFilter} />}
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_300px] [&>*]:min-w-0 border-t border-border pt-6">
              <Kalender titel="Opfølgninger (team)" items={opfoelgninger} today={today} loading={followupsQuery.isLoading} error={followupsQuery.isError} vis={8} />
              {maaned}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-8 lg:gap-10 lg:grid-cols-[minmax(0,1fr)_300px] [&>*]:min-w-0 items-start">
            <div className="space-y-8 min-w-0">
              {ugensQuery.isLoading ? (
                <div className="rounded-2xl bg-card p-6"><div className="h-40 rounded bg-muted/60 animate-pulse" /></div>
              ) : ugensQuery.isError || !ugensQuery.data ? (
                <div className="rounded-2xl bg-card p-6" role="alert">
                  <p className="text-sm text-destructive">Ugens fem kunne ikke hentes, så kopperne vises ikke.</p>
                  <button type="button" onClick={() => ugensQuery.refetch()} className="mt-2 text-sm font-medium text-primary underline underline-offset-4">Prøv igen</button>
                </div>
              ) : (
                <>
                  <UgensFemKort data={ugensQuery.data} userId={auth.user!.id} kanAendre={!isImpersonating} queryKey={ugensNoegle} />
                  <NaesteIKoe data={ugensQuery.data} />
                </>
              )}
            </div>

            <aside className="min-w-0 divide-y divide-border [&>section]:py-5 [&>section:first-child]:pt-0">
              {ugensQuery.data && (
                <section>
                  <h2 className="font-display text-lg font-bold text-foreground">Tag dem, før de udløber</h2>
                  <p className="mt-1 text-sm text-foreground tabular-nums">
                    {ugensQuery.data.perioder["0-90"]} {ugensQuery.data.perioder["0-90"] === 1 ? "kunde" : "kunder"} udløber inden for 90 dage og{" "}
                    {ugensQuery.data.perioder["91-180"]} om 3-6 måneder.
                  </p>
                  <Link to="/aftaler" search={{ fane: "forlaenges", perioder: "0-90,91-180" }} className="mt-1 inline-block text-sm font-medium text-primary underline underline-offset-4">
                    Se dem på listen
                  </Link>
                </section>
              )}
              <section>
                <Kalender titel="Din kalender" items={opfoelgninger} today={today} loading={followupsQuery.isLoading} error={followupsQuery.isError} vis={5} />
              </section>
              {((interneEmnerQuery.data?.length ?? 0) > 0 || mineEmner.length > 0) && (
                <section>
                  <h2 className="font-display text-lg font-bold text-foreground">Nye emner</h2>
                  {(interneEmnerQuery.data ?? []).map((l) => (
                    <p key={l.id} className="mt-1 text-sm text-foreground">
                      {l.antal} {l.antal === 1 ? "åbent emne" : "åbne emner"} på{" "}
                      <Link to="/kontaktlister/$id" params={{ id: l.id }} className="font-medium text-primary underline underline-offset-4">{l.navn}</Link>
                    </p>
                  ))}
                  {mineEmner.length > 0 && <MineEmner emner={mineEmner} />}
                </section>
              )}
              <section>{maaned}</section>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

/** Afsluttede statusser på en kontaktliste (som _liste_status_klasse i databasen). */
const AFSLUTTET = new Set(["ikke_interesseret", "ikke_relevant", "forkert_nummer", "ikke_opnaaet", "oensker_ikke_kontakt", "vundet", "tabt"]);

function NaesteIKoe({ data }: { data: UgensFemSvar }) {
  return (
    <section aria-labelledby="naeste-titel">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-b border-border pb-2">
        <h2 id="naeste-titel" className="font-display text-lg font-bold text-foreground">Næste i køen</h2>
        <Link to="/aftaler" search={{ fane: "forlaenges" }} className="text-sm font-medium text-primary underline underline-offset-4">Se alle {data.listeAntal}</Link>
      </div>
      {data.naeste.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">Der står ingen i køen efter ugens kunder.</p>
      ) : (
        <ul>
          {data.naeste.map((k) => (
            <li key={k.companyId} className="border-b border-border last:border-0">
              <Link to="/virksomheder/$id" params={{ id: k.companyId }} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 hover:bg-card/60 -mx-2 px-2 rounded-md">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {k.navn}
                    {k.by ? <span className="font-normal text-muted-foreground"> · {k.by}</span> : null}
                  </span>
                  <span className={`block truncate text-xs ${k.udloebet ? "text-destructive" : "text-muted-foreground"}`}>
                    {k.maskiner} {k.maskiner === 1 ? "maskine" : "maskiner"} · {k.udloeb}
                  </span>
                </span>
                <span className="text-sm tabular-nums text-foreground whitespace-nowrap">{beloebTekst(k.omsaetning)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** "<måned> indtil nu" som almindelig tekst med links. Ingen sammenligning med sidste år. */
function MaanedIndtilNu({ team, salg, fejl, varme, lister }: { team: boolean; salg: { kunder: number; omsaetning: number } | null; fejl: boolean; varme: number | null; lister: number | null }) {
  const md = format(new Date(), "MMMM", { locale: da });
  return (
    <section aria-labelledby="maaned-titel">
      <h2 id="maaned-titel" className="font-display text-lg font-bold text-foreground">{md.charAt(0).toUpperCase() + md.slice(1)} indtil nu</h2>
      <ul className="mt-1 space-y-1 text-sm text-foreground">
        <li className="tabular-nums">
          {fejl ? <span className="text-destructive">Månedens salg kunne ikke hentes.</span> : salg ? (
            <>
              {salg.kunder.toLocaleString("da-DK")} {salg.kunder === 1 ? "kunde" : "kunder"} med køb · {fmtKr(salg.omsaetning)} i omsætning{team ? " (team)" : ""}
            </>
          ) : "Henter …"}
        </li>
        <li>
          <Link to="/salgsmuligheder" className="font-medium text-primary underline underline-offset-4">{varme ?? "…"} {varme === 1 ? "varm mulighed" : "varme muligheder"}</Link>
        </li>
        <li>
          <Link to="/kontaktlister" className="font-medium text-primary underline underline-offset-4">{lister ?? "…"} {lister === 1 ? "kontaktliste" : "kontaktlister"}</Link>
        </li>
      </ul>
    </section>
  );
}

/** Dagens og overskredne opfølgninger: dagens først, derefter de ældste overskredne. */
function Kalender({ titel, items, today, loading, error, vis }: { titel: string; items: any[]; today: string; loading: boolean; error: boolean; vis: number }) {
  const [alle, setAlle] = useState(false);
  const iDag = items.filter((i) => i.next_followup_date === today).length;
  const overskredne = items.length - iDag;
  const viste = alle ? items : items.slice(0, vis);
  return (
    <div>
      <h2 className="font-display text-lg font-bold text-foreground">{titel}</h2>
      <p className="text-xs text-muted-foreground">
        {loading ? "Henter …" : error ? "" : `${iDag} i dag · ${overskredne} ${overskredne === 1 ? "overskredet" : "overskredne"}`}
      </p>
      {error ? (
        <p className="mt-1 text-sm text-destructive" role="alert">Opfølgningerne kunne ikke hentes. Prøv at genindlæse siden.</p>
      ) : !loading && items.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">Ingen opfølgninger i dag og ingen overskredne.</p>
      ) : (
        <ul className="mt-1">
          {viste.map((item) => {
            if (!item.company?.id) return null;
            const erIDag = item.next_followup_date === today;
            return (
              <li key={item.id} className="border-b border-border last:border-0">
                <Link to="/virksomheder/$id" params={{ id: item.company.id }} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2 hover:bg-card/60 -mx-2 px-2 rounded-md">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">{item.company.name ?? "Ukendt"}</span>
                    <span className="block truncate text-xs text-muted-foreground">{item.next_action_note ?? "Ingen note"}</span>
                  </span>
                  <span className={`text-xs whitespace-nowrap font-medium ${erIDag ? "text-foreground" : "text-destructive"}`}>
                    {erIDag ? "I dag" : format(parseISO(item.next_followup_date), "d. MMM", { locale: da })}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {items.length > vis && (
        <button type="button" onClick={() => setAlle((v) => !v)} className="mt-1 py-1.5 text-sm font-medium text-primary underline underline-offset-4">
          {alle ? "Vis færre" : `Vis alle ${items.length}`}
        </button>
      )}
    </div>
  );
}

type MitEmne = {
  id: string;
  name: string | null;
  status: string;
  ansatte_estimat: number | null;
  company: { id: string; name: string } | null;
};

function MineEmner({ emner }: { emner: MitEmne[] }) {
  return (
    <div className="mt-2">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2">
        <h3 className="text-sm font-semibold text-foreground">Nye emner til dig ({emner.length})</h3>
        <Link to="/salgsmuligheder" className="text-xs text-muted-foreground hover:underline">Se i Salgsmuligheder</Link>
      </div>
      <ul className="mt-1 text-sm">
        {emner.map((o) => (
          <li key={o.id} className="border-b border-border py-1.5 last:border-0">
            {o.company?.id ? (
              <Link to="/virksomheder/$id" params={{ id: o.company.id }} className="font-medium hover:underline">{o.company.name}</Link>
            ) : (
              <span className="font-medium">{o.company?.name}</span>
            )}
            <div className="truncate text-xs text-muted-foreground">
              {o.name}
              {o.ansatte_estimat != null ? ` · ~${o.ansatte_estimat} ansatte` : ""}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
