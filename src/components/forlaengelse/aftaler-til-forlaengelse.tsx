import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, ChevronDown, ChevronRight, FileText } from "lucide-react";
import { format, parseISO } from "date-fns";
import { da } from "date-fns/locale";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RegistrerAktivitetDialogV2 } from "@/components/registrer-aktivitet-dialog-v2";
import { useCanMutate, useViewAs } from "@/contexts/view-as-context";
import { getMasterAgreementLines } from "@/lib/agreements.functions";
import {
  getAftalerTilForlaengelse,
  setForlaengelseStatus,
} from "@/lib/aftale-forlaengelse.functions";
import {
  FORLAENGELSE_PERIODER,
  FORLAENGELSE_PERIODE_LABEL,
  antalPrPeriode,
  dageTil,
  typeTekst,
  udloebTekst,
  type ForlaengelseKunde,
  type ForlaengelseMaskine,
  type ForlaengelsePeriode,
  type ForlaengelseResultat,
  type ForlaengelseStatus,
} from "@/lib/aftale-forlaengelse";
import { dekomprimerJson } from "@/lib/komprimer-json";
import { MACHINE_AGREEMENT_STATUS_LABELS } from "@/lib/machine-agreement-status.functions";
import { fmtKr } from "@/lib/sales-utils";

const FOERSTE_VISNING = 8;
const FLERE = 20;
const INGEN = "__ingen__";
const BLANDET = "__blandet__";
const STATUS_VALG: ForlaengelseStatus[] = [
  "i_gang",
  "kontaktet",
  "afventer_kunde",
  "fornyet",
  "tabt",
];

type Svar = ForlaengelseResultat & { today: string };
type SaetStatus = (serienrs: string[], status: ForlaengelseStatus | null) => void;

const datoTekst = (iso: string) => format(parseISO(iso), "d. MMM yyyy", { locale: da });

function StatusVaelger({
  value,
  onChange,
  disabled,
  label,
}: {
  value: ForlaengelseStatus | "blandet" | null;
  onChange: (v: ForlaengelseStatus | null) => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <Select
      value={value === "blandet" ? BLANDET : (value ?? INGEN)}
      onValueChange={(v) => {
        if (v === BLANDET) return;
        onChange(v === INGEN ? null : (v as ForlaengelseStatus));
      }}
      disabled={disabled}
    >
      <SelectTrigger className="h-8 w-[130px] sm:w-[150px] text-xs" aria-label={label}>
        <SelectValue placeholder="Sæt status" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={INGEN}>Ingen status</SelectItem>
        {value === "blandet" && (
          <SelectItem value={BLANDET} disabled>
            Blandet
          </SelectItem>
        )}
        {STATUS_VALG.map((s) => (
          <SelectItem key={s} value={s}>
            {MACHINE_AGREEMENT_STATUS_LABELS[s]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function UdloebTekst({ binding, today }: { binding: string; today: string }) {
  const udloebet = dageTil(binding, today) < 0;
  return (
    <span
      className={`text-xs tabular-nums whitespace-nowrap ${
        udloebet ? "text-destructive font-medium" : "text-muted-foreground"
      }`}
      title={datoTekst(binding)}
    >
      {udloebTekst(binding, today)}
    </span>
  );
}

function MaskinLinje({
  m,
  today,
  visKunde,
  kanAendre,
  optaget,
  saetStatus,
}: {
  m: ForlaengelseMaskine;
  today: string;
  visKunde?: boolean;
  kanAendre: boolean;
  optaget: boolean;
  saetStatus: SaetStatus;
}) {
  return (
    <li className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 items-center py-2 border-b border-border last:border-0">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground truncate">
          {visKunde ? (
            <Link
              to="/virksomheder/$id"
              params={{ id: m.companyId }}
              className="hover:underline"
            >
              {m.companyNavn}
            </Link>
          ) : (
            (m.maskintype ?? "Maskine")
          )}
          <span className="text-muted-foreground font-normal">
            {visKunde ? ` · ${m.maskintype ?? "Maskine"}` : ""} · Serienr {m.serienr}
          </span>
        </div>
        <div className="text-[11px] text-muted-foreground truncate">
          {[m.adresse, m.aftaletype, `Binding til ${datoTekst(m.binding)}`]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <UdloebTekst binding={m.binding} today={today} />
        <StatusVaelger
          value={m.status}
          disabled={!kanAendre || optaget}
          label={`Status for serienr ${m.serienr}`}
          onChange={(v) => saetStatus([m.serienr], v)}
        />
      </div>
    </li>
  );
}

function KundeLinje({
  k,
  today,
  kanAendre,
  optaget,
  saetStatus,
  bookOpfoelgning,
}: {
  k: ForlaengelseKunde;
  today: string;
  kanAendre: boolean;
  optaget: boolean;
  saetStatus: SaetStatus;
  bookOpfoelgning: (companyId: string) => void;
}) {
  const [aaben, setAaben] = useState(false);
  const antal = k.maskiner.length;
  return (
    <div className="border-b border-border last:border-0 py-2.5">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 items-center">
        <button
          type="button"
          onClick={() => setAaben((v) => !v)}
          aria-expanded={aaben}
          className="min-w-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-left rounded-md hover:bg-accent/40 -mx-1 px-1 py-1"
        >
          {aaben ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
          )}
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground truncate">
              {k.navn}
              {k.by ? <span className="text-muted-foreground font-normal"> · {k.by}</span> : null}
            </span>
            <span className="block text-xs text-muted-foreground truncate tabular-nums">
              {antal} {antal === 1 ? "maskine" : "maskiner"}
              {typeTekst(k.maskiner) ? ` · ${typeTekst(k.maskiner)}` : ""} · {fmtKr(k.omsaetning)} på 12 mdr.
            </span>
          </span>
          <UdloebTekst binding={k.tidligste} today={today} />
        </button>
        <div className="flex items-center gap-2 pl-6 lg:pl-0">
          <StatusVaelger
            value={k.status}
            disabled={!kanAendre || optaget}
            label={`Status for ${k.navn}`}
            onChange={(v) =>
              saetStatus(
                k.maskiner.map((m) => m.serienr),
                v,
              )
            }
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={!kanAendre}
            onClick={() => bookOpfoelgning(k.companyId)}
          >
            Book opfølgning
          </Button>
          <Link
            to="/virksomheder/$id"
            params={{ id: k.companyId }}
            hash="lokationer"
            className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            title="Åbn virksomhed"
            aria-label={`Åbn ${k.navn}`}
          >
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
      {aaben && (
        <ul className="mt-1 pl-6">
          {k.maskiner.map((m) => (
            <MaskinLinje
              key={m.serienr}
              m={m}
              today={today}
              kanAendre={kanAendre}
              optaget={optaget}
              saetStatus={saetStatus}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function FoldetAfsnit({
  titel,
  maskiner,
  today,
  kanAendre,
  optaget,
  saetStatus,
}: {
  titel: string;
  maskiner: ForlaengelseMaskine[];
  today: string;
  kanAendre: boolean;
  optaget: boolean;
  saetStatus: SaetStatus;
}) {
  const [aaben, setAaben] = useState(false);
  if (!maskiner.length) return null;
  return (
    <div className="border-t border-border pt-2 mt-2">
      <button
        type="button"
        onClick={() => setAaben((v) => !v)}
        aria-expanded={aaben}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground py-1"
      >
        {aaben ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {titel} ({maskiner.length})
      </button>
      {aaben && (
        <ul className="pl-5">
          {maskiner.map((m) => (
            <MaskinLinje
              key={m.serienr}
              m={m}
              today={today}
              visKunde
              kanAendre={kanAendre}
              optaget={optaget}
              saetStatus={saetStatus}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Forsidens vigtigste kort: kunder med maskinaftaler, der er udløbet eller
 * udløber inden for 180 dage. Adgang og sælgerafgrænsning afgøres på serveren.
 */
export function AftalerTilForlaengelse({
  userId,
  afdelingNr,
  startPerioder,
}: {
  userId: string;
  afdelingNr: number | null;
  /** Perioder, der er valgt, når kortet åbnes. Standard: Udløbet og 0-90 dage. */
  startPerioder?: ForlaengelsePeriode[];
}) {
  const { effectiveUserId, isImpersonating } = useViewAs();
  const kanAendre = useCanMutate();
  const seSomUserId = isImpersonating ? (effectiveUserId ?? null) : null;
  const qc = useQueryClient();

  const hentFn = useServerFn(getAftalerTilForlaengelse);
  const statusFn = useServerFn(setForlaengelseStatus);
  const linjerFn = useServerFn(getMasterAgreementLines);

  const noegle = ["aftaler-til-forlaengelse", userId, seSomUserId, afdelingNr];
  const q = useQuery({
    queryKey: noegle,
    queryFn: async () =>
      dekomprimerJson<Svar>(await hentFn({ data: { seSomUserId, afdelingNr } })),
  });
  // Én linje pr. hovedaftale med "Kontakt ikke kunden ved maskinudløb".
  const linjerQ = useQuery({
    queryKey: ["dashboard-aftalelinjer", userId, seSomUserId],
    queryFn: () => linjerFn({ data: { seSomUserId } }),
  });

  const statusMut = useMutation({
    mutationFn: (v: { serienrs: string[]; status: ForlaengelseStatus | null }) =>
      statusFn({ data: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["aftaler-til-forlaengelse"] }),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Status kunne ikke gemmes."),
  });
  const saetStatus: SaetStatus = (serienrs, status) => {
    if (!kanAendre || !serienrs.length) return;
    statusMut.mutate({ serienrs, status });
  };

  const [valgte, setValgte] = useState<Set<ForlaengelsePeriode>>(
    () => new Set<ForlaengelsePeriode>(startPerioder?.length ? startPerioder : ["udloebet", "0-90"]),
  );
  const [antalVist, setAntalVist] = useState(FOERSTE_VISNING);
  const [bookFor, setBookFor] = useState<string | null>(null);

  const kunder = q.data?.kunder ?? [];
  const today = q.data?.today ?? new Date().toISOString().slice(0, 10);
  const antal = useMemo(() => antalPrPeriode(kunder), [kunder]);
  const filtrerede = useMemo(() => kunder.filter((k) => valgte.has(k.periode)), [kunder, valgte]);
  const viste = filtrerede.slice(0, antalVist);
  const linjer = linjerQ.data ?? [];

  const skift = (p: ForlaengelsePeriode) => {
    setAntalVist(FOERSTE_VISNING);
    setValgte((prev) => {
      const n = new Set(prev);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  };

  return (
    <Card className="p-4 md:p-6" data-testid="aftaler-til-forlaengelse">
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 mb-3">
        <div className="h-8 w-8 sm:h-9 sm:w-9 shrink-0 rounded-md flex items-center justify-center bg-muted text-muted-foreground">
          <FileText className="h-4 w-4 sm:h-5 sm:w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-semibold text-foreground leading-tight">
            Aftaler der skal forlænges
          </h2>
          <p className="text-xs text-muted-foreground">
            Maskiner med binding, der er udløbet eller udløber inden for 6 måneder.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Vis perioder">
        {FORLAENGELSE_PERIODER.map((p) => {
          const aktiv = valgte.has(p);
          return (
            <button
              key={p}
              type="button"
              aria-pressed={aktiv}
              onClick={() => skift(p)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                aktiv
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              {FORLAENGELSE_PERIODE_LABEL[p]}
              <span className="tabular-nums">{q.isSuccess ? antal[p] : "…"}</span>
            </button>
          );
        })}
      </div>

      <div className="min-h-[60px]">
        {q.isLoading ? (
          <div className="space-y-2">
            <div className="h-11 bg-muted/60 rounded animate-pulse" />
            <div className="h-11 bg-muted/60 rounded animate-pulse" />
            <div className="h-11 bg-muted/60 rounded animate-pulse" />
          </div>
        ) : q.isError ? (
          <div className="py-2" role="alert">
            <p className="text-sm text-destructive">
              Listen kunne ikke hentes, så den vises ikke.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => q.refetch()}
            >
              Prøv igen
            </Button>
          </div>
        ) : filtrerede.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">
            {valgte.size === 0
              ? "Vælg en periode ovenfor for at se kunderne."
              : "Ingen aftaler skal forlænges i de valgte perioder."}
          </p>
        ) : (
          <div>
            {viste.map((k) => (
              <KundeLinje
                key={k.companyId}
                k={k}
                today={today}
                kanAendre={kanAendre}
                optaget={statusMut.isPending}
                saetStatus={saetStatus}
                bookOpfoelgning={setBookFor}
              />
            ))}
            {filtrerede.length > antalVist && (
              <button
                type="button"
                onClick={() => setAntalVist((v) => v + FLERE)}
                className="mt-2 w-full flex items-center justify-center gap-1 text-xs font-medium text-primary hover:underline py-2"
              >
                Vis flere ({viste.length} af {filtrerede.length})
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {q.isSuccess && (
          <>
            <FoldetAfsnit
              titel="Afventer ny dato i Visma"
              maskiner={q.data.afventer}
              today={today}
              kanAendre={kanAendre}
              optaget={statusMut.isPending}
              saetStatus={saetStatus}
            />
            <FoldetAfsnit
              titel="Markeret som tabt"
              maskiner={q.data.tabte}
              today={today}
              kanAendre={kanAendre}
              optaget={statusMut.isPending}
              saetStatus={saetStatus}
            />
          </>
        )}

        {linjerQ.isError && (
          <p className="text-xs text-destructive border-t border-border pt-2 mt-2" role="alert">
            Hovedaftalerne kunne ikke hentes.
          </p>
        )}
        {linjer.length > 0 && (
          <div className="border-t border-border pt-2 mt-2">
            <p className="text-xs font-medium text-muted-foreground py-1">
              Hovedaftaler, der udløber
            </p>
            {linjer.map((l) => (
              <Link
                key={l.agreementId}
                to="/aftaler/$id"
                params={{ id: l.agreementId }}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2 border-b border-border last:border-0 hover:bg-accent/40 -mx-2 px-2 rounded-md"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium truncate">{l.agreementName}</span>
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {l.lejemaskiner.toLocaleString("da-DK")}{" "}
                    {l.lejemaskiner === 1 ? "lejemaskine" : "lejemaskiner"}
                  </span>
                </span>
                <span
                  className={`text-xs whitespace-nowrap ${
                    l.overskredet ? "text-destructive font-medium" : "text-muted-foreground"
                  }`}
                >
                  {l.overskredet ? "Udløb" : "Udløber"} {datoTekst(l.validTo)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {bookFor && (
        <RegistrerAktivitetDialogV2
          open
          onOpenChange={(o) => {
            if (!o) setBookFor(null);
          }}
          companyId={bookFor}
          userId={userId}
          onSaved={() => {
            void qc.invalidateQueries({ queryKey: ["dashboard-followups"] });
          }}
        />
      )}
    </Card>
  );
}
