import { createFileRoute, redirect } from "@tanstack/react-router";

/** "Ugens emner" er afløst af den løbende liste "Oplagte emner". Den gamle adresse viderestiller. */
export const Route = createFileRoute("/_authenticated/admin/ugens-emner")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/oplagte-emner", replace: true });
  },
});
