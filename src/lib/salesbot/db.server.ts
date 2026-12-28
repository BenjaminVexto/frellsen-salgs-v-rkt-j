import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { koerJob, type Job, type JobResultat, type Kontekst, type MotorDb } from "./motor.server";
import type { Modelpris } from "./pris";

/** Motorens eneste vej til databasen. Alle regler (kø, loft, kvote, kontakt, oplæg) ligger i SQL-funktionerne. */

const db = () => supabaseAdmin as any;

async function rpc<T>(navn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(navn, args);
  if (error) throw new Error(`${navn}: ${error.message}`);
  return data as T;
}

const tal = (v: unknown): number => Number(v ?? 0);

export const motorDb: MotorDb = {
  async claim(jobId) {
    const r = await rpc<Job[] | null>("salesbot_claim", { _job: jobId });
    return r?.[0] ?? null;
  },

  async hentKontekst(job): Promise<Kontekst> {
    const sb = db();
    const [{ data: agent }, { data: profil }, { data: emne }] = await Promise.all([
      sb.from("salesbot_agenter").select("kode, navn, instruks, model, max_soegninger, max_hentninger, max_tokens, aktiv").eq("kode", job.agent_kode).maybeSingle(),
      sb.from("salesbot_profil").select("firma, maalgruppe, roller, budskaber, maa_ikke_loves, tone, naeste_skridt, afsender").eq("aktiv", true).maybeSingle(),
      // Kun de felter, der må sendes videre – se bygEmneData.
      sb.from("contact_list_assignments").select("company_id, anledning, anledning_url, anledning_dato").eq("id", job.assignment_id).maybeSingle(),
    ]);
    const companyId = emne?.company_id as string | undefined;
    const [{ data: pris }, { data: virksomhed }, { data: kontakter }] = await Promise.all([
      agent ? sb.from("salesbot_modelpriser").select("*").eq("model", agent.model).maybeSingle() : Promise.resolve({ data: null }),
      companyId
        ? sb.from("companies")// email læses kun for at udlede domænet (muligeDomaener); selve adressen sendes aldrig videre.
            .select("name, cvr, address, zip, city, industry, main_branch_text, employees, website, phone, email").eq("id", companyId).maybeSingle()
        : Promise.resolve({ data: null }),
      companyId
        ? sb.from("contacts").select("name, title, is_primary").eq("company_id", companyId).order("is_primary", { ascending: false }).limit(20)
        : Promise.resolve({ data: [] }),
    ]);
    const modelpris: Modelpris | null = pris
      ? {
          input_usd: tal(pris.input_usd),
          output_usd: tal(pris.output_usd),
          cache_read_usd: tal(pris.cache_read_usd),
          cache_write_usd: tal(pris.cache_write_usd),
          soegning_usd: tal(pris.soegning_usd),
          max_prompt_tokens: pris.max_prompt_tokens ?? null,
        }
      : null;
    return { agent: agent ?? null, profil: profil ?? null, pris: modelpris, virksomhed: virksomhed ?? null, emne: emne ?? null, kontakter: kontakter ?? [] };
  },

  foerKald: (jobId, reserverUsd) => rpc<string | null>("salesbot_foer_kald", { _job: jobId, _reserver: reserverUsd }),

  async efterKald(jobId, f, prisUsd) {
    await rpc("salesbot_efter_kald", {
      _job: jobId,
      _input: f.input_tokens,
      _output: f.output_tokens,
      _cache_read: f.cache_read_tokens,
      _cache_write: f.cache_write_tokens,
      _soegninger: f.soegninger,
      _pris: prisUsd,
    });
  },

  fejl: (jobId, tekst, proevIgen) => rpc<string | null>("salesbot_fejl", { _job: jobId, _fejl: tekst, _igen: proevIgen }),
  async noegleAfvist(jobId) {
    await rpc("salesbot_noegle_afvist", { _job: jobId });
  },
  gemKontakt: (jobId, resultat) => rpc<string | null>("salesbot_gem_kontakt", { _job: jobId, _r: resultat }),
  async gemProeve(jobId, resultat) {
    await rpc("salesbot_gem_proeve", { _job: jobId, _r: resultat });
  },
  gemOplaeg: (jobId, oplaeg, resultat) => rpc<boolean>("salesbot_gem_oplaeg", { _job: jobId, _oplaeg: oplaeg, _r: resultat }),
};

/** Kører ét job med de rigtige afhængigheder. Kaster kun, når jobbet er lagt tilbage i kø og skal prøves igen. */
export async function koerSalesbotJob(jobId: string): Promise<Pick<JobResultat, "status" | "naesteJobId">> {
  const r = await koerJob(jobId, {
    db: motorDb,
    fetch: (input, init) => fetch(input, init),
    apiKey: process.env["ANTHROPIC_API_KEY"],
    vent: (ms) => new Promise((ok) => setTimeout(ok, ms)),
  });
  if (r.status === "proev_igen") throw new Error(`SalesBot-job prøves igen: ${r.besked ?? "midlertidig fejl"}`);
  return { status: r.status, naesteJobId: r.naesteJobId ?? null };
}
