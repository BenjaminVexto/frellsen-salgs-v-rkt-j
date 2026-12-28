import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { berigDirektoerer, type BerigSvar } from "@/lib/cvr-direktoer";
import { DIREKTOER_TRIN, koerDirektoerKoe, type DirektoerKoeDb, type DirektoerTrin, type KoeSvar } from "@/lib/cvr-direktoer-koe";

const sb = supabaseAdmin as any;

/** Databasen bag baggrundskørslen: kun service-role SQL-funktioner, så lås, optælling og stop sker ét sted. */
export const direktoerKoeDb: DirektoerKoeDb = {
  async tagTrin() {
    const { data, error } = await sb.rpc("cvr_direktoer_tag_trin", { _trin: DIREKTOER_TRIN });
    if (error) throw new Error(error.message);
    const r = (data ?? [])[0];
    return r ? ({ job_id: r.job_id, naeste: r.naeste, total: r.total, ids: r.ids ?? [] } as DirektoerTrin) : null;
  },
  async gemTrin(trin, svar) {
    const { data, error } = await sb.rpc("cvr_direktoer_gem_trin", {
      _job: trin.job_id, _naeste_foer: trin.naeste, _antal: trin.ids.length, _fundet: svar.fundet, _oprettet: svar.oprettet, _resultat: svar.resultat,
    });
    if (error) throw new Error(error.message);
    return data === true;
  },
  async trinFejl(jobId, fejl) {
    const { data, error } = await sb.rpc("cvr_direktoer_trin_fejl", { _job: jobId, _fejl: fejl });
    if (error) throw new Error(error.message);
    return (data as string | null) ?? null;
  },
};

/** Ét trin af direktør-køen. Kaldes af P-enhedssynkens arbejder efter dens egne job, så tempoet mod CVR er samlet. */
export async function koerDirektoerKoeServer(): Promise<KoeSvar> {
  return koerDirektoerKoe(direktoerKoeDb, async (ids): Promise<BerigSvar> => {
    const user = process.env["CVR_USERNAME"];
    const pass = process.env["CVR_PASSWORD"];
    if (!user || !pass) throw new Error("CVR-adgang mangler");
    return berigDirektoerer(sb, ids, { user, pass });
  });
}
