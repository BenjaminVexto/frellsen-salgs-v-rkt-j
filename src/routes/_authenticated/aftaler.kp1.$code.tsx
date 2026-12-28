import { createFileRoute } from "@tanstack/react-router";
import { AftaleSide } from "@/components/aftale-side";

// Alle aftaler vises på samme side (AftaleSide); denne adresse findes fortsat, så gamle links og mærker virker.
export const Route = createFileRoute("/_authenticated/aftaler/kp1/$code")({
  validateSearch: (s: Record<string, unknown>): { fane?: string } => (typeof s["fane"] === "string" && s["fane"] ? { fane: s["fane"] } : {}),
  component: Side,
});

function Side() {
  const { code } = Route.useParams();
  const { fane } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AftaleSide
      noegle={{ niveau: "kp1", kode: code }}
      fane={fane}
      onFane={(f) => void navigate({ to: ".", search: f === "dokument" ? {} : { fane: f } })}
    />
  );
}
