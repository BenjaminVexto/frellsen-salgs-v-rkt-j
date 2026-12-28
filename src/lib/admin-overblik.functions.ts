import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { hentAlle } from "@/lib/hent-alle";
import { koebenhavnDato } from "@/lib/ugens-fem";
import {
  TALTE_AKTIVITETSTYPER, aktivitetSaelgere, driftLinjer, koebenhavnMidnat, kraeverHandling, taelAktiviteter, tomtTal,
  type AabenSag, type AktivitetTal, type DriftLinje, type HandlingGruppe, type SaelgerProfil, type TragtTal,
} from "@/lib/admin-overblik";

/** Admin-overblik – kun læsning, kun admin. Data læses med brugerens egen adgang (RLS). */

async function kraevAdmin(sb: any, userId: string) {
  const { data, error } = await sb.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (error) throw new Error("Adgangstjek fejlede");
  if (data !== true) throw new Error("Kun administratorer");
}

const AABNE = ["moede_booket", "tilbud_sendt"];

type OppRaekke = {
  id: string; company_id: string; assigned_to: string | null; status_v2: string; moede_at: string | null;
  moede_udfald: string | null; next_followup_date: string | null; created_at: string; companies: { name: string } | null;
};

async function antal(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await q;
  if (error || count == null) throw new Error(error?.message ?? "Optælling fejlede");
  return count;
}

/** En driftskontrol, der ikke kan laves, udelades (null) i stedet for at vælte siden. */
async function forsoeg<T>(f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch (e) {
    console.error("Admin-overblik: driftskontrol udeladt", e);
    return null;
  }
}

export type AdminOverblikSvar = { today: string; handling: HandlingGruppe[]; tragt: TragtTal; drift: DriftLinje[] };

/** Sektionerne uden datofilter: kræver handling, fra møde til kunde og drift. */
export const getAdminOverblik = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }): Promise<AdminOverblikSvar> => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const nu = new Date();
    const syvDage = new Date(nu.getTime() - 7 * 86_400_000).toISOString();
    const taelStatus = (s: string) => antal(sb.from("sales_opportunities").select("id", { count: "exact", head: true }).eq("status_v2", s));

    const [sager, profiler, moeder, tilbud, vundet, tabt, penhedFejl, cvrFejl, faktura, salesbotFejl, direktoerFejl] = await Promise.all([
      hentAlle<OppRaekke>((f, t) =>
        sb.from("sales_opportunities")
          .select("id, company_id, assigned_to, status_v2, moede_at, moede_udfald, next_followup_date, created_at, companies(name)")
          .in("status_v2", AABNE).order("id").range(f, t),
      ),
      sb.from("profiles").select("id, full_name, is_active"),
      taelStatus("moede_booket"), taelStatus("tilbud_sendt"), taelStatus("vundet"), taelStatus("tabt"),
      forsoeg(() => antal(sb.from("cvr_penhed_sync_jobs").select("id", { count: "exact", head: true }).eq("status", "failed").gte("created_at", syvDage))),
      forsoeg(() => antal(sb.from("cvr_enrichment_jobs").select("id", { count: "exact", head: true }).eq("status", "failed").gte("created_at", syvDage))),
      forsoeg(async () => {
        const { data, error } = await sb.from("invoice_import_jobs").select("status, created_at").order("created_at", { ascending: false }).limit(1);
        if (error) throw new Error(error.message);
        const seneste = (data ?? [])[0] as { status: string; created_at: string } | undefined;
        return seneste?.status === "failed" ? koebenhavnDato(new Date(seneste.created_at)) : "";
      }),
      forsoeg(() => antal(sb.from("salesbot_job").select("id", { count: "exact", head: true }).eq("status", "fejl").gte("oprettet_at", syvDage))),
      forsoeg(() => antal(sb.from("cvr_direktoer_job").select("id", { count: "exact", head: true }).eq("status", "fejl").gte("opdateret_at", syvDage))),
    ]);
    if (profiler.error) throw new Error(profiler.error.message);
    const pMap = new Map<string, { full_name: string | null; is_active: boolean }>(
      ((profiler.data ?? []) as { id: string; full_name: string | null; is_active: boolean }[]).map((p) => [p.id, p]),
    );
    const aabne: AabenSag[] = sager.map((o) => ({
      id: o.id, companyId: o.company_id, virksomhed: o.companies?.name ?? "Ukendt virksomhed", saelgerId: o.assigned_to, status: o.status_v2,
      moedeAt: o.moede_at, moedeUdfald: o.moede_udfald, opfoelgning: o.next_followup_date, oprettet: o.created_at,
    }));
    return {
      today: koebenhavnDato(nu),
      handling: kraeverHandling(aabne, pMap, nu),
      tragt: { moede_booket: moeder, tilbud_sendt: tilbud, vundet, tabt },
      drift: driftLinjer({ penhedFejl, cvrFejl, fakturaFejlet: faktura || null, salesbotFejl, direktoerFejl }),
    };
  });

export type AktivitetLinje = { id: string; navn: string; tal: AktivitetTal; seneste: string | null };

const dato = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Aktivitet pr. sælger i perioden [fra, til) – datoer i Europe/Copenhagen. */
export const getAdminAktivitet = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .inputValidator((d: unknown) => z.object({ fra: dato, til: dato }).parse(d))
  .handler(async ({ context, data }): Promise<AktivitetLinje[]> => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);

    // Sælgernummeret (kendetegnet for den interne konto) kan kun læses på serveren – efter admintjekket ovenfor.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: roller, error: rErr }, { data: profiler, error: pErr }] = await Promise.all([
      sb.from("user_roles").select("user_id").eq("role", "saelger"),
      supabaseAdmin.from("profiles").select("id, full_name, is_active, salesperson_no"),
    ]);
    if (rErr) throw new Error(rErr.message);
    if (pErr) throw new Error(pErr.message);
    const saelgerIds = new Set(((roller ?? []) as { user_id: string }[]).map((r) => r.user_id));
    const saelgere = ((profiler ?? []) as SaelgerProfil[]).filter((p) => saelgerIds.has(p.id) && p.is_active);
    if (!saelgere.length) return [];
    const ids = saelgere.map((p) => p.id);

    // Login læses kun på serveren; kan det ikke læses, afgør de øvrige kriterier.
    const login = await forsoeg(async () => {
      const ud = new Map<string, boolean>();
      for (let side = 1; side <= 20; side++) {
        const { data: u, error } = await supabaseAdmin.auth.admin.listUsers({ page: side, perPage: 200 });
        if (error) throw new Error(error.message);
        for (const x of u.users) ud.set(x.id, !!x.last_sign_in_at);
        if (u.users.length < 200) break;
      }
      return ud;
    });

    const [raekker, pr] = await Promise.all([
      hentAlle<{ created_by: string | null; activity_type: string }>((f, t) =>
        sb.from("activities").select("created_by, activity_type")
          .in("created_by", ids).in("activity_type", TALTE_AKTIVITETSTYPER)
          .gte("udfoert_at", koebenhavnMidnat(data.fra)).lt("udfoert_at", koebenhavnMidnat(data.til))
          .order("id").range(f, t),
      ),
      Promise.all(ids.map(async (id) => {
        const [seneste, alle, emner, sager] = await Promise.all([
          // Seneste aktivitet af de typer, der tæller i kolonnerne – uafhængigt af datofilteret.
          sb.from("activities").select("udfoert_at").eq("created_by", id).in("activity_type", TALTE_AKTIVITETSTYPER).order("udfoert_at", { ascending: false }).limit(1),
          antal(sb.from("activities").select("id", { count: "exact", head: true }).eq("created_by", id)),
          antal(sb.from("contact_list_assignments").select("id", { count: "exact", head: true }).eq("assigned_to", id).is("overtaget_at", null)),
          antal(sb.from("sales_opportunities").select("id", { count: "exact", head: true }).eq("assigned_to", id).in("status_v2", AABNE)),
        ]);
        if (seneste.error) throw new Error(seneste.error.message);
        const s = ((seneste.data ?? [])[0] as { udfoert_at: string } | undefined)?.udfoert_at ?? null;
        return [id, { seneste: s ? koebenhavnDato(new Date(s)) : null, alle, emner, sager }] as const;
      })),
    ]);
    const brug = new Map(pr);
    const tal = taelAktiviteter(raekker);
    return aktivitetSaelgere(saelgere, (id) => {
      const b = brug.get(id);
      return { harLoggetInd: login ? (login.get(id) ?? false) : null, harAktivitet: (b?.alle ?? 0) > 0, harEmner: (b?.emner ?? 0) > 0, harSager: (b?.sager ?? 0) > 0 };
    }).map((p) => ({ id: p.id, navn: p.full_name?.trim() || "Uden navn", tal: tal.get(p.id) ?? tomtTal(), seneste: brug.get(p.id)?.seneste ?? null }));
  });
