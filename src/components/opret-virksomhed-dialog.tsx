import { useState, useEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { opfriskSoegegrundlag } from "@/components/company-filter/soegegrundlag-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { AlertTriangle, CheckCircle2, Loader2, Search, ArrowLeft } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useServerFn } from "@tanstack/react-start";
import { cvrLookup, type CvrCompany } from "@/lib/cvr-lookup.functions";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { Link, useNavigate } from "@tanstack/react-router";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";
import { ACTIVITY_TYPES, type ActivityTypeKey } from "@/lib/activity-types";
import { AdresseSoegning, opretLokationMedPnr } from "@/components/adresse-soegning";
import type { AdresseHit } from "@/lib/cvr-adresse.functions";

function normCvr(s: string) {
  return s.replace(/\D/g, "").slice(0, 8);
}

function isoInDays(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}


type Step = "search" | "form";

export function OpretVirksomhedDialog({ trigger }: { trigger: ReactNode }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const lookupFn = useServerFn(cvrLookup);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("search");
  const { isImpersonating, viewAsName } = useViewAs();
  const { stampAfdelingNr } = useAfdeling();

  useEffect(() => {
    if (open && isImpersonating) {
      toast.error(`Read-only — du ser som ${viewAsName ?? "en anden sælger"}. Virksomheder kan ikke oprettes.`);
      setOpen(false);
    }
  }, [open, isImpersonating, viewAsName]);


  // Søgning
  const [searchName, setSearchName] = useState("");
  const [searchLocation, setSearchLocation] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<CvrCompany[]>([]);
  const [searchDone, setSearchDone] = useState(false);
  const [existingByCvr, setExistingByCvr] = useState<Record<string, { id: string; name: string }>>({});
  const [mode, setMode] = useState<"navn" | "adresse">("navn");
  const [pendingPenhed, setPendingPenhed] = useState<AdresseHit | null>(null);

  // CVR-direkte
  const [showCvrField, setShowCvrField] = useState(false);
  const [cvrDirect, setCvrDirect] = useState("");
  const [cvrLooking, setCvrLooking] = useState(false);

  // Form (step 2)
  const [selectedFromCvr, setSelectedFromCvr] = useState(false);
  const [cvr, setCvr] = useState("");
  const [adProtection, setAdProtection] = useState(false);
  const [foundName, setFoundName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [zip, setZip] = useState("");
  const [city, setCity] = useState("");
  const [municipality, setMunicipality] = useState("");
  const [industry, setIndustry] = useState("");
  const [employees, setEmployees] = useState("");
  const [companyForm, setCompanyForm] = useState("");
  const [website, setWebsite] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [contactTitle, setContactTitle] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [directPhone, setDirectPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");

  // Aktivitet (frivillig) — registreres på virksomheden ved oprettelse
  const [actType, setActType] = useState<ActivityTypeKey>("telefonopkald");
  const [actDone, setActDone] = useState(true);
  const [actNextAction, setActNextAction] = useState("");
  const [actFollowup, setActFollowup] = useState("");

  function resetAll() {
    setStep("search");
    setSearchName(""); setSearchLocation("");
    setResults([]); setSearchDone(false); setExistingByCvr({});
    setShowCvrField(false); setCvrDirect(""); setCvrLooking(false);
    setSelectedFromCvr(false); setCvr(""); setAdProtection(false); setFoundName(null);
    setName(""); setAddress(""); setZip(""); setCity(""); setMunicipality("");
    setIndustry(""); setEmployees(""); setCompanyForm(""); setWebsite("");
    setContactPerson(""); setContactTitle(""); setContactEmail(""); setPhone(""); setDirectPhone("");
    setEmail(""); setNotes("");
    setActType("telefonopkald"); setActDone(true); setActNextAction(""); setActFollowup("");
    setMode("navn"); setPendingPenhed(null);
  }

  // Debounced søgning
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeq = useRef(0);
  useEffect(() => {
    if (step !== "search") return;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const navn = searchName.trim();
    if (navn.length < 2) {
      setResults([]); setSearchDone(false); setSearching(false);
      return;
    }
    searchTimer.current = setTimeout(async () => {
      const mySeq = ++searchSeq.current;
      setSearching(true);
      try {
        const maybeCvr = normCvr(navn);
        const isCvr = maybeCvr.length === 8;
        const res = await lookupFn({
          data: isCvr
            ? { type: "single", cvr: maybeCvr }
            : {
                type: "search",
                name: navn,
                location: searchLocation.trim() || undefined,
                size: 10,
              },
        });
        if (mySeq !== searchSeq.current) return;

        if (!res.success) {
          setResults([]); setSearchDone(true);
        } else {
          const arr = (Array.isArray(res.data) ? res.data : [res.data]) as CvrCompany[];
          setResults(arr);
          setSearchDone(true);
          // Tjek hvilke der allerede findes
          const cvrs = arr.map((c) => c.cvr).filter(Boolean);
          if (cvrs.length) {
            const { data: existing } = await supabase
              .from("companies")
              .select("id, name, cvr")
              .in("cvr", cvrs);
            const map: Record<string, { id: string; name: string }> = {};
            (existing ?? []).forEach((e: any) => {
              if (e.cvr) map[e.cvr] = { id: e.id, name: e.name };
            });
            if (mySeq === searchSeq.current) setExistingByCvr(map);
            // CVR'er der allerede er i CRM, prioriteres i P-enhedssynk-køen
            for (const e of existing ?? []) {
              if (e.cvr && /^\d{8}$/.test(e.cvr)) {
                void (supabase.rpc as any)("penhed_sync_prioriter", { _cvr: e.cvr }).then(() => {}, () => {});
              }
            }
          } else {
            setExistingByCvr({});
          }
        }
      } catch (e: any) {
        if (mySeq === searchSeq.current) {
          toast.error("CVR-søgning fejlede: " + (e?.message ?? "ukendt fejl"));
          setResults([]); setSearchDone(true);
        }
      } finally {
        if (mySeq === searchSeq.current) setSearching(false);
      }
    }, 400);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [searchName, searchLocation, step, lookupFn]);

  function applyCvrCompany(d: CvrCompany) {
    setSelectedFromCvr(true);
    setCvr(d.cvr ?? "");
    setFoundName(d.name);
    setAdProtection(!!d.ad_protection);
    setName(d.name ?? "");
    setAddress(d.address ?? "");
    setZip(d.zip ?? "");
    setCity(d.city ?? "");
    setMunicipality(d.municipality ?? "");
    setIndustry(d.main_branch_text ?? "");
    setEmployees(d.employees_interval ?? "");
    setCompanyForm(d.company_form ?? "");
    setWebsite(d.website ?? "");
    setPhone(d.phone ?? "");
    setEmail(d.email ?? "");
    setStep("form");
  }

  function pickResult(c: CvrCompany) {
    const existing = existingByCvr[c.cvr];
    if (existing) {
      toast.error("Virksomheden findes allerede");
      return;
    }
    // P-enheds-hit: virksomheden oprettes med hovedselskabets CVR-data,
    // og P-enheden bliver lokationen (samme vej som adressesøgningen).
    if (c.p_number) {
      void createFromPenhed({
        p_number: c.p_number,
        name: c.penhed_name ?? null,
        address: c.address ?? null,
        zip: c.zip ?? null,
        city: c.city ?? null,
        ansatte: null,
        kilde: "cvr",
        cvr: c.cvr,
        hoved: null,
        crm: [],
        linkedLocation: null,
      });
      return;
    }
    applyCvrCompany(c);
  }

  async function createFromPenhed(h: AdresseHit) {
    setPendingPenhed(h);
    if (h.cvr) {
      try {
        const res = await lookupFn({ data: { type: "single", cvr: h.cvr } });
        if (res.success) {
          applyCvrCompany(res.data as CvrCompany);
          return;
        }
      } catch {
        /* falder tilbage til manuel udfyldning */
      }
    }
    setSelectedFromCvr(false);
    setCvr(h.cvr ?? "");
    setName(h.hoved?.name ?? h.name ?? "");
    setAddress(h.hoved?.address ?? h.address ?? "");
    setZip(h.hoved?.zip ?? h.zip ?? "");
    setCity(h.hoved?.city ?? h.city ?? "");
    setStep("form");
  }

  function startManual() {
    setSelectedFromCvr(false);
    setCvr("");
    setFoundName(null);
    setAdProtection(false);
    setStep("form");
  }

  // Direkte CVR-opslag
  const lastDirectCvr = useRef("");
  useEffect(() => {
    const c = normCvr(cvrDirect);
    if (c.length !== 8 || c === lastDirectCvr.current) return;
    lastDirectCvr.current = c;
    (async () => {
      setCvrLooking(true);
      const { data: existing } = await supabase
        .from("companies")
        .select("id, name")
        .eq("cvr", c)
        .maybeSingle();
      if (existing) {
        toast.error(`Virksomheden findes allerede: ${existing.name}`);
        setCvrLooking(false);
        return;
      }
      try {
        const res = await lookupFn({ data: { type: "single", cvr: c } });
        if (!res.success) {
          toast.error("CVR ikke fundet i registret");
        } else {
          applyCvrCompany(res.data as CvrCompany);
        }
      } catch (e: any) {
        toast.error("CVR-opslag fejlede: " + (e?.message ?? "ukendt"));
      } finally {
        setCvrLooking(false);
      }
    })();
  }, [cvrDirect, lookupFn]);

  async function handleSave() {
    if (isImpersonating) { toast.error("Read-only — handling ikke tilladt"); return; }
    if (!name.trim()) { toast.error("Navn er påkrævet"); return; }
    if (contactEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim())) {
      toast.error("Kontaktpersonens e-mail er ikke gyldig");
      return;
    }
    setSaving(true);
    const empNum = (() => {
      if (!employees) return null;
      const n = parseInt(employees, 10);
      if (!isNaN(n)) return n;
      const parts = employees.split("_").map((p) => parseInt(p, 10));
      if (!isNaN(parts[0])) return parts.length > 1 && !isNaN(parts[1])
        ? Math.round((parts[0] + parts[1]) / 2)
        : parts[0];
      return null;
    })();
    const sources = selectedFromCvr ? ["cvr", "manuel"] : ["manuel"];
    const payload: any = {
      cvr: normCvr(cvr) || null,
      name: name.trim(),
      address: address.trim() || null,
      zip: zip.trim() || null,
      city: city.trim() || null,
      municipality: municipality.trim() || null,
      industry: industry.trim() || null,
      employees: empNum,
      phone: (directPhone.trim() || phone.trim()) || null,
      email: email.trim() || null,
      website: website.trim() || null,
      contact_person: contactPerson.trim() || null,
      sources,
      source_created_by: auth.user?.id ?? null,
      source_updated_at: new Date().toISOString(),
      assigned_to: auth.user?.id ?? null,
    };
    // Stempl eksplicit med den valgte afdeling — stol ikke på databasedefaulten.
    if (stampAfdelingNr != null) payload.afdeling_nr = stampAfdelingNr;
    const { data, error } = await supabase
      .from("companies")
      .insert(payload)
      .select("id")
      .single();
    if (error) {
      setSaving(false);
      toast.error("Kunne ikke oprette virksomhed: " + error.message);
      return;
    }
    // Kontaktpersonen gemmes som en rigtig relation (kilde crm), så den kan
    // bruges til tilbudsmodtagere, booking m.m. — ikke kun som tekstfelt.
    if (contactPerson.trim()) {
      const { error: cErr } = await supabase.from("contacts").insert({
        company_id: data.id,
        name: contactPerson.trim(),
        title: contactTitle.trim() || null,
        phone: directPhone.trim() || null,
        email: contactEmail.trim() || null,
        kilde: "crm",
      } as any);
      if (cErr) {
        toast.error("Virksomheden blev oprettet, men kontaktpersonen kunne ikke gemmes: " + cErr.message);
      }
    }
    // Første kontakt gemmes som en rigtig aktivitet på virksomheden — samme
    // struktur som "Registrér aktivitet" bruger andre steder i appen.
    const noteText = notes.trim();
    const nextAction = actNextAction.trim();
    const hasActivity = !!(noteText || (!actDone && (actFollowup || nextAction)));
    if (hasActivity && auth.user?.id) {
      const { error: actError } = await supabase.from("activities").insert({
        company_id: data.id,
        created_by: auth.user.id,
        activity_type: actType,
        note: noteText || null,
        next_action: actDone ? null : nextAction || null,
        next_followup_date: actDone ? null : actFollowup || null,
        ...(stampAfdelingNr != null ? { afdeling_nr: stampAfdelingNr } : {}),
      } as any);
      if (actError) {
        setSaving(false);
        toast.error(
          "Virksomheden blev oprettet, men aktiviteten kunne ikke gemmes: " + actError.message,
        );
        setOpen(false);
        resetAll();
        navigate({ to: "/virksomheder/$id", params: { id: data.id } });
        return;
      }
    }
    // Besøgt adresse (P-enhed) bliver virksomhedens lokation i stedet for hovedsædet.
    let hash: string | undefined;
    if (pendingPenhed && auth.user?.id) {
      try {
        const { data: prim } = await supabase
          .from("locations")
          .select("id, afdeling_nr")
          .eq("company_id", data.id)
          .eq("is_primary", true)
          .maybeSingle();
        const id = await opretLokationMedPnr({
          companyId: data.id,
          afdelingNr: (prim as any)?.afdeling_nr ?? stampAfdelingNr ?? null,
          hit: pendingPenhed,
          userId: auth.user.id,
          eksisterendeLocationId: prim?.id,
        });
        hash = `location-${id}`;
      } catch (e: any) {
        toast.error("Virksomheden er oprettet, men P-enheden kunne ikke kobles: " + (e?.message ?? ""));
      }
    }
    setSaving(false);
    void opfriskSoegegrundlag(qc);
    toast.success("Virksomhed oprettet");
    setOpen(false);
    resetAll();
    navigate({ to: "/virksomheder/$id", params: { id: data.id }, hash });
  }

  const modeToggle = (
    <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-muted mb-3">
      {([["navn", "Navn eller CVR"], ["adresse", "Adresse"]] as const).map(([k, l]) => (
        <button
          key={k}
          type="button"
          onClick={() => setMode(k)}
          className={`h-10 rounded text-sm font-medium ${mode === k ? "bg-background shadow-sm" : "text-muted-foreground"}`}
        >
          {l}
        </button>
      ))}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) resetAll(); }}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {step === "search" ? "Find virksomhed i CVR" : "Opret virksomhed"}
          </DialogTitle>
        </DialogHeader>

        {step === "search" && mode === "navn" && (
          <>
          {modeToggle}
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Tast virksomhedens navn eller CVR-nummer — tilføj by eller postnummer for at finde den hurtigere
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_220px] gap-2">
              <div className="relative">
                <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <Input
                  autoFocus
                  className="pl-9 h-12"
                  value={searchName}
                  onChange={(e) => setSearchName(e.target.value)}
                  placeholder="Virksomhedsnavn eller CVR-nr..."
                />
              </div>

              <Input
                className="h-12"
                value={searchLocation}
                onChange={(e) => setSearchLocation(e.target.value)}
                placeholder="By eller postnummer"
              />
            </div>

            {searching && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Søger i CVR-registret...
              </div>
            )}

            {!searching && searchDone && results.length === 0 && (
              <Card className="p-4 space-y-3">
                <p className="text-sm">
                  Ingen virksomheder fundet — prøv et andet søgeord eller opret manuelt uden CVR-opslag
                </p>
                <Button variant="outline" onClick={startManual}>Opret manuelt</Button>
              </Card>
            )}

            {results.length > 0 && (
              <div className="space-y-2">
                {results.map((c) => {
                  const existing = existingByCvr[c.cvr];
                  return (
                    <button
                      key={`${c.cvr}-${c.p_number ?? "h"}`}
                      type="button"
                      onClick={() => pickResult(c)}
                      className="w-full text-left min-h-[60px] p-3 rounded-md border border-border hover:bg-accent/40 transition-colors disabled:opacity-60"
                      disabled={!!existing}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold">{c.name}</span>
                            {existing && (
                              <span className="text-xs px-2 py-0.5 rounded bg-warning/15 text-warning border border-warning/30">
                                Allerede i systemet
                              </span>
                            )}
                            {c.p_number && (
                              <span className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/30">
                                Afdeling · P-nr. {c.p_number}
                              </span>
                            )}
                            {c.ad_protection && (
                              <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">
                                Reklamebeskyttet
                              </span>
                            )}
                          </div>
                          <div className="text-sm text-muted-foreground">
                            {[c.address, [c.zip, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                          </div>
                          {c.main_branch_text && (
                            <div className="text-xs text-muted-foreground mt-0.5">
                              {c.main_branch_text}
                              {c.employees_interval ? ` · ${c.employees_interval} ansatte` : ""}
                            </div>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground shrink-0">CVR {c.cvr}</div>
                      </div>
                      {existing && (
                        <div className="mt-2">
                          <Link
                            to="/virksomheder/$id"
                            params={{ id: existing.id }}
                            className="text-primary text-sm underline"
                            onClick={() => setOpen(false)}
                          >
                            Gå til virksomhedskortet
                          </Link>
                        </div>
                      )}
                    </button>
                  );
                })}
                {results.length === 10 && (
                  <p className="text-xs text-muted-foreground pt-1">
                    Viser de 10 bedste resultater. Tilføj by eller postnummer for at finde den rigtige hurtigere.
                  </p>
                )}
              </div>
            )}

            <div className="pt-2 border-t space-y-2">
              {!showCvrField ? (
                <button
                  type="button"
                  className="text-sm text-primary hover:underline"
                  onClick={() => setShowCvrField(true)}
                >
                  Kender du CVR-nummeret? Tast det direkte her
                </button>
              ) : (
                <div>
                  <Label htmlFor="cvr-direct">CVR-nummer</Label>
                  <div className="relative mt-1">
                    <Input
                      id="cvr-direct"
                      value={cvrDirect}
                      onChange={(e) => setCvrDirect(normCvr(e.target.value))}
                      placeholder="12345678"
                      inputMode="numeric"
                      maxLength={8}
                      className="h-12"
                    />
                    {cvrLooking && (
                      <Loader2 className="h-4 w-4 animate-spin absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    )}
                  </div>
                </div>
              )}
              <div>
                <Button variant="ghost" size="sm" onClick={startManual}>
                  Opret uden CVR-opslag
                </Button>
              </div>
            </div>
          </div>
          </>
        )}

        {step === "search" && mode === "adresse" && (
          <>
            {modeToggle}
            <AdresseSoegning
              onCreateNew={createFromPenhed}
              onDone={() => { setOpen(false); resetAll(); }}
            />
          </>
        )}

        {step === "form" && (
          <div className="space-y-3">
            <Button variant="ghost" size="sm" onClick={() => { setStep("search"); setPendingPenhed(null); }} className="-ml-2">
              <ArrowLeft className="h-4 w-4 mr-1" /> Tilbage til søgning
            </Button>

            {selectedFromCvr && foundName && (
              <Card className="p-3 border-success/40 bg-success/5 flex gap-2 items-start">
                <CheckCircle2 className="h-5 w-5 text-success shrink-0 mt-0.5" />
                <div className="text-sm">
                  ✅ <strong>{foundName}</strong> — data hentet fra CVR
                </div>
              </Card>
            )}

            {pendingPenhed && (
              <Card className="p-3 border-primary/40 bg-primary/5 text-sm">
                Virksomheden oprettes med hovedselskabets CVR-data. Afdelingen bliver den besøgte adresse:{" "}
                <strong>
                  {[pendingPenhed.address, [pendingPenhed.zip, pendingPenhed.city].filter(Boolean).join(" ")]
                    .filter(Boolean)
                    .join(", ")}
                </strong>{" "}
                (P-nr. {pendingPenhed.p_number}).
              </Card>
            )}


            {adProtection && (
              <Card className="p-3 border-warning/40 bg-warning/5 flex gap-2 items-start">
                <AlertTriangle className="h-5 w-5 text-warning shrink-0 mt-0.5" />
                <div className="text-sm">
                  ⚠️ Denne virksomhed har <strong>reklamebeskyttelse</strong>. Kontakt kun
                  hvis du har en eksisterende relation.
                </div>
              </Card>
            )}

            {!selectedFromCvr && (
              <>
                <Field label="Navn *" value={name} onChange={setName} />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Postnr" value={zip} onChange={setZip} />
                  <Field label="By" value={city} onChange={setCity} />
                </div>
                <Field label="Adresse" value={address} onChange={setAddress} />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Kommune" value={municipality} onChange={setMunicipality} />
                  <Field label="Virksomhedsform" value={companyForm} onChange={setCompanyForm} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Branche" value={industry} onChange={setIndustry} />
                  <Field label="Antal ansatte (interval)" value={employees} onChange={setEmployees} />
                </div>
                <Field label="Hjemmeside" value={website} onChange={setWebsite} />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="CVR-telefon" value={phone} onChange={setPhone} />
                  <Field label="Email" value={email} onChange={setEmail} type="email" />
                </div>
                <Field label="CVR-nummer (valgfrit)" value={cvr} onChange={(v) => setCvr(normCvr(v))} />
              </>
            )}

            <div className="pt-2 border-t">
              <p className="text-xs font-semibold text-muted-foreground mb-2">Kontaktperson</p>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Navn" value={contactPerson} onChange={setContactPerson} />
                <Field label="Titel" value={contactTitle} onChange={setContactTitle} />
              </div>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <Field
                  label="Direkte telefon (hvis forskellig fra CVR-telefon)"
                  value={directPhone}
                  onChange={setDirectPhone}
                />
                <Field label="Email" value={contactEmail} onChange={setContactEmail} type="email" />
              </div>
            </div>

            <div className="rounded-lg border p-3 space-y-3">
              <p className="text-xs font-semibold text-muted-foreground">
                Registrér aktivitet (frivillig)
              </p>

              <div className="flex flex-wrap gap-1.5">
                {ACTIVITY_TYPES.map((t) => {
                  const active = actType === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setActType(t.key)}
                      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                        active
                          ? `${t.bg} ${t.color} border-current font-medium`
                          : "text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <t.Icon className="h-3.5 w-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              <div>
                <Label>Note / første kontekst</Label>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  className="mt-1"
                  placeholder="Hvad skete der ved kunden?"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => { setActDone(true); setActFollowup(""); setActNextAction(""); }}
                  className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                    actDone
                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-current font-medium"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  Færdig hos kunden
                </button>
                <button
                  type="button"
                  onClick={() => setActDone(false)}
                  className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                    !actDone
                      ? "bg-orange-500/10 text-orange-600 dark:text-orange-400 border-current font-medium"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  Følg op
                </button>
              </div>

              {!actDone && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: "I morgen", days: 1 },
                      { label: "1 uge", days: 7 },
                      { label: "1 måned", days: 30 },
                    ].map((q) => (
                      <button
                        key={q.label}
                        type="button"
                        onClick={() => setActFollowup(isoInDays(q.days))}
                        className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                          actFollowup === isoInDays(q.days)
                            ? "bg-primary/10 text-primary border-current font-medium"
                            : "text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>Opfølgningsdato</Label>
                      <Input
                        type="date"
                        value={actFollowup}
                        onChange={(e) => setActFollowup(e.target.value)}
                        className="mt-1"
                      />
                    </div>
                    <Field
                      label="Næste handling"
                      value={actNextAction}
                      onChange={setActNextAction}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <Button onClick={handleSave} disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Gem virksomhed"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <div>
      <Label>{label}</Label>
      <Input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1"
      />
    </div>
  );
}
