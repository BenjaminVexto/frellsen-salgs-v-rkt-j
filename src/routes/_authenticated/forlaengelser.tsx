import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";
import { AftalerTilForlaengelse } from "@/components/forlaengelse/aftaler-til-forlaengelse";
import { FORLAENGELSE_PERIODER, type ForlaengelsePeriode } from "@/lib/aftale-forlaengelse";

export const Route = createFileRoute("/_authenticated/forlaengelser")({
  validateSearch: (search: Record<string, unknown>): { perioder?: string } => {
    const p = search["perioder"];
    return typeof p === "string" && p ? { perioder: p } : {};
  },
  component: ForlaengelserSide,
  head: () => ({
    meta: [
      { title: "Aftaler der skal forlænges — Frellsen Salgsoversigt" },
      { name: "description", content: "Alle kunder med maskinbinding, der er udløbet eller udløber inden for seks måneder." },
      { property: "og:title", content: "Aftaler der skal forlænges" },
      { property: "og:description", content: "Alle kunder med maskinbinding, der er udløbet eller udløber inden for seks måneder." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

function ForlaengelserSide() {
  const auth = useAuth();
  const { afdelingFilter } = useAfdeling();
  const { effectiveUserId } = useViewAs();
  const { perioder } = Route.useSearch();
  const userId = effectiveUserId ?? auth.user?.id;
  const valgte = (perioder ?? "").split(",").filter((p): p is ForlaengelsePeriode => (FORLAENGELSE_PERIODER as string[]).includes(p));

  return (
    <div className="px-3 sm:px-4 md:px-8 py-4 sm:py-6 md:py-8 max-w-5xl mx-auto pb-24 md:pb-8">
      <Link to="/dashboard" className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="mr-1 h-4 w-4" /> Mit overblik
      </Link>
      {userId && <AftalerTilForlaengelse key={perioder ?? ""} userId={userId} afdelingNr={afdelingFilter} {...(valgte.length ? { startPerioder: valgte } : {})} />}
    </div>
  );
}
