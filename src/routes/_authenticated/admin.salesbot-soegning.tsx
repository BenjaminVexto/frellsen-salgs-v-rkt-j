import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { hentOplagteEmner } from "@/lib/oplagte-emner.functions";
import { useNyhedssoegning } from "@/components/salesbot/nyheds-soegning";
import { CvrFane, KilderFane, OPLAGTE_KEY, ReglerFane, SoegningFane } from "@/components/salesbot/soegning-opsaetning";

/** "Søgning og regler": opsætningen bag Godkend emner – søgning, kilder og byer, brancheregler og CVR. Kun administrator. */

const FANER = ["soegning", "kilder", "regler", "cvr"] as const;
type Fane = (typeof FANER)[number];
const TEKST: Record<Fane, string> = { soegning: "Søgning", kilder: "Kilder og byer", regler: "Brancheregler", cvr: "CVR" };

export const Route = createFileRoute("/_authenticated/admin/salesbot-soegning")({
  component: SoegningOgReglerSide,
  validateSearch: (s: Record<string, unknown>): { fane?: Fane } => (FANER.includes(s["fane"] as Fane) && s["fane"] !== "soegning" ? { fane: s["fane"] as Fane } : {}),
  head: () => ({
    meta: [
      { title: "Søgning og regler | Frellsen CRM" },
      { name: "description", content: "Opsætning af søgningen efter nyheder: kilder, byer, søgeemner, brancheregler og emner fra CVR." },
      { property: "og:title", content: "Søgning og regler" },
      { property: "og:description", content: "Opsætning af søgningen efter nyheder: kilder, byer, søgeemner, brancheregler og emner fra CVR." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
const KNAP = "min-h-11 md:min-h-8";

function SoegningOgReglerSide() {
  const auth = useAuth();
  const erAdmin = auth.role === "admin";
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const hent = useServerFn(hentOplagteEmner);
  const fane: Fane = search.fane ?? "soegning";
  const soeg = useNyhedssoegning(erAdmin);
  const q = useQuery({ queryKey: OPLAGTE_KEY, queryFn: () => hent(), enabled: erAdmin });

  if (auth.loading) return null;
  if (!erAdmin) return <div className="p-6 text-sm text-muted-foreground">Kun administratorer har adgang til Søgning og regler.</div>;

  const henter = <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Henter …</p>;
  const fejl = (e: unknown) => <p role="alert" className="py-6 text-sm text-destructive">Opsætningen kunne ikke hentes: {besked(e)}</p>;
  return (
    <div className="mx-auto max-w-[900px] space-y-5 px-4 pb-24 pt-6 md:px-6 md:pb-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Søgning og regler</h1>
        <p className="text-sm text-muted-foreground">Hvor der søges, hvad der søges på, og hvilke brancher der sorteres fra. Ingen bliver kontaktet herfra.</p>
      </header>
      <Tabs value={fane} onValueChange={(v) => void navigate({ to: ".", search: v === "soegning" ? {} : { fane: v as Fane }, replace: true })}>
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          {FANER.map((f) => <TabsTrigger key={f} value={f} className={KNAP}>{TEKST[f]}</TabsTrigger>)}
        </TabsList>
        <TabsContent value={fane} className="mt-5">
          {fane === "soegning" || fane === "kilder"
            ? soeg.isError ? fejl(soeg.error) : !soeg.data ? henter : fane === "soegning" ? <SoegningFane d={soeg.data} /> : <KilderFane d={soeg.data} />
            : q.isError ? fejl(q.error) : !q.data ? henter : fane === "regler" ? <ReglerFane d={q.data} /> : <CvrFane d={q.data} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
