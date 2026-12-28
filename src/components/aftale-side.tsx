import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ArrowLeft, FileText, Pencil, AlertTriangle, Upload, Loader2, Building2, Download, Search, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { da } from "date-fns/locale";
import {
  getAftaleSide,
  listAgreementCompanies,
  downloadAgreementDocument,
  uploadAgreementDocument,
  type AftaleSideData,
  type AgreementType,
} from "@/lib/agreements.functions";
import { saetKam } from "@/lib/kam.functions";
import { faneFraUrl, prislisteKilde, uploadMaal, type AftaleFane } from "@/lib/aftale-side";
import { PDFViewerDialog } from "@/components/pdf-viewer-dialog";
import { PrismatrixTable } from "@/components/prismatrix-table";
import { KamVaelger } from "@/components/kam-vaelger";
import { KamBadge } from "@/components/kam-badge";
import { SegmentBadge } from "@/components/binding-status-badge";
import { EditDialog } from "@/routes/_authenticated/aftaler.index";

/** Hvordan aftalen slås op: på sin række i CRM'et eller på sin prisgruppe i Visma. Siden er den samme. */
export type AftaleNoegle = { id: string } | { niveau: "kp1" | "kp2"; kode: string };

const TYPE_TEKST: Record<AgreementType, string> = { offentlig: "Offentlig", erhverv: "Erhverv", ski: "SKI", ukendt: "Ukendt" };

const STATUS_TEKST: Record<string, string> = {
  aktiv_kunde: "Aktiv",
  servicekunde: "Service",
  sovende_kunde: "Sovende",
  tidligere_kunde: "Tidligere",
  nyt_emne: "Emne",
};

type Company = {
  id: string;
  name: string;
  city: string | null;
  zip: string | null;
  assigned_to: string | null;
  customer_type?: string | null;
  customer_segment_1: string | null;
  customer_segment_2: string | null;
  last_purchase_date: string | null;
  seller_name: string | null;
};
const EMPTY: Company[] = [];

const dato = (d: string) => format(parseISO(d), "d. MMM yyyy", { locale: da });

/**
 * Den ene aftaleside. Alle aftaler vises ens – med overblik, aftaledokument, virksomheder og prisliste – uanset om
 * der er gemt noget på aftalen i CRM'et. Kun administratorer kan ændre; serveren afviser alle andre.
 */
export function AftaleSide({ noegle, fane, onFane }: { noegle: AftaleNoegle; fane: string | undefined; onFane: (f: AftaleFane) => void }) {
  const auth = useAuth();
  const isAdmin = auth.role === "admin";
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [gemmerKam, setGemmerKam] = useState(false);
  const getFn = useServerFn(getAftaleSide);
  const kamFn = useServerFn(saetKam);
  const q = useQuery({
    queryKey: ["aftale-side", "id" in noegle ? noegle.id : `${noegle.niveau}:${noegle.kode}`],
    queryFn: () => getFn({ data: noegle }) as Promise<AftaleSideData | null>,
  });
  const a = q.data;
  const aktivFane = faneFraUrl(fane);

  // Samme opsætning som redigeringsdialogen forventer – også når aftalen endnu ikke har en række.
  const dialogAftale = useMemo(
    () =>
      a?.id
        ? ({ ...a, id: a.id, ansvarlig_id: a.kam_id, company_count: a.konti, active_count: a.aktive, aftale_type_manuel: false } as any)
        : null,
    [a],
  );
  const dialogStart = useMemo(
    () => (a ? { name: a.name, kp1_code: a.kp1_code, kp2_code: a.kp2_code, is_public_sector: false, ansvarlig_id: a.kam_id } : undefined),
    [a],
  );

  if (q.isLoading) {
    return (
      <div className="py-20 flex justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (q.error || !a) {
    return (
      <div className="p-8 max-w-3xl mx-auto">
        <Link to="/aftaler" className="text-sm text-muted-foreground hover:underline">
          ← Alle aftaler
        </Link>
        <p className="mt-6 text-destructive">{q.error instanceof Error ? q.error.message : "Aftale ikke fundet"}</p>
      </div>
    );
  }

  const opfrisk = async () => {
    await q.refetch();
    await qc.invalidateQueries({ queryKey: ["kam-liste"] });
  };
  const enkelt = !(a.kp1_code && a.kp2_code);
  const vaelgKam = async (id: string | null) => {
    setGemmerKam(true);
    try {
      const maal = enkelt
        ? ({ type: "gruppe", niveau: a.kp2_code ? "kp2" : "kp1", kode: (a.kp2_code ?? a.kp1_code)! } as const)
        : ({ type: "aftale", id: a.id! } as const);
      await kamFn({ data: { maal, kam_user_id: id } });
      await opfrisk();
      toast.success(id ? `${a.udbud ? "Udbud" : "KAM"} er gemt` : `${a.udbud ? "Udbud" : "KAM"} er fjernet`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme");
    } finally {
      setGemmerKam(false);
    }
  };
  const pris = prislisteKilde(a);
  const kamOrd = a.udbud ? "Udbud" : "KAM";

  return (
    <div className="px-4 md:px-8 py-6 md:py-8 max-w-6xl mx-auto pb-24 md:pb-8">
      <Link to="/aftaler" className="text-sm text-muted-foreground hover:underline inline-flex items-center gap-1 mb-4">
        <ArrowLeft className="h-4 w-4" /> Alle aftaler
      </Link>

      <Card className="p-5 md:p-6 mb-4" data-testid="aftale-overblik">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 mb-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-10 w-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
              <FileText className="h-5 w-5 text-primary" />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl md:text-2xl font-semibold break-words">
                {a.name}
                {a.kode_tekst && <span className="ml-2 font-mono text-sm font-normal text-muted-foreground whitespace-nowrap">{a.kode_tekst}</span>}
              </h1>
              <div className="text-sm text-muted-foreground">Prisaftale fra Visma · {TYPE_TEKST[a.aftale_type]}</div>
            </div>
          </div>
          {isAdmin && (
            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4 mr-1.5" /> Rediger
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Felt label="Virksomheder">
            {a.aktive} aktive / {a.konti}
          </Felt>
          <Felt label="Gyldighed">
            {a.valid_from || a.valid_to ? `${a.valid_from ? dato(a.valid_from) : "—"} → ${a.valid_to ? dato(a.valid_to) : "ingen udløb"}` : "—"}
          </Felt>
          <Felt label={kamOrd}>
            {isAdmin && (enkelt || a.id) ? (
              <KamVaelger
                vaerdi={a.kam_id}
                navn={a.kam_navn}
                kanRette
                optaget={gemmerKam}
                label={kamOrd}
                ingenTekst={a.udbud ? "Ingen valgt" : undefined}
                onVaelg={(id) => void vaelgKam(id)}
                className="h-8 w-full max-w-[220px] text-sm font-normal"
              />
            ) : !a.kam_navn ? (
              "—"
            ) : a.udbud ? (
              <SegmentBadge segment3="40" person={a.kam_navn} />
            ) : (
              <KamBadge navn={a.kam_navn} visNavn />
            )}
          </Felt>
        </div>

        {(a.maskiner_folger_hovedaftale || a.governing_party_name || a.notes) && (
          <div className="text-sm text-muted-foreground space-y-2 mt-4">
            {a.maskiner_folger_hovedaftale && (
              <div>
                <Badge variant="secondary" className="font-normal text-muted-foreground">
                  Ingen kontakt ved maskinudløb
                </Badge>
              </div>
            )}
            {a.governing_party_name && (
              <div className="flex items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5" />
                <span>
                  <strong className="text-foreground">Styrende part:</strong>{" "}
                  {a.governing_party_company_id ? (
                    <Link to="/virksomheder/$id" params={{ id: a.governing_party_company_id }} className="underline inline-flex items-center gap-0.5">
                      {a.governing_party_name}
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  ) : (
                    a.governing_party_name
                  )}
                </span>
              </div>
            )}
            {a.notes && <p className="whitespace-pre-line pt-2 border-t text-sm">{a.notes}</p>}
          </div>
        )}
      </Card>

      {a.is_public_sector && (
        <div className="mb-4 rounded-md border border-warning/40 bg-warning/10 p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-warning-foreground shrink-0 mt-0.5" />
          <div className="text-sm">
            <div className="font-semibold mb-0.5">Offentlig indkøbsaftale</div>
            <div className="text-muted-foreground">
              Kunder på denne aftale må kun bestille varer der er inkluderet i aftaledokumentet. Vejled kunden om hvad der er med.
            </div>
          </div>
        </div>
      )}

      <Tabs value={aktivFane} onValueChange={(v) => onFane(faneFraUrl(v))}>
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="dokument">Aftaledokument</TabsTrigger>
            <TabsTrigger value="virksomheder">Virksomheder ({a.konti.toLocaleString("da-DK")})</TabsTrigger>
            <TabsTrigger value="prisliste">Prisliste ({a.prislinjer.toLocaleString("da-DK")})</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="dokument" className="mt-4">
          <DocumentTab agreement={a} isAdmin={isAdmin} onChanged={opfrisk} />
        </TabsContent>

        {/* Virksomheder og prisliste hentes først, når fanen åbnes. */}
        <TabsContent value="virksomheder" className="mt-4">
          <CompaniesTab aftale={a} />
        </TabsContent>

        <TabsContent value="prisliste" className="mt-4">
          {pris && (pris.niveau === "kp2" ? <PrismatrixTable kp2={pris.kode} /> : <PrismatrixTable kp1={pris.kode} />)}
        </TabsContent>
      </Tabs>

      {isAdmin && (
        <EditDialog open={editOpen} onOpenChange={setEditOpen} agreement={dialogAftale} initialValues={dialogStart} onSaved={opfrisk} />
      )}
    </div>
  );
}

function Felt({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-semibold text-sm break-words min-h-8 flex items-center">{children}</div>
    </div>
  );
}

function DocumentTab({
  agreement,
  isAdmin,
  onChanged,
}: {
  agreement: AftaleSideData;
  isAdmin: boolean;
  onChanged: () => void | Promise<unknown>;
}) {
  const downloadFn = useServerFn(downloadAgreementDocument);
  const uploadFn = useServerFn(uploadAgreementDocument);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  useEffect(() => {
    const aftaleId = agreement.id;
    if (!agreement.document_path || !aftaleId) {
      setBlobUrl(null);
      return;
    }
    let revoked: string | null = null;
    setLoadingUrl(true);
    downloadFn({ data: { agreement_id: aftaleId } })
      .then((r: { base64: string; content_type: string }) => {
        const bytes = atob(r.base64);
        const arr = new Uint8Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
        const blob = new Blob([arr], { type: r.content_type });
        const url = URL.createObjectURL(blob);
        revoked = url;
        setBlobUrl(url);
      })
      .catch((e: unknown) =>
        toast.error(e instanceof Error ? e.message : "Kunne ikke hente dokument"),
      )
      .finally(() => setLoadingUrl(false));
    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [agreement.id, agreement.document_path, downloadFn]);

  const handleFile = async (file: File) => {
    if (file.type !== "application/pdf") {
      toast.error("Kun PDF-filer er tilladt");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Filen er for stor (max 10 MB)");
      return;
    }
    setUploading(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);
      // Har aftalen endnu ingen oplysninger i CRM'et, opretter serveren dem i samme handling.
      await uploadFn({ data: { ...uploadMaal(agreement), filename: file.name, file_base64: base64 } });
      toast.success("Aftaledokument uploadet");
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload fejlede");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  if (!agreement.document_path) {
    if (!isAdmin) {
      return (
        <Card className="p-8 text-center">
          <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <h3 className="font-semibold mb-1">Intet aftaledokument</h3>
          <p className="text-sm text-muted-foreground">
            Kontakt din administrator.
          </p>
        </Card>
      );
    }
    return (
      <Card className="p-8 text-center">
        <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
        <h3 className="font-semibold mb-1">Ingen aftaledokument</h3>
        <p className="text-sm text-muted-foreground mb-4">
          Upload PDF-aftalen så sælgere kan vejlede kunder korrekt.
        </p>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
          }}
        />
        <Button onClick={() => inputRef.current?.click()} disabled={uploading}>
          {uploading ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Upload className="h-4 w-4 mr-2" />
          )}
          Upload aftaledokument
        </Button>
      </Card>
    );
  }

  return (
    <Card className="p-3 md:p-4">
      <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
        <div className="text-sm">
          <div className="font-medium truncate">
            {agreement.document_filename ?? "Aftaledokument"}
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setViewerOpen(true)}>
            <ExternalLink className="h-4 w-4 mr-1.5" /> Åbn
          </Button>
          {isAdmin && (
            <>
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => inputRef.current?.click()}
                disabled={uploading}
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4 mr-1.5" />
                )}
                Skift dokument
              </Button>
            </>
          )}
        </div>
      </div>
      {loadingUrl ? (
        <div className="h-[70vh] flex items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : blobUrl ? (
        <iframe
          src={blobUrl}
          title={agreement.document_filename ?? "Aftaledokument"}
          className="w-full h-[70vh] rounded border bg-muted"
        />
      ) : (
        <p className="text-sm text-muted-foreground p-6 text-center">
          Kunne ikke indlæse dokument.
        </p>
      )}
      <PDFViewerDialog
        open={viewerOpen}
        onClose={() => setViewerOpen(false)}
        filename={agreement.document_filename ?? "Aftaledokument"}
        fetcher={async () => {
          const r = await downloadFn({ data: { agreement_id: agreement.id! } });
          return r as { base64: string; filename: string; content_type: string };
        }}
      />
    </Card>
  );
}

function CompaniesTab({ aftale }: { aftale: AftaleSideData }) {
  const listFn = useServerFn(listAgreementCompanies);
  const companiesQ = useQuery({
    queryKey: ["aftale-virksomheder", aftale.kp1_code, aftale.kp2_code],
    queryFn: () => listFn({ data: { kp1_code: aftale.kp1_code, kp2_code: aftale.kp2_code } }) as Promise<Company[]>,
  });
  const companies = companiesQ.data ?? EMPTY;
  const loading = companiesQ.isLoading;
  const agreementName = aftale.name;
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return companies;
    return companies.filter(
      (c) =>
        c.name.toLowerCase().includes(s) ||
        (c.city ?? "").toLowerCase().includes(s),
    );
  }, [companies, q]);

  const exportCsv = () => {
    const header = ["Virksomhed", "Status", "By", "Postnr", "Sælger", "Seneste køb", "Underaftale"];
    const lines = filtered.map((c) => {
      const sub =
        c.customer_segment_2 && c.customer_segment_2 !== c.customer_segment_1
          ? c.customer_segment_2
          : "";
      return [
        c.name,
        STATUS_TEKST[c.customer_type ?? ""] ?? "",
        c.city ?? "",
        c.zip ?? "",
        c.seller_name ?? "",
        c.last_purchase_date ?? "",
        sub,
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(";");
    });
    const csv = "\uFEFF" + [header.join(";"), ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aftale-${agreementName.replace(/[^\w-]+/g, "_")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="py-12 flex justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
        <div className="text-sm font-medium">
          {filtered.length} {filtered.length === 1 ? "virksomhed" : "virksomheder"} på aftalen · {filtered.filter((c) => c.customer_type === "aktiv_kunde").length} aktive
        </div>
        <div className="flex gap-2 flex-1 sm:flex-none sm:min-w-[300px]">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Filtrér på navn eller by"
              className="pl-9"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!filtered.length}>
            <Download className="h-4 w-4 mr-1.5" /> CSV
          </Button>
        </div>
      </div>
      {filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">
          {companies.length === 0
            ? "Ingen virksomheder står på denne aftales prisgruppe i Visma."
            : "Ingen virksomheder matcher søgningen."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Virksomhed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>By</TableHead>
                <TableHead>Sælger</TableHead>
                <TableHead>Seneste køb</TableHead>
                <TableHead>Underaftale</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((c) => {
                const sub =
                  c.customer_segment_2 &&
                  c.customer_segment_2 !== c.customer_segment_1
                    ? c.customer_segment_2
                    : null;
                return (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">
                      <Link
                        to="/virksomheder/$id"
                        params={{ id: c.id }}
                        className="hover:underline"
                      >
                        {c.name}
                      </Link>
                    </TableCell>
                    <TableCell className={c.customer_type === "aktiv_kunde" ? "" : "text-muted-foreground"}>
                      {STATUS_TEKST[c.customer_type ?? ""] ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {c.city ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {c.seller_name ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {c.last_purchase_date
                        ? format(parseISO(c.last_purchase_date), "d. MMM yyyy", {
                            locale: da,
                          })
                        : "—"}
                    </TableCell>
                    <TableCell>
                      {sub ? (
                        <Badge variant="secondary" className="font-normal">
                          {sub}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

