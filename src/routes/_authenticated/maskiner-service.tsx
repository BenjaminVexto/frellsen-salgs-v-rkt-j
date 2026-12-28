import { createFileRoute, redirect } from "@tanstack/react-router";
import { soegningMedFane } from "@/lib/hovedmenu";

// Maskiner & Service er en fane i Min salgsstatistik; den gamle adresse sender videre.
export const Route = createFileRoute("/_authenticated/maskiner-service")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/min-portefoelje", search: soegningMedFane(search, "maskiner"), replace: true });
  },
});
