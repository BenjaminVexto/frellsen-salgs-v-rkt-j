import { CvrDirektoerPanel } from "@/components/cvr-direktoer-panel";
import { CvrBulkSoegningDialog } from "@/components/cvr-bulk-soegning-dialog";
import { RingerVaelger } from "@/components/telemarketing/ringer-vaelger";
import { tilfoejTilListe } from "@/lib/liste-konflikter";
import { meldKonflikter } from "@/components/kontaktliste/konflikt-toast";
import { TmListeOversigt } from "@/components/telemarketing/tm-liste-oversigt";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { hentAlle } from "@/lib/hent-alle";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Loader2, Plus, Search, Users, Trash2 } from "lucide-react";
import {
  CustomerStatusBadge,
  CustomerStatusLegend,
} from "@/components/customer-status-info";
import {
  CompanyFilterBar,
  CompanyFilterPanel,
  DEFAULT_FILTERS,
  useCompanyFilter,
} from "@/components/company-filter";

import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/kontaktlister")({
  component: KontaktlisterOversigt,
});

type ListRow = {
  id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  liste_type: string;
  created_at: string;
  total: number;
  kontaktet: number;
  /** Rækker på pause (overtaget af en egen liste) – tæller ikke i total/fremdrift. */
  overtaget: number;
  sellers: { id: string; name: string }[];
};

function KontaktlisterOversigt() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [rows, setRows] = useState<ListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [cvrSearchOpen, setCvrSearchOpen] = useState(false);
  const [preselectedIds, setPreselectedIds] = useState<string[] | null>(null);
  const [navnForslag, setNavnForslag] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ListRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const isAdmin = auth.role === "admin";
  const isTm = auth.role === "telemarketing";

  const load = async () => {
    setLoading(true);
    const { data: lists } = await supabase
      .from("contact_lists")
      .select("id, name, description, is_active, liste_type, created_at")
      .order("created_at", { ascending: false });

    if (!lists) {
      setRows([]);
      setLoading(false);
      return;
    }
    const ids = lists.map((l) => l.id);
    let assigns: { contact_list_id: string; status: string; assigned_to: string | null; overtaget_at: string | null }[] = [];
    try {
      assigns = ids.length
        ? await hentAlle((fra, til) =>
            supabase
              .from("contact_list_assignments")
              .select("id, contact_list_id, status, assigned_to, overtaget_at")
              .in("contact_list_id", ids)
              .order("id")
              .range(fra, til),
          )
        : [];
    } catch (e: any) {
      toast.error("Kunne ikke hente virksomheder på listerne: " + (e?.message ?? e));
    }

    const userIds = Array.from(
      new Set((assigns ?? []).map((a) => a.assigned_to).filter(Boolean) as string[]),
    );
    const { data: profiles } = userIds.length
      ? await supabase.from("profiles").select("id, full_name").in("id", userIds)
      : { data: [] as { id: string; full_name: string }[] };
    const pMap = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));

    const out: ListRow[] = lists.map((l) => {
      const alle = (assigns ?? []).filter((a) => a.contact_list_id === l.id);
      const items = alle.filter((a) => !a.overtaget_at);
      const total = items.length;
      const kontaktet = items.filter(
        (a) => a.status !== "ny",
      ).length;
      const sellerIds = Array.from(
        new Set(items.map((a) => a.assigned_to).filter(Boolean) as string[]),
      );
      return {
        ...l,
        total,
        kontaktet,
        overtaget: alle.length - items.length,
        sellers: sellerIds.map((id) => ({ id, name: pMap.get(id) ?? "Ukendt" })),
      };
    });
    setRows(out);
    setLoading(false);
  };

  useEffect(() => {
    if (!auth.loading) load();
  }, [auth.loading]);

  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          !q ||
          r.name.toLowerCase().includes(q.toLowerCase()) ||
          (r.description ?? "").toLowerCase().includes(q.toLowerCase()),
      ),
    [rows, q],
  );

  const toggleActive = async (id: string, next: boolean) => {
    const { error } = await supabase
      .from("contact_lists")
      .update({ is_active: next })
      .eq("id", id);
    if (error) toast.error(error.message);
    else {
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, is_active: next } : r)));
      toast.success(next ? "Liste aktiveret" : "Liste deaktiveret");
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const { error: aErr } = await supabase
      .from("contact_list_assignments")
      .delete()
      .eq("contact_list_id", deleteTarget.id);
    if (aErr) {
      toast.error("Kunne ikke slette tildelinger: " + aErr.message);
      setDeleting(false);
      return;
    }
    const { error } = await supabase
      .from("contact_lists")
      .delete()
      .eq("id", deleteTarget.id);
    if (error) {
      toast.error(error.message);
      setDeleting(false);
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== deleteTarget.id));
    setDeleteTarget(null);
    setDeleting(false);
    toast.success("Kontaktliste slettet");
  };

  if (isTm) return <TmListeOversigt />;

  return (
    <div className="px-3 md:px-8 py-4 md:py-8 max-w-7xl mx-auto pb-24 md:pb-8">
      {isAdmin && <CvrDirektoerPanel />}
      <div className="flex items-center justify-between mb-4 md:mb-6 gap-3 flex-wrap">
        <div>
          <h1 className="text-xl md:text-3xl font-semibold">Kontaktlister</h1>
          <p className="text-xs md:text-sm text-muted-foreground">
            Alle kontaktlister
          </p>
        </div>
        {isAdmin && (
          <div className="flex gap-2 flex-wrap">
            <Button size="sm" onClick={() => { setPreselectedIds(null); setCreateOpen(true); }}>
              <Plus className="h-4 w-4 md:mr-2" />
              <span className="hidden md:inline">Opret ny kontaktliste</span>
              <span className="md:hidden">Ny liste</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCvrSearchOpen(true)}>
              <Search className="h-4 w-4 md:mr-2" />
              <span className="hidden md:inline">Opret liste fra CVR</span>
              <span className="md:hidden">Fra CVR</span>
            </Button>
          </div>
        )}
      </div>

      <Card className="p-3 md:p-4 mb-3 md:mb-4">
        <div className="relative md:max-w-md">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Søg lister…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9 h-10 md:h-9 text-base md:text-sm"
            type="search"
            inputMode="search"
          />
        </div>
      </Card>

      <Card>
        {loading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-muted-foreground">
            Ingen kontaktlister fundet.
          </div>
        ) : (
          <>
            {/* Mobil: kort-liste */}
            <ul className="md:hidden divide-y">
              {filtered.map((r) => {
                const pct = r.total > 0 ? Math.round((r.kontaktet / r.total) * 100) : 0;
                return (
                  <li
                    key={r.id}
                    className="p-3 active:bg-muted/50 transition-colors"
                    onClick={() =>
                      navigate({ to: "/kontaktlister/$id", params: { id: r.id } })
                    }
                  >
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-sm truncate">
                          {r.name}
                          {r.liste_type === "intern" && <Badge variant="outline" className="ml-1.5 text-[10px] px-1.5 py-0 align-middle font-normal text-muted-foreground">Egen liste</Badge>}
                        </div>
                        {r.description && (
                          <div className="text-xs text-muted-foreground line-clamp-1">
                            {r.description}
                          </div>
                        )}
                      </div>
                      <Badge variant={r.is_active ? "default" : "secondary"} className="text-[10px] shrink-0">
                        {r.is_active ? "Aktiv" : "Inaktiv"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2 mb-1.5">
                      <Progress value={pct} className="h-1.5 flex-1" />
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {r.kontaktet}/{r.total} · {pct}%{r.overtaget > 0 ? ` · +${r.overtaget} overtaget` : ""}
                      </span>
                    </div>
                    {r.sellers.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {r.sellers.slice(0, 2).map((s) => (
                          <Badge key={s.id} variant="secondary" className="text-[10px]">
                            {s.name}
                          </Badge>
                        ))}
                        {r.sellers.length > 2 && (
                          <Badge variant="outline" className="text-[10px]">
                            +{r.sellers.length - 2}
                          </Badge>
                        )}
                      </div>
                    )}
                    {isAdmin && (
                      <div className="flex items-center justify-between mt-2 pt-2 border-t">
                        <div onClick={(e) => e.stopPropagation()}>
                          <label className="flex items-center gap-2 text-xs text-muted-foreground">
                            <Switch
                              checked={r.is_active}
                              onCheckedChange={(v) => toggleActive(r.id, v)}
                            />
                            Aktiv
                          </label>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteTarget(r);
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            {/* Desktop: tabel */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Listenavn</TableHead>
                    <TableHead>Beskrivelse</TableHead>
                    <TableHead className="text-right">Virksomheder</TableHead>
                    <TableHead>Fremdrift</TableHead>
                    <TableHead>Sælgere</TableHead>
                    <TableHead>Oprettet</TableHead>
                    <TableHead>Aktiv</TableHead>
                    {isAdmin && <TableHead className="w-10"></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((r) => {
                    const pct = r.total > 0 ? Math.round((r.kontaktet / r.total) * 100) : 0;
                    return (
                      <TableRow
                        key={r.id}
                        className="cursor-pointer"
                        onClick={() =>
                          navigate({
                            to: "/kontaktlister/$id",
                            params: { id: r.id },
                          })
                        }
                      >
                        <TableCell className="font-medium">
                          {r.name}
                          {r.liste_type === "intern" && <Badge variant="outline" className="ml-2 text-[10px] px-1.5 py-0 align-middle font-normal text-muted-foreground">Egen liste</Badge>}
                        </TableCell>
                        <TableCell className="text-muted-foreground max-w-xs truncate">
                          {r.description || "—"}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {r.total}
                          {r.overtaget > 0 && <span className="ml-1 text-xs text-muted-foreground" title="På pause – overtaget af en egen liste">+{r.overtaget} overtaget</span>}
                        </TableCell>
                        <TableCell className="min-w-[160px]">
                          <div className="flex items-center gap-2">
                            <Progress value={pct} className="h-2" />
                            <span className="text-xs text-muted-foreground w-10 text-right">
                              {pct}%
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {r.sellers.length === 0 ? (
                              <span className="text-xs text-muted-foreground">Ingen</span>
                            ) : (
                              r.sellers.slice(0, 3).map((s) => (
                                <Badge key={s.id} variant="secondary" className="text-xs">
                                  {s.name}
                                </Badge>
                              ))
                            )}
                            {r.sellers.length > 3 && (
                              <Badge variant="outline" className="text-xs">
                                +{r.sellers.length - 3}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {new Date(r.created_at).toLocaleDateString("da-DK")}
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          {isAdmin ? (
                            <Switch
                              checked={r.is_active}
                              onCheckedChange={(v) => toggleActive(r.id, v)}
                            />
                          ) : (
                            <Badge variant={r.is_active ? "default" : "secondary"}>
                              {r.is_active ? "Aktiv" : "Inaktiv"}
                            </Badge>
                          )}
                        </TableCell>
                        {isAdmin && (
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                              onClick={() => setDeleteTarget(r)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </Card>

      {createOpen && (
        <OpretListeDialog
          preselectedCompanyIds={preselectedIds}
          navnForslag={navnForslag}
          onClose={() => { setCreateOpen(false); setPreselectedIds(null); setNavnForslag(""); }}
          onCreated={() => {
            setCreateOpen(false);
            setPreselectedIds(null);
            setNavnForslag("");
            load();
          }}
        />
      )}

      {isAdmin && (
        <CvrBulkSoegningDialog
          open={cvrSearchOpen}
          onOpenChange={setCvrSearchOpen}
          onImported={(ids, meta) => {
            setCvrSearchOpen(false);
            setNavnForslag(meta?.navnForslag ?? "");
            setPreselectedIds(ids);
            setCreateOpen(true);
          }}
        />
      )}

      <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Slet kontaktliste</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Er du sikker på, at du vil slette listen <strong>{deleteTarget?.name}</strong>?<br />
            Alle {deleteTarget?.total ?? 0} tildelinger fjernes permanent.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              Annullér
            </Button>
            <Button variant="destructive" onClick={confirmDelete} disabled={deleting}>
              {deleting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Slet liste
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------- Create dialog ----------
type Seller = { id: string; full_name: string };

const TABLE_PREVIEW_LIMIT = 500;

function OpretListeDialog({
  onClose,
  onCreated,
  preselectedCompanyIds,
  navnForslag,
}: {
  onClose: () => void;
  onCreated: () => void;
  preselectedCompanyIds?: string[] | null;
  navnForslag?: string;
}) {
  const [name, setName] = useState(navnForslag ?? "");
  const [purpose, setPurpose] = useState("");
  const [listeType, setListeType] = useState<"ringeliste" | "intern">("ringeliste");
  const [valgteRingere, setRingere] = useState<string[]>([]);
  // En egen liste har aldrig ringere – heller ikke hvis de blev valgt, før typen blev skiftet.
  const ringere = listeType === "intern" ? [] : valgteRingere;
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [responsibleSeller, setResponsibleSeller] = useState<string>("");
  const [step, setStep] = useState<1 | 2>(1);
  const [saving, setSaving] = useState(false);
  const [moedeModtager, setMoedeModtager] = useState<"distrikt" | "fast">("distrikt");
  const [fastSaelger, setFastSaelger] = useState("");
  const distriktTildeling = ringere.length > 0 && moedeModtager === "distrikt";

  // "Fra CVR-import": find en tidligere importbatch igen
  const [batches, setBatches] = useState<{ id: string; filename: string; company_count: number | null }[]>([]);
  const [batchId, setBatchId] = useState("");
  const [batchIds, setBatchIds] = useState<string[] | null>(null);
  const [onlyPhone, setOnlyPhone] = useState(false);
  useEffect(() => {
    supabase
      .from("import_batches")
      .select("id, filename, company_count")
      .ilike("filename", "CVR-søgning%")
      .order("created_at", { ascending: false })
      .limit(20)
      .then(({ data }) => setBatches((data ?? []) as any));
  }, []);
  useEffect(() => {
    if (!batchId) { setBatchIds(null); return; }
    let cancelled = false;
    (async () => {
      const ids: string[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("companies").select("id").eq("import_batch_id" as any, batchId).range(from, from + 999);
        if (error) { toast.error("Kunne ikke hente importen: " + error.message); break; }
        ids.push(...(data ?? []).map((x: any) => x.id));
        if (!data || data.length < 1000) break;
      }
      if (!cancelled) { setBatchIds(ids); setUserTouchedSelection(false); }
    })();
    return () => { cancelled = true; };
  }, [batchId]);

  // Shared company filter — samme komponent som /virksomheder
  const {
    filtered: filteredBase,
    loading: loadingCompanies,
    q,
    setQ,
    filters,
    setFilters,
    sellers: filterSellers,
    municipalities,
    isFilterActive,
  } = useCompanyFilter({
    isAdmin: true,
    restrictToIds: batchIds ?? preselectedCompanyIds ?? null,
  });
  const filtered = useMemo(
    () => (onlyPhone ? filteredBase.filter((c: any) => !!c.phone && String(c.phone).trim() !== "") : filteredBase),
    [filteredBase, onlyPhone],
  );

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [userTouchedSelection, setUserTouchedSelection] = useState(false);

  // First-time tip (vises max 3 gange)
  const [showTip, setShowTip] = useState(false);
  useEffect(() => {
    if (step !== 2) return;
    const seen = parseInt(
      localStorage.getItem("kontaktliste:filter-tip-seen") ?? "0",
      10,
    );
    if (seen < 3) {
      setShowTip(true);
      localStorage.setItem("kontaktliste:filter-tip-seen", String(seen + 1));
    }
  }, [step]);

  // Hent sælgere til step 1 (ansvarlig sælger)
  useEffect(() => {
    (async () => {
      const { data: roles } = await supabase
        .from("user_roles")
        .select("user_id")
        .eq("role", "saelger");
      const ids = (roles ?? []).map((r) => r.user_id);
      if (!ids.length) return;
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, full_name")
        .in("id", ids);
      setSellers(profs ?? []);
    })();
  }, []);

  // Auto-vælg alle matchede når filteret ændrer sig, indtil brugeren manuelt klikker
  useEffect(() => {
    if (userTouchedSelection) return;
    setSelectedIds(new Set(filtered.map((c) => c.id)));
  }, [filtered, userTouchedSelection]);

  const totalMatched = filtered.length;
  const previewRows = filtered.slice(0, TABLE_PREVIEW_LIMIT);

  const toggleCompany = (id: string) => {
    setUserTouchedSelection(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allMatchedSelected =
    totalMatched > 0 && filtered.every((c) => selectedIds.has(c.id));

  const toggleSelectAllMatched = (v: boolean) => {
    setUserTouchedSelection(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (v) filtered.forEach((c) => next.add(c.id));
      else filtered.forEach((c) => next.delete(c.id));
      return next;
    });
  };

  const save = async () => {
    if (!name.trim()) {
      toast.error("Listenavn er påkrævet");
      return;
    }
    if (!responsibleSeller && !distriktTildeling) {
      toast.error("Vælg en ansvarlig sælger");
      return;
    }
    if (ringere.length && moedeModtager === "fast" && !fastSaelger) {
      toast.error("Vælg sælgeren, der får møderne");
      return;
    }
    setSaving(true);
    const { data: userRes } = await supabase.auth.getUser();
    const { data: list, error } = await supabase
      .from("contact_lists")
      .insert({
        name: name.trim(),
        description: purpose.trim() || null,
        purpose: purpose.trim() || null,
        created_by: userRes.user?.id,
        liste_type: listeType,
        moede_modtager: moedeModtager,
        moede_saelger_user_id: (moedeModtager === "fast" ? fastSaelger : responsibleSeller) || null,
      } as any)
      .select("id")
      .single();
    if (error || !list) {
      toast.error(error?.message ?? "Fejl ved oprettelse");
      setSaving(false);
      return;
    }
    let ids = Array.from(selectedIds);
    // "Ønsker ikke kontakt" udelukkes altid fra kontaktlister.
    if (ids.length) {
      const spaerret = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data: sp } = await supabase.from("companies").select("id").in("id", ids.slice(i, i + 200)).eq("ikke_kontakt" as any, true);
        (sp ?? []).forEach((r: any) => spaerret.add(r.id));
      }
      if (spaerret.size) {
        ids = ids.filter((x) => !spaerret.has(x));
        toast.info(`${spaerret.size} virksomhed(er) ønsker ikke kontakt og er udeladt`);
      }
    }
    if (ringere.length) {
      await (supabase as any).from("kontaktliste_ringer").insert(ringere.map((user_id) => ({ contact_list_id: list.id, user_id })));
    }
    let udenDistrikt = 0;
    let tilfoejet = 0;
    let paaPause = 0;
    if (ids.length) {
      // Telemarketing + "distriktssælger": tildel pr. virksomhed via distriktskortet.
      // Opslaget (postnr. → flade → distrikt → sælger) sker i databasen.
      const saelgerFor = new Map<string, string | null>();
      if (distriktTildeling) {
        for (let i = 0; i < ids.length; i += 200) {
          const { data: cz, error: dErr } = await (supabase as any).rpc("distrikt_saelger_for_virksomheder", {
            _company_ids: ids.slice(i, i + 200),
          });
          if (dErr) {
            toast.error("Kunne ikke slå distriktssælger op: " + dErr.message);
            setSaving(false);
            onCreated();
            return;
          }
          (cz ?? []).forEach((c: any) => saelgerFor.set(c.company_id, c.saelger_user_id ?? null));
        }
        udenDistrikt = ids.filter((id) => !saelgerFor.get(id)).length;
      }
      const rows = ids.map((company_id) => ({
        contact_list_id: list.id,
        company_id,
        assigned_to: distriktTildeling ? (saelgerFor.get(company_id) ?? (responsibleSeller || null)) : responsibleSeller,
        status: "ny" as const,
      }));
      try {
        const res = await tilfoejTilListe(supabase, list.id, rows);
        tilfoejet = res.tilfoejet;
        paaPause = res.paaPause;
        meldKonflikter(supabase, list.id, res, { erAdmin: true, onDone: onCreated });
      } catch (e: any) {
        toast.error("Liste oprettet, men kunne ikke tildele alle: " + (e?.message ?? e));
        setSaving(false);
        onCreated();
        return;
      }
    }
    if (udenDistrikt > 0) {
      const reserve = sellers.find((s) => s.id === responsibleSeller)?.full_name;
      toast.warning(
        `${udenDistrikt} ${udenDistrikt === 1 ? "virksomhed" : "virksomheder"} kunne ikke placeres i et distrikt – tildelt ${reserve ? `reservesælger (${reserve})` : "ingen"}`,
        { duration: 15000 },
      );
    }
    toast.success(`Kontaktliste oprettet med ${tilfoejet} virksomheder${paaPause ? ` (heraf ${paaPause} på pause, fordi de står på en egen liste)` : ""}`);
    setSaving(false);
    onCreated();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {step === 1 ? "Opret kontaktliste" : "Tilføj virksomheder"}
          </DialogTitle>
        </DialogHeader>

        {step === 1 ? (
          <div className="space-y-4">
            <div>
              <Label>Listenavn *</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label>Listetype</Label>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" name="liste_type" checked={listeType === "ringeliste"} onChange={() => setListeType("ringeliste")} />
                  Ringeliste
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="liste_type" checked={listeType === "intern"} onChange={() => setListeType("intern")} />
                  Egen liste
                </label>
              </div>
            </div>

            {listeType === "ringeliste" && <RingerVaelger value={ringere} onChange={setRingere} />}
            {ringere.length > 0 && (
              <div className="space-y-2 rounded-md border p-3">
                <Label>Møder går til</Label>
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={moedeModtager === "distrikt"} onChange={() => setMoedeModtager("distrikt")} />
                    Distriktssælger ud fra postnummer
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={moedeModtager === "fast"} onChange={() => setMoedeModtager("fast")} />
                    Fast sælger
                  </label>
                </div>
                {moedeModtager === "fast" && (
                  <select
                    className="w-full border rounded-md px-3 py-2 text-sm bg-background"
                    value={fastSaelger}
                    onChange={(e) => setFastSaelger(e.target.value)}
                  >
                    <option value="">— Vælg sælger —</option>
                    {sellers.map((s) => (
                      <option key={s.id} value={s.id}>{s.full_name || "Uden navn"}</option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div>
              <Label>{distriktTildeling ? "Reservesælger (valgfri)" : "Ansvarlig sælger for denne liste *"}</Label>
              <select
                className="w-full border rounded-md px-3 py-2 text-sm bg-background mt-1"
                value={responsibleSeller}
                onChange={(e) => setResponsibleSeller(e.target.value)}
              >
                <option value="">— Vælg sælger —</option>
                {sellers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name || "Uden navn"}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-1">
                {distriktTildeling
                  ? "Hver virksomhed tildeles distriktssælgeren for sit postnummer. Reservesælgeren bruges kun, hvor postnummeret ikke ligger i et distrikt."
                  : "Alle valgte virksomheder tildeles denne sælger."}
              </p>
            </div>

            <div>
              <Label>Formål / instruktion til sælger</Label>
              <Textarea
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                rows={3}
                placeholder="Fx: Sovende kunder Jylland — fokus på reaktivering af kaffeaftale"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Vises øverst på listen når sælgeren åbner den – og som manus for telemarketing.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {showTip && (
              <div className="flex items-start justify-between gap-3 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
                <span>
                  💡 <strong>Tip:</strong> Brug filtrene til at finde de
                  rigtige virksomheder. Kundestatus beregnes automatisk ud fra
                  sidste varekøb i Visma.
                </span>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowTip(false)}
                >
                  ✕
                </button>
              </div>
            )}

            <CompanyFilterBar
              q={q}
              onQChange={setQ}
              filtersOpen={filtersOpen}
              setFiltersOpen={setFiltersOpen}
              isFilterActive={isFilterActive}
              onReset={() => setFilters(DEFAULT_FILTERS)}
              searchPlaceholder="Søg navn eller CVR…"
            />

            <CompanyFilterPanel
              open={filtersOpen}
              filters={filters}
              setFilters={setFilters}
              sellers={filterSellers}
              municipalities={municipalities}
              isAdmin={true}
            />

            <div className="flex flex-wrap items-center gap-4 text-sm">
              <div className="flex items-center gap-2">
                <Label className="whitespace-nowrap">Fra CVR-import</Label>
                <select
                  className="border rounded-md px-2 py-1 text-sm bg-background max-w-[420px]"
                  value={batchId}
                  onChange={(e) => setBatchId(e.target.value)}
                >
                  <option value="">{preselectedCompanyIds?.length ? "Netop importeret" : "Alle virksomheder"}</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.filename} ({(b.company_count ?? 0).toLocaleString("da")})
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2">
                <Checkbox checked={onlyPhone} onCheckedChange={(v) => { setOnlyPhone(!!v); setUserTouchedSelection(false); }} />
                Kun med telefonnummer
              </label>
            </div>

            <CustomerStatusLegend />

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground">
                {loadingCompanies
                  ? "Indlæser virksomheder…"
                  : `${totalMatched} virksomheder matcher dit filter${
                      totalMatched > TABLE_PREVIEW_LIMIT
                        ? ` (viser kun de første ${TABLE_PREVIEW_LIMIT} i tabellen)`
                        : ""
                    }`}
              </span>
              <span className="inline-flex items-center gap-2 font-medium">
                <Users className="h-4 w-4" />
                {selectedIds.size} valgt
              </span>
            </div>

            {!loadingCompanies && totalMatched === 0 && (
              <div className="border rounded-md p-8 text-center text-sm text-muted-foreground">
                Ingen virksomheder matchede dine filtre. Prøv at fjerne et
                eller flere filtre.
              </div>
            )}

            {totalMatched > 0 && (
              <>
                <div className="flex items-center gap-2 text-sm bg-muted/40 rounded-md p-2 border">
                  <Checkbox
                    checked={allMatchedSelected}
                    onCheckedChange={(v) => toggleSelectAllMatched(!!v)}
                  />
                  <span>
                    Vælg alle <strong>{totalMatched}</strong> virksomheder der
                    matcher dit filter
                    {totalMatched > TABLE_PREVIEW_LIMIT &&
                      " (ikke kun de viste)"}
                  </span>
                </div>
                <div className="border rounded-md max-h-80 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-10"></TableHead>
                        <TableHead>Virksomhed</TableHead>
                        <TableHead>CVR</TableHead>
                        <TableHead>By</TableHead>
                        <TableHead>Ansatte</TableHead>
                        <TableHead>Kundetype</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {previewRows.map((c) => {
                        const checked = selectedIds.has(c.id);
                        return (
                          <TableRow key={c.id}>
                            <TableCell>
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => toggleCompany(c.id)}
                              />
                            </TableCell>
                            <TableCell>{c.name}</TableCell>
                            <TableCell className="text-xs">
                              {c.cvr ?? "—"}
                            </TableCell>
                            <TableCell>{c.city ?? "—"}</TableCell>
                            <TableCell>{c.employees ?? "—"}</TableCell>
                            <TableCell className="text-xs">
                              <CustomerStatusBadge
                                type={c.customer_type}
                                variant="outline"
                                className="text-xs"
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          {step === 1 ? (
            <>
              <Button variant="ghost" onClick={onClose}>
                Annullér
              </Button>
              <Button
                onClick={() => {
                  if (!name.trim()) {
                    toast.error("Listenavn er påkrævet");
                    return;
                  }
                  if (!responsibleSeller && !distriktTildeling) {
                    toast.error("Vælg en ansvarlig sælger");
                    return;
                  }
                  if (ringere.length && moedeModtager === "fast" && !fastSaelger) {
                    toast.error("Vælg sælgeren, der får møderne");
                    return;
                  }
                  setStep(2);
                }}
              >
                Næste: Tilføj virksomheder
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setStep(1)}>
                Tilbage
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Opret liste ({selectedIds.size})
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
