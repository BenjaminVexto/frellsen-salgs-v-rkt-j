import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { listKamKandidater } from "@/lib/kam.functions";
import { cn } from "@/lib/utils";
import { KamBadge } from "@/components/kam-badge";

const INGEN = "__ingen";

/**
 * Valg af KAM. Kun administratorer får en valgliste; andre ser blot navnet (eller intet).
 * To profiler med samme navn vises som én; et valg gemt på den anden profil vises som samme person.
 */
export function KamVaelger({
  vaerdi,
  navn,
  kanRette,
  onVaelg,
  optaget,
  className,
  label = "KAM",
  ingenTekst = "Ingen KAM",
}: {
  vaerdi: string | null;
  navn?: string | null;
  kanRette: boolean;
  onVaelg: (id: string | null) => void;
  optaget?: boolean;
  className?: string;
  label?: string;
  /** Teksten for "ingen valgt" – på udbudsaftaler hedder feltet ikke KAM. */
  ingenTekst?: string;
}) {
  const hent = useServerFn(listKamKandidater);
  const q = useQuery({
    enabled: kanRette,
    queryKey: ["kam-kandidater"],
    queryFn: () => hent() as Promise<{ liste: { id: string; full_name: string }[]; alias: Record<string, string> }>,
    staleTime: 5 * 60 * 1000,
  });
  if (!kanRette) return navn ? <KamBadge navn={navn} visNavn /> : null;
  const liste = q.data?.liste ?? [];
  const valgt = vaerdi ? (q.data?.alias[vaerdi] ?? vaerdi) : INGEN;
  // Er den gemte person ikke længere på listen (fx deaktiveret), vises navnet stadig.
  const mangler = vaerdi && q.data && !liste.some((p) => p.id === valgt);
  return (
    <Select value={valgt} onValueChange={(v) => onVaelg(v === INGEN ? null : v)} disabled={optaget || q.isLoading}>
      <SelectTrigger aria-label={label} className={cn("h-7 w-[150px] text-xs", className)}>
        <SelectValue placeholder={ingenTekst} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={INGEN} className="text-xs">{ingenTekst}</SelectItem>
        {mangler && <SelectItem value={valgt} className="text-xs">{navn ?? "Ukendt"}</SelectItem>}
        {liste.map((p) => (
          <SelectItem key={p.id} value={p.id} className="text-xs">{p.full_name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
