import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MentionTextarea } from "@/components/mention-textarea";
import {
  fetchMentionableUsers,
  createMentionNotifications,
  type MentionableUser,
} from "@/lib/mentions";
import { ACTIVITY_TYPES, type ActivityTypeKey } from "@/lib/activity-types";
import { hentRingelisteMap, udledRingelisteMaerke } from "@/lib/ringeliste-maerke";
import { ArrowLeft, CalendarIcon, Mic, PhoneCall } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { da } from "date-fns/locale";
import { cn } from "@/lib/utils";
import { useViewAs } from "@/contexts/view-as-context";
import { useAfdeling } from "@/contexts/afdeling-context";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companyId: string;
  userId: string;
  /** Forvalgt type → spring trin 1 over */
  presetType?: ActivityTypeKey | null;
  /** Valgfri lokation-id at sætte på aktiviteten */
  locationId?: string | null;
  /** Opfølgningsdato skal udfyldes, før der kan gemmes. */
  kraevDato?: boolean;
  onSaved?: (gemt: { activityId: string | null; followUpDate: string | null }) => void;
  /**
   * Gemmer aktiviteten et andet sted end her (fx samlet med andre ændringer på serveren) og returnerer dens id.
   * Fejler den, bliver dialogen åben, og intet er gemt.
   */
  gemAktivitet?: (a: { type: ActivityTypeKey; note: string | null; followUpDate: string | null; afdelingNr: number | null }) => Promise<string | null>;
}

export function RegistrerAktivitetDialogV2({
  open,
  onOpenChange,
  companyId,
  userId,
  presetType = null,
  locationId = null,
  kraevDato = false,
  onSaved,
  gemAktivitet,
}: Props) {
  // Spærrer for dobbeltklik, før "saving" når at slå igennem i knappen.
  const gemmerRef = useRef(false);
  const [step, setStep] = useState<1 | 2>(presetType ? 2 : 1);
  const [type, setType] = useState<ActivityTypeKey | null>(presetType);
  const [note, setNote] = useState("");
  const [followUpDate, setFollowUpDate] = useState<Date | undefined>();
  const [users, setUsers] = useState<MentionableUser[]>([]);
  const [saving, setSaving] = useState(false);
  const [aktivRingeliste, setAktivRingeliste] = useState<string | null>(null);
  const { isImpersonating, viewAsName } = useViewAs();
  const { stampAfdelingNr } = useAfdeling();

  useEffect(() => {
    if (open && isImpersonating) {
      toast.error(`Read-only — du ser som ${viewAsName ?? "en anden sælger"}. Aktiviteter kan ikke registreres.`);
      onOpenChange(false);
    }
  }, [open, isImpersonating, viewAsName, onOpenChange]);

  useEffect(() => {
    if (open) {
      setType(presetType);
      setStep(presetType ? 2 : 1);
      setNote("");
      setFollowUpDate(undefined);
      fetchMentionableUsers(userId).then(setUsers);
      // Aktiv ringeliste? → kort info-linje øverst i dialogen
      setAktivRingeliste(null);
      hentRingelisteMap(supabase, [companyId])
        .then((m) => {
          const info = m.get(companyId);
          const maerke = info ? udledRingelisteMaerke(info) : null;
          if (maerke?.aktiv) setAktivRingeliste(info!.listeNavn ?? "ukendt liste");
        })
        .catch(() => {});
    }
  }, [open, presetType, userId, companyId]);

  // Vis dato-vælger automatisk for "opfølgning_aftalt"
  const showFollowUpHint = type === "opfølgning_aftalt";

  function pickType(key: ActivityTypeKey) {
    setType(key);
    setStep(2);
  }

  async function save() {
    if (!type) return;
    if (kraevDato && !followUpDate) {
      toast.error("Vælg en opfølgningsdato");
      return;
    }
    if (isImpersonating) {
      toast.error("Read-only — handling ikke tilladt");
      return;
    }
    if (gemmerRef.current) return;
    gemmerRef.current = true;
    setSaving(true);
    const trimmed = note.trim();
    const dato = followUpDate ? format(followUpDate, "yyyy-MM-dd") : null;
    let activityId: string | null = null;
    if (gemAktivitet) {
      try {
        activityId = await gemAktivitet({ type, note: trimmed || null, followUpDate: dato, afdelingNr: stampAfdelingNr ?? null });
      } catch (e) {
        toast.error("Kunne ikke gemme: " + (e instanceof Error ? e.message : "ukendt fejl"));
        setSaving(false);
        gemmerRef.current = false;
        return;
      }
    } else {
      const { data: inserted, error } = await supabase
        .from("activities")
        .insert({
          company_id: companyId,
          created_by: userId,
          activity_type: type as any,
          note: trimmed || null,
          next_followup_date: dato,
          location_id: locationId || null,
          ...(stampAfdelingNr != null ? { afdeling_nr: stampAfdelingNr } : {}),
        } as any)
        .select("id")
        .single();
      if (error) {
        toast.error("Kunne ikke gemme: " + error.message);
        setSaving(false);
        gemmerRef.current = false;
        return;
      }
      activityId = inserted?.id ?? null;
    }
    if (trimmed) {
      const n = await createMentionNotifications({
        note: trimmed,
        users,
        senderId: userId,
        companyId,
        activityId,
      });
      if (n > 0) {
        toast.success(`${n} ${n === 1 ? "kollega" : "kolleger"} notificeret`);
      }
    }
    toast.success("Aktivitet registreret");
    setSaving(false);
    gemmerRef.current = false;
    onOpenChange(false);
    onSaved?.({ activityId, followUpDate: dato });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0 gap-0 sm:rounded-lg">
        <DialogHeader className="px-5 pt-5 pb-3 border-b">
          <DialogTitle className="flex items-center gap-2">
            {step === 2 && !presetType && (
              <button
                onClick={() => setStep(1)}
                className="text-muted-foreground hover:text-foreground"
                aria-label="Tilbage"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            {step === 1 ? "Vælg aktivitetstype" : "Registrér aktivitet"}
          </DialogTitle>
        </DialogHeader>

        {aktivRingeliste && (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            <PhoneCall className="h-3.5 w-3.5 shrink-0" />
            Står på en aktiv ringeliste ({aktivRingeliste})
          </div>
        )}

        {step === 1 ? (
          <div className="p-4 grid grid-cols-2 gap-3">
            {ACTIVITY_TYPES.map(({ key, label, Icon, color, bg }) => (
              <button
                key={key}
                onClick={() => pickType(key)}
                className="flex flex-col items-center justify-center gap-2 rounded-lg border bg-card p-4 min-h-[100px] hover:bg-accent active:scale-95 transition-all"
              >
                <div className={cn("h-10 w-10 rounded-full flex items-center justify-center", bg)}>
                  <Icon className={cn("h-5 w-5", color)} />
                </div>
                <span className="text-sm font-medium text-center leading-tight">{label}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="p-4 space-y-4">
            {type && (() => {
              const def = ACTIVITY_TYPES.find((t) => t.key === type)!;
              const Icon = def.Icon;
              return (
                <div className="flex items-center gap-2 text-sm">
                  <div className={cn("h-8 w-8 rounded-full flex items-center justify-center", def.bg)}>
                    <Icon className={cn("h-4 w-4", def.color)} />
                  </div>
                  <span className="font-medium">{def.label}</span>
                </div>
              );
            })()}
            <div>
              <Label className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                <Mic className="h-3.5 w-3.5" />
                Note — tryk på mikrofonen på tastaturet for at diktere · @ for at tagge
              </Label>
              <MentionTextarea
                value={note}
                onChange={setNote}
                users={users}
                rows={6}
                placeholder="Hvad skete der?"
              />
            </div>
            {(showFollowUpHint || followUpDate || kraevDato) && (
              <div>
                <Label className="mb-1.5 block">Opfølgningsdato {kraevDato ? <span className="text-muted-foreground text-xs">(skal udfyldes)</span> : showFollowUpHint && <span className="text-muted-foreground text-xs">(anbefalet)</span>}</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !followUpDate && "text-muted-foreground",
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {followUpDate
                        ? format(followUpDate, "d. MMMM yyyy", { locale: da })
                        : "Vælg dato"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      selected={followUpDate}
                      onSelect={setFollowUpDate}
                      initialFocus
                      locale={da}
                      className="p-3 pointer-events-auto"
                    />
                  </PopoverContent>
                </Popover>
              </div>
            )}
            {!showFollowUpHint && !followUpDate && !kraevDato && (
              <button
                onClick={() => setFollowUpDate(new Date())}
                className="text-xs text-primary hover:underline"
                type="button"
              >
                + Tilføj opfølgningsdato
              </button>
            )}

            <Button
              onClick={save}
              disabled={saving || (kraevDato && !followUpDate)}
              size="lg"
              className="w-full h-12 text-base"
            >
              {saving ? "Gemmer…" : "Gem aktivitet"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
