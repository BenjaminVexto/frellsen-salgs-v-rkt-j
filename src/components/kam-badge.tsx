import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Det ene KAM-mærke i hele CRM'et: udfyldt lilla (farven --kam i styles.css) med hvid tekst.
 * På lister vises kun "KAM"; navnet ses ved musen og læses op. På kort og aftaler står navnet i mærket.
 */
export function KamBadge({
  navn,
  visNavn,
  size = "default",
  className,
  ...rest
}: {
  navn: string;
  /** Vis "KAM: navn" i selve mærket; ellers kun "KAM" med navnet som hjælpetekst. */
  visNavn?: boolean;
  size?: "default" | "sm";
  className?: string;
  "data-testid"?: string;
}) {
  const fuld = `KAM: ${navn}`;
  const cls = cn(
    "border-transparent bg-kam text-kam-foreground font-semibold whitespace-nowrap",
    size === "sm" && "text-[10px] py-0 px-1.5",
    className,
  );
  if (visNavn) {
    return (
      <Badge variant="outline" className={cls} {...rest}>
        {fuld}
      </Badge>
    );
  }
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" role="img" aria-label={fuld} title={fuld} className={cn(cls, "cursor-help")} {...rest}>
            KAM
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          {fuld}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
