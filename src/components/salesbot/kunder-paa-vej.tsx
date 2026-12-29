import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { givKundeBesked, type KundePaaVej } from "@/lib/oplagte-emner.functions";
import { danskDato } from "@/lib/salesbot/emner";

/**
 * "Giv besked til sælger" for en kunde på vej: administratoren vælger kundekortet og bekræfter en aktiv modtager.
 * Kunden lægges aldrig på en liste, og intet sendes automatisk. Fejler det, bliver dialogen stående med forklaringen.
 */

const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");
type Valg = { konto: string; modtager: string; tekst: string; dato: string };

export function KundeBeskedDialog({ kunde, modtagere, onLuk, onSendt }: {
  kunde: KundePaaVej; modtagere: { id: string; navn: string }[]; onLuk: () => void;
  onSendt: (r: { company_id: string; modtager_navn: string }) => void;
}) {
  const giv = useServerFn(givKundeBesked);
  const aktive = new Set(modtagere.map((m) => m.id));
  // Modtageren foreslås kun, når den ansvarlige er en aktiv bruger; ellers skal administratoren vælge.
  const forslag = (konto: string) => {
    const a = kunde.konti.find((x) => x.id === konto)?.ansvarlig;
    return a && a.aktiv && aktive.has(a.id) ? a.id : "";
  };
  const [valg, setValg] = useState<Valg>(() => ({ konto: kunde.foreslaaet, modtager: forslag(kunde.foreslaaet), tekst: kunde.besked, dato: danskDato(new Date()) }));
  const [travl, setTravl] = useState(false);
  const [fejl, setFejl] = useState<string | null>(null);
  const send = async () => {
    setTravl(true); setFejl(null);
    try {
      await giv({ data: { signal_id: kunde.signal_id, company_id: valg.konto, modtager: valg.modtager, tekst: valg.tekst.trim(), dato: valg.dato } });
      onSendt({ company_id: valg.konto, modtager_navn: modtagere.find((m) => m.id === valg.modtager)?.navn ?? "sælgeren" });
    } catch (e) {
      setFejl(besked(e));
    } finally {
      setTravl(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !travl) onLuk(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Giv besked til sælger</DialogTitle>
          <DialogDescription>Modtageren får en besked og en opfølgning på kundekortet. Kunden bliver ikke kontaktet herfra.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {kunde.konti.length > 1 && (
            <div>
              <Label className="text-xs" htmlFor="kv-konto">Kundekort</Label>
              <Select value={valg.konto} onValueChange={(v) => setValg({ ...valg, konto: v, modtager: forslag(v) })}>
                <SelectTrigger id="kv-konto"><SelectValue /></SelectTrigger>
                <SelectContent>{kunde.konti.map((x) => <SelectItem key={x.id} value={x.id}>{x.navn}{x.by ? `, ${x.by}` : ""}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label className="text-xs" htmlFor="kv-modtager">Modtager</Label>
            <Select value={valg.modtager} onValueChange={(v) => setValg({ ...valg, modtager: v })}>
              <SelectTrigger id="kv-modtager"><SelectValue placeholder="Vælg en aktiv modtager" /></SelectTrigger>
              <SelectContent>{modtagere.map((m) => <SelectItem key={m.id} value={m.id}>{m.navn}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs" htmlFor="kv-tekst">Besked</Label>
            <Textarea id="kv-tekst" rows={4} maxLength={500} value={valg.tekst} onChange={(e) => setValg({ ...valg, tekst: e.target.value })} />
          </div>
          <div>
            <Label className="text-xs" htmlFor="kv-dato">Opfølgning den</Label>
            <Input id="kv-dato" type="date" className="w-[180px]" min={danskDato(new Date())} value={valg.dato} onChange={(e) => setValg({ ...valg, dato: e.target.value })} />
          </div>
          {fejl && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{fejl}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={travl} onClick={onLuk}>Fortryd</Button>
          <Button disabled={travl || !valg.modtager || valg.tekst.trim().length < 10 || !valg.dato} onClick={() => void send()}>
            {travl && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send besked
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
