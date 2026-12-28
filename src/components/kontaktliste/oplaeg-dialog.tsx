import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Copy } from "lucide-react";
import { toast } from "sonner";

/** Kun http/https-links må vises som klikbar kilde. */
export function sikkerKildeUrl(url: string | null | undefined): string | null {
  const t = (url ?? "").trim();
  return /^https?:\/\//i.test(t) ? t : null;
}

type Kontakt = { name: string; title: string | null; phone: string | null; email: string | null } | null;

/** Læsevisning af anledning og oplæg for et eget emne. Al tekst vises som ren tekst. */
export function OplaegDialog({
  virksomhed,
  anledning,
  anledningUrl,
  anledningDato,
  oplaeg,
  kontakt,
  onClose,
}: {
  virksomhed: string;
  anledning: string | null;
  anledningUrl: string | null;
  anledningDato: string | null;
  oplaeg: string | null;
  kontakt: Kontakt;
  onClose: () => void;
}) {
  const kilde = sikkerKildeUrl(anledningUrl);
  const kopier = async () => {
    try {
      await navigator.clipboard.writeText(oplaeg ?? "");
      toast.success("Oplæg kopieret");
    } catch {
      toast.error("Kunne ikke kopiere");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{virksomhed}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <section>
            <h3 className="text-xs font-semibold uppercase text-muted-foreground mb-1">Grund til at ringe</h3>
            {anledning ? <p className="whitespace-pre-wrap break-words">{anledning}</p> : <p className="text-muted-foreground">Ingen grund angivet.</p>}
            {(anledningDato || kilde) && (
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                {anledningDato && <span>{new Date(anledningDato).toLocaleDateString("da-DK")}</span>}
                {kilde && (
                  <a href={kilde} target="_blank" rel="noreferrer" className="text-primary hover:underline break-all">
                    Kilde: {kilde}
                  </a>
                )}
              </div>
            )}
          </section>
          <section>
            <h3 className="text-xs font-semibold uppercase text-muted-foreground mb-1">Kontaktperson</h3>
            {kontakt ? (
              <p>
                {kontakt.name}
                {kontakt.title ? ` · ${kontakt.title}` : ""}
                {(kontakt.phone || kontakt.email) && (
                  <span className="block text-xs text-muted-foreground">{[kontakt.phone, kontakt.email].filter(Boolean).join(" · ")}</span>
                )}
              </p>
            ) : (
              <p className="text-muted-foreground">Ingen kontaktperson registreret.</p>
            )}
          </section>
          <section>
            <h3 className="text-xs font-semibold uppercase text-muted-foreground mb-1">Oplæg</h3>
            {oplaeg ? (
              <p className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3">{oplaeg}</p>
            ) : (
              <p className="text-muted-foreground">Intet oplæg endnu.</p>
            )}
          </section>
        </div>
        <DialogFooter>
          {oplaeg && (
            <Button variant="outline" onClick={kopier}>
              <Copy className="h-4 w-4 mr-1" /> Kopiér
            </Button>
          )}
          <Button onClick={onClose}>Luk</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
