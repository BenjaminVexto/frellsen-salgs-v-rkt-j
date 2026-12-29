import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fjernKundePaaVej, givKundeBesked, type KundePaaVej } from "@/lib/oplagte-emner.functions";
import { danskDato } from "@/lib/salesbot/emner";
import { GODKEND_EMNER_KEY } from "@/components/admin-side-menu";

/**
 * Fanen "Kunder på vej" på Godkend emner: stærke fund om nuværende kunder. De står aldrig blandt emnerne og lægges
 * aldrig på en liste. Administratoren giver sælgeren besked eller fjerner fundet; intet sendes automatisk.
 */

const dag = (v: string) => new Date(v).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
const link = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
const besked = (e: unknown) => (e instanceof Error ? e.message : "Ukendt fejl");

type Valg = { k: KundePaaVej; konto: string; modtager: string; tekst: string; dato: string };

export function KunderPaaVej({ kunder, modtagere, listeKey }: { kunder: KundePaaVej[]; modtagere: { id: string; navn: string }[]; listeKey: readonly string[] }) {
  const qc = useQueryClient();
  const giv = useServerFn(givKundeBesked);
  const fjern = useServerFn(fjernKundePaaVej);
  const [travl, setTravl] = useState(false);
  const [valg, setValg] = useState<Valg | null>(null);
  const aktive = new Set(modtagere.map((m) => m.id));

  const koer = async (f: () => Promise<string>) => {
    setTravl(true);
    try {
      toast.success(await f());
      setValg(null);
      await Promise.all([qc.invalidateQueries({ queryKey: [...listeKey] }), qc.invalidateQueries({ queryKey: [...GODKEND_EMNER_KEY] })]);
    } catch (e) {
      toast.error(besked(e));
    } finally {
      setTravl(false);
    }
  };
  // Modtageren foreslås kun, når den ansvarlige er en aktiv bruger; ellers skal administratoren vælge.
  const forslag = (k: KundePaaVej, konto: string) => {
    const a = k.konti.find((x) => x.id === konto)?.ansvarlig;
    return a && a.aktiv && aktive.has(a.id) ? a.id : "";
  };
  const aabn = (k: KundePaaVej) => setValg({ k, konto: k.foreslaaet, modtager: forslag(k, k.foreslaaet), tekst: k.besked, dato: danskDato(new Date()) });

  if (!kunder.length) return <p className="mt-4 text-sm text-muted-foreground">Ingen kunder på vej lige nu.</p>;
  return (
    <>
      <ul className="mt-2 divide-y">
        {kunder.map((k) => (
          <li key={k.signal_id} className="min-w-0 space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-medium">{k.navn}</span>
              {k.maerker.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
            </div>
            <p className="break-words">{k.tekst}.</p>
            <p className="text-xs text-muted-foreground">
              Hvornår: {k.tidspunkt ?? "ikke oplyst"}{" · "}
              {link(k.kilde_url) ? <a href={link(k.kilde_url) ?? ""} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">Kilde</a> : "Ingen kilde"}
              {" · "}{k.kilde_dato ? dag(k.kilde_dato) : "dato ukendt"}
            </p>
            <ul className="space-y-1">
              {k.konti.map((x) => (
                <li key={x.id} className="grid grid-cols-[minmax(0,1fr)] gap-x-3 text-xs sm:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="min-w-0 break-words">
                    <Link to="/virksomheder/$id" params={{ id: x.id }} className="text-primary hover:underline">{x.navn}</Link>
                    <span className="text-muted-foreground">{x.by ? ` · ${x.by}` : ""} · {x.kundetype} · seneste køb {x.seneste_koeb ? dag(x.seneste_koeb) : "ukendt"}</span>
                    {x.id === k.foreslaaet && k.konti.length > 1 && <Badge variant="outline" className="ml-2">Foreslået</Badge>}
                    {x.udbud && <Badge variant="outline" className="ml-2">Udbud</Badge>}
                  </span>
                  <span className="text-muted-foreground">
                    {x.ansvarlig ? `${x.ansvarlig.rolle}: ${x.ansvarlig.navn}${x.ansvarlig.aktiv ? "" : " (deaktiveret)"}` : "Ingen ansvarlig"}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={travl} onClick={() => aabn(k)}>Giv besked til sælger</Button>
              <Button size="sm" variant="outline" disabled={travl} onClick={() => void koer(async () => { await fjern({ data: { signal_id: k.signal_id } }); return "Fundet er fjernet"; })}>Fjern</Button>
            </div>
          </li>
        ))}
      </ul>

      <Dialog open={valg !== null} onOpenChange={(o) => { if (!o) setValg(null); }}>
        <DialogContent>
          {valg && (
            <>
              <DialogHeader>
                <DialogTitle>Giv besked til sælger</DialogTitle>
                <DialogDescription>Modtageren får en besked og en opfølgning på kundekortet. Kunden bliver ikke kontaktet herfra.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-3">
                {valg.k.konti.length > 1 && (
                  <div>
                    <Label className="text-xs" htmlFor="kv-konto">Kundekort</Label>
                    <Select value={valg.konto} onValueChange={(v) => setValg({ ...valg, konto: v, modtager: forslag(valg.k, v) })}>
                      <SelectTrigger id="kv-konto"><SelectValue /></SelectTrigger>
                      <SelectContent>{valg.k.konti.map((x) => <SelectItem key={x.id} value={x.id}>{x.navn}{x.by ? `, ${x.by}` : ""}</SelectItem>)}</SelectContent>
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
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setValg(null)}>Fortryd</Button>
                <Button
                  disabled={travl || !valg.modtager || valg.tekst.trim().length < 10 || !valg.dato}
                  onClick={() => void koer(async () => {
                    await giv({ data: { signal_id: valg.k.signal_id, company_id: valg.konto, modtager: valg.modtager, tekst: valg.tekst.trim(), dato: valg.dato } });
                    return "Beskeden er sendt, og opfølgningen står på kundekortet";
                  })}
                >
                  {travl && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send besked
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
