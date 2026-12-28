import { fmtRefDato, useSenesteFakturadato } from "@/components/import-status";
import { useAuth } from "@/hooks/useAuth";
import { useViewAs } from "@/contexts/view-as-context";

/**
 * "Data opdateret til [seneste fakturadato]" — orange hvis over 10 dage gammel.
 * Vises kun for admin, og ikke mens admin "ser som" en sælger.
 */
export function DataOpdateret({ className = "" }: { className?: string }) {
  const auth = useAuth();
  const { isImpersonating } = useViewAs();
  if (auth.role !== "admin" || isImpersonating) return null;
  return <DataOpdateretLinje className={className} />;
}

function DataOpdateretLinje({ className }: { className: string }) {
  const { data } = useSenesteFakturadato();
  if (!data) return null;
  const gammel = Date.now() - new Date(data + "T00:00:00Z").getTime() > 10 * 86400000;
  return (
    <p className={`text-xs ${gammel ? "text-warning font-medium" : "text-muted-foreground"} ${className}`}>
      Data opdateret til {fmtRefDato(data)}
    </p>
  );
}
