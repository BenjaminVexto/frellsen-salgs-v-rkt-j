import { createFileRoute, redirect } from "@tanstack/react-router";
import { soegningMedFane } from "@/lib/hovedmenu";

// "Aftaler der skal forlænges" er fanen "Skal forlænges" på Aftaler; den gamle
// adresse sender videre og beholder startfiltrene (perioder).
export const Route = createFileRoute("/_authenticated/forlaengelser")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/aftaler", search: soegningMedFane(search, "forlaenges"), replace: true });
  },
});
