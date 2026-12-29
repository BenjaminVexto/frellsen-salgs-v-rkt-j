import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { SegmentBadge } from "@/components/binding-status-badge";
import { KamVaelger } from "@/components/kam-vaelger";
import { getVirksomhedKam, saetKam, type VirksomhedKam } from "@/lib/kam.functions";
import { aftaleMaerke } from "@/lib/aftale-visma";
import { erOffentligSegment, erUdbudskunde } from "@/lib/kam";
import { KamBadge } from "@/components/kam-badge";
import { cn } from "@/lib/utils";

function useVirksomhedKam(companyId: string) {
  const hent = useServerFn(getVirksomhedKam);
  return useQuery({
    queryKey: ["virksomhed-kam", companyId],
    queryFn: () => hent({ data: { company_id: companyId } }) as Promise<VirksomhedKam>,
    staleTime: 60 * 1000,
  });
}

/**
 * De grå mærker på virksomhedskortet: "Udbud: navn" og aftalens navn fra Visma. "KAM: navn" står kun ét sted:
 * øverst ved kundestatus (KamTopMaerke). KAM er kun et mærke – den tildelte sælger står uændret.
 */
export function KamTopMaerke({ companyId, segment3 }: { companyId: string; segment3: string | null | undefined }) {
  const q = useVirksomhedKam(companyId);
  const navn = q.data?.kam?.navn ?? null;
  // Offentlige kunder (40 og 45) får aldrig teksten "KAM"; på udbudskunder står personen i mærket "Udbud: navn".
  if (!navn || erOffentligSegment(segment3)) return null;
  return <KamBadge navn={navn} visNavn data-testid="kam-maerke" />;
}

export function KamMaerker({
  companyId,
  segment1,
  segment2,
  segment3,
  className,
}: {
  companyId: string;
  segment1: string | null | undefined;
  segment2: string | null | undefined;
  segment3: string | null | undefined;
  /** Sættes, når mærkerne står alene på en linje; uden mærker vises intet. */
  className?: string;
}) {
  const q = useVirksomhedKam(companyId);
  const navn = q.data?.kam?.navn ?? null;
  const udbud = erUdbudskunde(segment3);
  const aftale = aftaleMaerke(segment1, segment2);
  const segment = <SegmentBadge segment3={segment3} person={udbud ? navn : null} />;
  const indhold = (
    <>
      {segment}
      {aftale && (
        <Link
          to={aftale.niveau === "kp2" ? "/aftaler/kp2/$code" : "/aftaler/kp1/$code"}
          params={{ code: aftale.kode }}
          title={`${aftale.niveau === "kp2" ? "KP2" : "KP1"} ${aftale.kode}`}
          data-testid="aftale-maerke"
        >
          <Badge variant="outline" className="bg-muted/50 text-foreground border-border font-normal hover:bg-accent">
            {aftale.navn}
          </Badge>
        </Link>
      )}
    </>
  );
  if (className === undefined) return indhold;
  const harSegment = udbud || /^\s*45\s*\[/.test(String(segment3 ?? ""));
  if (!harSegment && !aftale) return null;
  return <div className={cn("flex flex-wrap gap-1.5", className)}>{indhold}</div>;
}

/** Administratorens valg af KAM direkte på virksomheden. Gælder alle konti med samme CVR-nummer. */
export function VirksomhedKamVaelger({ companyId }: { companyId: string }) {
  const q = useVirksomhedKam(companyId);
  const gem = useServerFn(saetKam);
  const qc = useQueryClient();
  const [gemmer, setGemmer] = useState(false);
  const egen = q.data?.egen_id ?? null;
  return (
    <KamVaelger
      vaerdi={egen}
      navn={egen && q.data?.kam?.id === egen ? q.data.kam.navn : null}
      kanRette
      optaget={gemmer || q.isLoading}
      label="KAM på virksomheden"
      className="h-8 w-full text-sm"
      onVaelg={async (id) => {
        setGemmer(true);
        try {
          await gem({ data: { maal: { type: "virksomhed", company_id: companyId }, kam_user_id: id } });
          // Valget gælder hele CVR-nummeret: opfrisk alle åbne virksomhedskort.
          await qc.invalidateQueries({ queryKey: ["virksomhed-kam"] });
          await qc.invalidateQueries({ queryKey: ["kam-liste"] });
          toast.success(id ? "KAM er gemt" : "KAM er fjernet");
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Kunne ikke gemme KAM");
        } finally {
          setGemmer(false);
        }
      }}
    />
  );
}
