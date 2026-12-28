import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { ArrowLeft, Pencil, Tag } from "lucide-react";
import { toast } from "sonner";
import { PrismatrixTable } from "@/components/prismatrix-table";
import { KamVaelger } from "@/components/kam-vaelger";
import { getPrisgruppe, saetKam } from "@/lib/kam.functions";
import { EditDialog } from "./aftaler.index";

export const Route = createFileRoute("/_authenticated/aftaler/kp2/$code")({
  component: KP2DetailPage,
});

/** En prisgruppe fra Visma uden egne CRM-oplysninger. Navnet kommer fra Visma og vises altid sammen med koden. */
function KP2DetailPage() {
  const { code } = Route.useParams();
  const navigate = useNavigate();
  const auth = useAuth();
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [gemmer, setGemmer] = useState(false);
  const canEdit = auth.role === "admin";
  const hent = useServerFn(getPrisgruppe);
  const gem = useServerFn(saetKam);
  const q = useQuery({
    queryKey: ["prisgruppe", "kp2", code],
    queryFn: () => hent({ data: { niveau: "kp2", kode: code } }),
  });
  const g = q.data;
  // Har prisgruppen allerede egne oplysninger i CRM'et, vises aftalesiden i stedet.
  const aftaleId = g?.aftale_id ?? null;
  useEffect(() => {
    if (aftaleId) void navigate({ to: "/aftaler/$id", params: { id: aftaleId }, replace: true });
  }, [aftaleId, navigate]);
  const navn = g?.har_navn ? g.navn : `Kundeprisgruppe 2 — ${code}`;
  const initialValues = useMemo(
    () => ({
      name: navn,
      kp2_code: code,
      is_public_sector: false,
      ansvarlig_id: g?.kam_id ?? null,
      maskiner_folger_hovedaftale: g?.arvet_hak ?? false,
    }),
    [code, navn, g?.kam_id, g?.arvet_hak],
  );
  const vaelgKam = async (id: string | null) => {
    setGemmer(true);
    try {
      await gem({ data: { maal: { type: "gruppe", niveau: "kp2", kode: code }, kam_user_id: id } });
      await qc.invalidateQueries({ queryKey: ["prisgruppe", "kp2", code] });
      toast.success(id ? "KAM er gemt" : "KAM er fjernet");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Kunne ikke gemme KAM");
    } finally {
      setGemmer(false);
    }
  };
  return (
    <div className="px-4 md:px-8 py-6 md:py-8 max-w-6xl mx-auto">
      <Link
        to="/aftaler"
        className="text-sm text-muted-foreground hover:underline inline-flex items-center gap-1 mb-4"
      >
        <ArrowLeft className="h-4 w-4" /> Alle aftaler
      </Link>

      <Card className="p-5 mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
              <Tag className="h-5 w-5 text-primary" />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-semibold break-words">
                {navn} <span className="font-mono text-sm font-normal text-muted-foreground">KP2 {code}</span>
              </h1>
              <p className="text-sm text-muted-foreground">
                Prisaftale fra Visma{g ? ` · ${g.aktive} aktive / ${g.konti} virksomheder` : ""}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <KamVaelger vaerdi={g?.kam_id ?? null} navn={g?.kam_navn ?? null} kanRette={canEdit && !!g} optaget={gemmer} onVaelg={(id) => void vaelgKam(id)} className="h-9" />
            {canEdit && (
              <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                <Pencil className="h-4 w-4 mr-1.5" /> Tilføj oplysninger
              </Button>
            )}
          </div>
        </div>
      </Card>

      <PrismatrixTable kp2={code} />
      <EditDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        agreement={null}
        initialValues={initialValues}
        onSaved={(result) => {
          if (result?.id) {
            navigate({ to: "/aftaler/$id", params: { id: result.id } });
          }
        }}
      />
    </div>
  );
}
