import { createFileRoute, redirect } from "@tanstack/react-router";
import { soegningMedFane } from "@/lib/hovedmenu";

// Konkurrenter er en fane på Salgsmuligheder; den gamle adresse sender videre.
export const Route = createFileRoute("/_authenticated/konkurrenter")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/salgsmuligheder", search: soegningMedFane(search, "konkurrenter"), replace: true });
  },
});
