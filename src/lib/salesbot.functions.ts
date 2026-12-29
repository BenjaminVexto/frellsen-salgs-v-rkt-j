import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { AGENT_KODER, agentGemFejltekst, erBygget, erKodeAgent, kanTaendes, resultatDetaljer, resultatTekst, type ResultatDetaljer } from "@/lib/salesbot/typer";
import { agentModelStatus, maaFaaPris, prisFejl, MODEL_STATUS_TEKST, type ApiModel, type ModelprisRaekke } from "@/lib/salesbot-modeller";
import { modeloversigt, type ModelDb } from "@/lib/salesbot/modeller.server";

/** SalesBot – serverfunktioner. Kun admin; læsning og ændringer sker med brugerens egen adgang (RLS). */

async function kraevAdmin(sb: any, userId: string) {
  const { data, error } = await sb.rpc("is_admin", { _user_id: userId });
  if (error) throw new Error("Adgangstjek fejlede");
  if (data !== true) throw new Error("Ingen adgang");
}

const fejl = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};

/** Fastlåst kø: job, der ikke er startet efter 2 minutter, markeres som fejl. En fejl her må aldrig vælte siden. */
async function rydKoe(sb: any) {
  const { error } = await sb.rpc("salesbot_ryd_koe");
  if (error) console.error("[salesbot] oprydning i køen fejlede", error.code ?? "fejl");
}

/** Databaseadgangen til modeloversigten – med brugerens egen adgang (RLS). */
function modelDb(sb: any, userId: string): ModelDb {
  return {
    erAdmin: async () => {
      const { data, error } = await sb.rpc("is_admin", { _user_id: userId });
      if (error) throw new Error("Adgangstjek fejlede");
      return data === true;
    },
    erTelemarketing: async () => {
      const { data, error } = await sb.rpc("er_telemarketing");
      if (error) throw new Error("Adgangstjek fejlede");
      return data === true;
    },
    laesCache: async () => {
      const { data, error } = await sb.from("salesbot_indstillinger").select("modeller, modeller_hentet_at").maybeSingle();
      fejl(error);
      return { modeller: Array.isArray(data?.modeller) ? (data.modeller as ApiModel[]) : null, hentet: (data?.modeller_hentet_at ?? null) as string | null };
    },
    gemCache: async (modeller, hentet) => {
      const { error } = await sb.from("salesbot_indstillinger").update({ modeller, modeller_hentet_at: hentet }).eq("id", true);
      fejl(error);
    },
    laesPriser: async () => {
      const { data, error } = await sb.from("salesbot_modelpriser").select("model, input_usd, output_usd, cache_read_usd, cache_write_usd, soegning_usd, max_prompt_tokens, aendret_at");
      fejl(error);
      return (data ?? []) as ModelprisRaekke[];
    },
  };
}

/** Nøglen læses her på serveren og gives kun videre til kaldet mod Models API – aldrig til browseren eller loggen. */
const modelDep = (sb: any, userId: string) => ({ db: modelDb(sb, userId), fetch: (u: string, i: RequestInit) => fetch(u, i), apiKey: process.env["ANTHROPIC_API_KEY"], nu: new Date() });

export type SalesbotJobLinje = {
  id: string;
  agent_kode: string;
  assignment_id: string;
  virksomhed: string | null;
  company_id: string | null;
  status: string;
  fejltekst: string | null;
  model: string | null;
  pris_usd: number;
  soegninger: number;
  input_tokens: number;
  output_tokens: number;
  proeve: boolean;
  detaljer: ResultatDetaljer | null;
  oprettet_at: string;
  afsluttet_at: string | null;
  resultat_tekst: string;
};

export const hentSalesbot = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    await rydKoe(sb);
    const [ind, profil, agenter, oversigt, job, modeller] = await Promise.all([
      sb.from("salesbot_indstillinger").select("aktiv, maanedsloft_usd, max_emner_pr_doegn, liste_id, stop_aarsag, aflever_direkte, handl_maaneder").maybeSingle(),
      sb.from("salesbot_profil").select("id, firma, maalgruppe, roller, budskaber, maa_ikke_loves, tone, naeste_skridt, afsender").eq("aktiv", true).maybeSingle(),
      sb.from("salesbot_agenter").select("kode, navn, instruks, model, max_soegninger, max_hentninger, max_tokens, aktiv, max_soegninger_nat").order("kode"),
      sb.rpc("salesbot_oversigt"),
      sb
        .from("salesbot_job")
        .select("id, agent_kode, assignment_id, status, fejltekst, model, pris_usd, soegninger, input_tokens, output_tokens, oprettet_at, afsluttet_at, resultat, proeve")
        // Søgninger efter nyheder (uden emne) har deres egen log på siden Oplagte emner.
        .not("assignment_id", "is", null)
        .order("oprettet_at", { ascending: false })
        .limit(50),
      modeloversigt(modelDep(sb, context.userId), "auto"),
    ]);
    for (const r of [ind, profil, agenter, oversigt, job]) fejl(r.error);

    const assignIds = [...new Set(((job.data ?? []) as any[]).map((j) => j.assignment_id as string))];
    const navne = new Map<string, { company_id: string; navn: string | null }>();
    if (assignIds.length) {
      const { data: a, error } = await sb.from("contact_list_assignments").select("id, company_id").in("id", assignIds);
      fejl(error);
      const cIds = [...new Set(((a ?? []) as any[]).map((x) => x.company_id as string))];
      const { data: c, error: cErr } = cIds.length ? await sb.from("companies").select("id, name").in("id", cIds) : { data: [], error: null };
      fejl(cErr);
      const cMap = new Map(((c ?? []) as any[]).map((x) => [x.id as string, x.name as string]));
      for (const x of (a ?? []) as any[]) navne.set(x.id, { company_id: x.company_id, navn: cMap.get(x.company_id) ?? null });
    }
    let listeNavn: string | null = null;
    if (ind.data?.liste_id) {
      const { data: l } = await sb.from("contact_lists").select("name").eq("id", ind.data.liste_id).maybeSingle();
      listeNavn = l?.name ?? null;
    }
    const o = (oversigt.data ?? {}) as Record<string, unknown>;
    return {
      indstillinger: {
        aktiv: !!ind.data?.aktiv,
        maanedsloft_usd: Number(ind.data?.maanedsloft_usd ?? 0),
        max_emner_pr_doegn: Number(ind.data?.max_emner_pr_doegn ?? 0),
        liste_id: (ind.data?.liste_id ?? null) as string | null,
        liste_navn: listeNavn,
        stop_aarsag: (ind.data?.stop_aarsag ?? null) as string | null,
        aflever_direkte: !!ind.data?.aflever_direkte,
        handl_maaneder: Number(ind.data?.handl_maaneder ?? 9),
      },
      noegle_findes: !!process.env["ANTHROPIC_API_KEY"],
      profil: (profil.data ?? null) as null | {
        id: string; firma: string; maalgruppe: string; roller: string; budskaber: string; maa_ikke_loves: string; tone: string; naeste_skridt: string; afsender: string;
      },
      agenter: ((agenter.data ?? []) as any[]).map((a) => ({
        kode: a.kode as string,
        navn: a.navn as string,
        instruks: a.instruks as string,
        model: a.model as string,
        max_soegninger: Number(a.max_soegninger),
        max_hentninger: Number(a.max_hentninger),
        max_tokens: Number(a.max_tokens),
        max_soegninger_nat: Number(a.max_soegninger_nat ?? 0),
        aktiv: !!a.aktiv,
        bygget: erBygget(a.kode),
        kode_agent: erKodeAgent(a.kode),
      })),
      modeller,
      forbrug_usd: Number(o["forbrug_usd"] ?? 0),
      reserveret_usd: Number(o["reserveret_usd"] ?? 0),
      emner_i_dag: Number(o["emner_i_dag"] ?? 0),
      i_koe: Number(o["i_koe"] ?? 0),
      log: ((job.data ?? []) as any[]).map(
        (j): SalesbotJobLinje => ({
          id: j.id,
          agent_kode: j.agent_kode,
          assignment_id: j.assignment_id,
          virksomhed: navne.get(j.assignment_id)?.navn ?? null,
          company_id: navne.get(j.assignment_id)?.company_id ?? null,
          status: j.status,
          fejltekst: j.fejltekst ?? null,
          model: j.model ?? null,
          pris_usd: Number(j.pris_usd ?? 0),
          soegninger: Number(j.soegninger ?? 0),
          input_tokens: Number(j.input_tokens ?? 0),
          output_tokens: Number(j.output_tokens ?? 0),
          proeve: j.proeve === true,
          detaljer: resultatDetaljer((j.resultat ?? null) as Record<string, unknown> | null),
          oprettet_at: j.oprettet_at,
          afsluttet_at: j.afsluttet_at ?? null,
          resultat_tekst: resultatTekst(j.agent_kode, (j.resultat ?? null) as Record<string, unknown> | null),
        }),
      ),
    };
  });

export const gemSalesbotIndstillinger = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        aktiv: z.boolean().optional(),
        maanedsloft_usd: z.number().min(0).max(10000).optional(),
        max_emner_pr_doegn: z.number().int().min(0).max(1000).optional(),
        aflever_direkte: z.boolean().optional(),
        handl_maaneder: z.number().int().min(1).max(24).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    if (Object.keys(data).length === 0) return { ok: true };
    const { data: r, error } = await sb.from("salesbot_indstillinger").update(data).eq("id", true).select("id");
    fejl(error);
    if (!r?.length) throw new Error("Indstillingerne blev ikke gemt");
    return { ok: true };
  });

export const gemSalesbotAgent = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        kode: z.enum(AGENT_KODER),
        aktiv: z.boolean().optional(),
        model: z.string().trim().min(1).max(100).optional(),
        max_soegninger: z.number().int().min(0).max(20).optional(),
        max_soegninger_nat: z.number().int().min(0).max(100).optional(),
        max_hentninger: z.number().int().min(0).max(20).optional(),
        max_tokens: z.number().int().min(100).max(16000).optional(),
        instruks: z.string().max(20000).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const { kode, ...felter } = data;
    if (felter.aktiv && !kanTaendes(kode)) throw new Error("Agenten er ikke bygget endnu");
    // En agent kan kun få en model, der er klar til brug: har pris og findes (når listen er kendt) i Models API.
    if (felter.model !== undefined) {
      const status = agentModelStatus(await modeloversigt(modelDep(sb, context.userId), "aldrig"), felter.model);
      if (status !== "ok") throw new Error(MODEL_STATUS_TEKST[status]);
    }
    if (Object.keys(felter).length === 0) return { ok: true };
    const { data: r, error } = await sb.from("salesbot_agenter").update(felter).eq("kode", kode).select("kode");
    if (error) {
      console.error("[salesbot] agent kunne ikke gemmes", kode, error.code ?? "fejl", error.message);
      throw new Error(agentGemFejltekst(kode, error));
    }
    if (!r?.length) throw new Error("Agenten blev ikke gemt");
    return { ok: true };
  });

/** "Opdatér modeller": henter listen fra Models API igen. Bruger ingen tokens. */
export const opdaterSalesbotModeller = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    const o = await modeloversigt(modelDep(sb, context.userId), "tving");
    return { besked: o.besked };
  });

const prisTal = z.number().positive().max(100000);
/** Tilføjer eller retter prisen på én model. Prisen indtastes altid af admin – den gættes eller kopieres aldrig. */
export const gemSalesbotModelpris = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        model: z.string().trim().min(1).max(100),
        input_usd: prisTal, output_usd: prisTal, cache_read_usd: prisTal, cache_write_usd: prisTal, soegning_usd: prisTal,
        max_prompt_tokens: z.number().int().positive().max(100_000_000).nullable(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    const o = await modeloversigt(modelDep(sb, context.userId), "aldrig");
    const f = prisFejl(data);
    if (f) throw new Error(f);
    if (!maaFaaPris(o, data.model)) throw new Error("Modellen findes hverken hos Claude eller i pristabellen. Tryk \"Opdatér modeller\", og prøv igen.");
    const { data: r, error } = await sb.from("salesbot_modelpriser").upsert({ ...data, aendret_at: new Date().toISOString() }, { onConflict: "model" }).select("model");
    fejl(error);
    if (!r?.length) throw new Error("Prisen blev ikke gemt");
    return { ok: true };
  });

const profilFelt = z.string().max(4000);
export const gemSalesbotProfil = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        firma: profilFelt, maalgruppe: profilFelt, roller: profilFelt, budskaber: profilFelt,
        maa_ikke_loves: profilFelt, tone: profilFelt, naeste_skridt: profilFelt, afsender: profilFelt,
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    const { data: r, error } = await sb.from("salesbot_profil").update(data).eq("aktiv", true).select("id");
    fejl(error);
    if (!r?.length) {
      const { error: iErr } = await sb.from("salesbot_profil").insert({ ...data, aktiv: true });
      fejl(iErr);
    }
    return { ok: true };
  });

/** Status til en egen liste: er SalesBot tændt, og hvad er seneste job pr. emne og agent. */
export const salesbotListeStatus = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ list_id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    await rydKoe(sb);
    const [ind, agenter, job] = await Promise.all([
      sb.from("salesbot_indstillinger").select("aktiv, stop_aarsag").maybeSingle(),
      sb.from("salesbot_agenter").select("kode, aktiv").in("kode", ["2", "3"]),
      sb
        .from("salesbot_job")
        .select("id, agent_kode, assignment_id, status, fejltekst, oprettet_at, contact_list_assignments!inner(contact_list_id)")
        .eq("contact_list_assignments.contact_list_id", data.list_id)
        .order("oprettet_at", { ascending: false })
        .limit(1000),
    ]);
    for (const r of [ind, agenter, job]) fejl(r.error);
    const set = new Set<string>();
    const seneste: { assignment_id: string; agent_kode: string; status: string; fejltekst: string | null }[] = [];
    for (const j of (job.data ?? []) as any[]) {
      const k = `${j.assignment_id}:${j.agent_kode}`;
      if (set.has(k)) continue;
      set.add(k);
      seneste.push({ assignment_id: j.assignment_id, agent_kode: j.agent_kode, status: j.status, fejltekst: j.fejltekst ?? null });
    }
    const a = new Map(((agenter.data ?? []) as any[]).map((x) => [x.kode as string, !!x.aktiv]));
    return {
      aktiv: !!ind.data?.aktiv,
      stop_aarsag: (ind.data?.stop_aarsag ?? null) as string | null,
      agent2: a.get("2") ?? false,
      agent3: a.get("3") ?? false,
      job: seneste,
    };
  });

export const bestilSalesbot = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) =>
    z
      .object({
        agent: z.enum(["2", "3"]),
        assignment_ids: z.array(z.string().uuid()).min(1).max(200),
        nyt_oplaeg: z.boolean().optional(),
        /** Prøvekørsel (kun agent 2): resultatet gemmes kun i jobloggen. */
        proeve: z.boolean().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await kraevAdmin(sb, context.userId);
    // Databasen afviser, når SalesBot eller agenten er slukket, og opretter aldrig to åbne job for samme emne.
    // Fastlåste job ryddes i samme kald, før der bestilles nyt.
    const { data: rows, error } =
      data.proeve && data.agent === "2"
        ? await sb.rpc("salesbot_bestil_proeve", { _assignment_ids: data.assignment_ids })
        : await sb.rpc("salesbot_bestil", { _agent: data.agent, _assignment_ids: data.assignment_ids, _nyt_oplaeg: data.nyt_oplaeg ?? false });
    fejl(error);
    const jobIds = ((rows ?? []) as any[]).map((r) => r.job_id as string);
    const { startSalesbotJob } = await import("@/lib/salesbot/start.server");
    const start = jobIds.length ? await startSalesbotJob(jobIds) : { startet: 0, fejl: null };
    return {
      bestilt: start.startet,
      sprunget_over: data.assignment_ids.length - jobIds.length,
      startfejl: jobIds.length - start.startet,
      fejl: start.fejl,
    };
  });
