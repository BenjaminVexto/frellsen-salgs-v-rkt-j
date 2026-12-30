import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { danskDato, kraevEmneAdgang, type Brancheregel } from "@/lib/salesbot/emner";
import { bygLog, hoejstPris, kunneIkkeLoeses, loesStatus, reneDomaener, type Forslag, type JobLog, type SignalUdkast } from "@/lib/salesbot/soegning";

/**
 * Søgning efter nyheder (SalesBot agent 1B) – serverfunktioner. Kun administrator; bureauet og sælgere afvises her og
 * igen i databasen. Søgningerne startes kun som App Workflow; her kaldes ingen model.
 */

const fejl = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};

async function adgang(sb: any, userId: string) {
  await kraevEmneAdgang({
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
  });
}

export const hentNyhedssoegning = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { hentSoegeGrundlag, planFraGrundlag, loesOverblik, kontrolOverblik } = await import("@/lib/salesbot/soeg-db.server");
    const [g, job, uklare, loes, kontrol] = await Promise.all([
      hentSoegeGrundlag(sb),
      sb.from("salesbot_job").select("id, koersel_id, koersel_type, status, fejltekst, model, oprettet_at, pris_usd, soegninger, kald, resultat")
        .in("agent_kode", ["1B", "1C"]).not("koersel_id", "is", null).order("oprettet_at", { ascending: false }).limit(240),
      sb.from("salesbot_signal").select("id, navn, type, tekst, kilde_url, kilde_dato, haendelse_dato, data, oprettet_at")
        .eq("kilde", "nyhed").eq("vurdering", "god").is("cvr", null).is("company_id", null).is("behandlet_at", null).order("oprettet_at", { ascending: false }).limit(100),
      loesOverblik(sb, new Date(), true),
      kontrolOverblik(sb, new Date()),
    ]);
    fejl(job.error); fejl(uklare.error);
    const idag = danskDato(new Date());
    const pris = g.agent ? g.priser[g.agent.model] : undefined;
    // Forventet pris: det højeste, en kørsel kan koste med de nuværende grænser (det beløb, der reserveres mod loftet).
    const nat = planFraGrundlag({ ...g, hovedAktiv: true }, "manuel", idag);
    const sammenlign = Object.fromEntries(Object.entries(g.priser).map(([model, p]) => [model, g.agent ? hoejstPris(nat.job.slice(0, 1), g.agent, p) : 0]));
    return {
      hoved_aktiv: g.hovedAktiv,
      agent: g.agent,
      model_har_pris: !!pris,
      distrikter: g.distrikter,
      omraader: g.omraader,
      emner: g.emner.map((e) => ({ ...e, omfang: e.omfang ?? "by" })),
      kildegrupper: g.kildegrupper,
      plan: nat.job.map((j) => ({ distrikt: j.plan.distrikt_navn, soegninger: j.plan.soegninger.map((s) => s.tekst), stop: j.stop })),
      hoejst_usd: g.agent && pris ? hoejstPris(nat.job, g.agent, pris) : null,
      sammenlign_usd: sammenlign,
      log: bygLog(((job.data ?? []) as any[]).map((j): JobLog => ({
        id: j.id, koersel_id: j.koersel_id, koersel_type: j.koersel_type, status: j.status, fejltekst: j.fejltekst ?? null, model: j.model ?? null,
        oprettet_at: j.oprettet_at, pris_usd: Number(j.pris_usd ?? 0), soegninger: Number(j.soegninger ?? 0), kald: Number(j.kald ?? 0), resultat: j.resultat ?? null,
      }))).slice(0, 30),
      // Uløste fund, botten selv arbejder på, og det, en ny behandling højst kan koste.
      loes,
      // Nye fund, der venter på kontrollanten, og hvad næste kontrol højst kan koste.
      kontrol,
      // "Skal afklares" er kun de fund, botten ikke kunne løse efter 3 nætter – med det, den har prøvet.
      uklare: ((uklare.data ?? []) as any[]).filter((s) => kunneIkkeLoeses(s.data)).map((s) => ({
        proevet: loesStatus(s.data).proevet,
        id: s.id as string, navn: (s.navn ?? "Ukendt") as string, by: (s.data?.by ?? null) as string | null, tekst: s.tekst as string,
        kilde_url: (s.kilde_url ?? null) as string | null, kilde_dato: (s.kilde_dato ?? null) as string | null, oprettet_at: s.oprettet_at as string,
        forslag: (Array.isArray(s.data?.forslag) ? s.data.forslag : []) as Forslag[],
      })),
    };
  });

/** "Søg nu" og "Sammenlign modeller". Kræver hovedafbryderen, men ikke at agent 1B er tændt; budgetvagten gælder hvert kald. */
export const startNyhedssoegning = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ type: z.enum(["manuel", "sammenlign"]), distriktId: z.string().uuid().optional(), noegle: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { hentSoegeGrundlag, planFraGrundlag } = await import("@/lib/salesbot/soeg-db.server");
    const g = await hentSoegeGrundlag(sb);
    const plan = planFraGrundlag(g, data.type, danskDato(new Date()), data.distriktId);
    if (plan.grund) throw new Error(plan.grund);
    if (data.type === "manuel" && !(g.agent && g.priser[g.agent.model])) throw new Error("Agentens model mangler en pris");
    const { data: aaben } = await sb.from("salesbot_job").select("id").eq("agent_kode", "1B").in("status", ["koe", "koerer"]).gte("oprettet_at", new Date(Date.now() - 30 * 60000).toISOString()).limit(1);
    if (aaben?.length) throw new Error("Der kører allerede en søgning");
    const { startSoegning } = await import("@/lib/salesbot/soeg-start.server");
    await startSoegning({ type: data.type, ...(data.distriktId ? { distriktId: data.distriktId } : {}), bestiltAf: context.userId }, `soeg:${data.noegle}`);
    return { ok: true };
  });

/** "Behandl kendte fund igen": finder virksomheden bag de gemte fund uden nye nyhedssøgninger. Intet afleveres. */
export const behandlKendteFund = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ noegle: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: ind } = await sb.from("salesbot_indstillinger").select("aktiv").maybeSingle();
    if (!ind?.aktiv) throw new Error("SalesBot er slukket");
    const { data: aaben } = await sb.from("salesbot_job").select("id").in("agent_kode", ["1B", "1C"]).in("status", ["koe", "koerer"]).gte("oprettet_at", new Date(Date.now() - 30 * 60000).toISOString()).limit(1);
    if (aaben?.length) throw new Error("Der kører allerede en søgning eller behandling");
    const { startBehandling } = await import("@/lib/salesbot/aflevering.server");
    await startBehandling(context.userId, `behandl:${data.noegle}`);
    return { ok: true };
  });

/** "Skal afklares": administratoren vælger virksomheden (et forslag eller et CVR-nummer) – eller ingen af dem. */
export const afklarFund = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid(), cvr: z.string().regex(/^\d{8}$/).nullable() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: s, error } = await sb.from("salesbot_signal").select("id, navn, type, haendelse_dato, planlagt, kilde_url, kilde_dato, tekst, data").eq("id", data.id).is("cvr", null).maybeSingle();
    fejl(error);
    if (!s) throw new Error("Fundet er allerede afklaret");
    const stempel = { vurderet_at: new Date().toISOString(), vurderet_af: context.userId };
    if (!data.cvr) {
      const { error: e } = await sb.from("salesbot_signal").update({ vurdering: "stoej", vurdering_aarsag: "Virksomheden kunne ikke findes", ...stempel }).eq("id", s.id);
      fejl(e);
      return { udfald: "fjernet" as const, grund: null };
    }
    const { koblingDb } = await import("@/lib/salesbot/soeg-db.server");
    const { koblFund } = await import("@/lib/salesbot/soeg-motor.server");
    const nu = new Date();
    const db = koblingDb(sb, null, nu);
    const { data: regler, error: rFejl } = await sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, aktiv");
    fejl(rFejl);
    const { forslag: _forslag, ...rest } = (s.data ?? {}) as Record<string, unknown>;
    const udkast: SignalUdkast = { company_id: null, navn: s.navn ?? "", type: s.type, haendelse_dato: s.haendelse_dato, planlagt: s.planlagt, kilde: "nyhed", kilde_url: s.kilde_url, kilde_dato: s.kilde_dato, tekst: s.tekst, data: rest };
    // Det uafklarede fund bliver selv til signalet: koblingen kontrollerer filter og dubletter, og rækken opdateres her.
    let nyP: string | null = null;
    let nyKonto: string | null = null;
    let nyData: Record<string, unknown> = rest;
    const r = await koblFund(udkast, { cvr: data.cvr, p: null }, { ...db, gemSignal: async (x) => { nyP = x.p_nummer; nyKonto = x.company_id ?? null; nyData = x.data; return s.id as string; } }, { idag: danskDato(nu), regler: (regler ?? []) as Brancheregel[], gem: true });
    if (r.udfald === "nyt" || r.udfald === "kunde") {
      const { error: e } = await sb.from("salesbot_signal").update({ cvr: data.cvr, company_id: nyKonto, p_nummer: nyP, data: nyData }).eq("id", s.id);
      fejl(e);
      return { udfald: "koblet" as const, grund: null };
    }
    // Kunde, frafald i filteret eller samme hændelse som et kendt signal: fundet fjernes fra "Skal afklares".
    const { error: e } = await sb.from("salesbot_signal").delete().eq("id", s.id);
    fejl(e);
    return { udfald: "faldt_fra" as const, grund: r.aarsag };
  });

export const gemSoegeomraade = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid().optional(), distrikt_id: z.string().uuid(), byer: z.array(z.string().trim().min(2).max(40)).min(1).max(6), aktiv: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const raekke = { distrikt_id: data.distrikt_id, byer: [...new Set(data.byer)], aktiv: data.aktiv, updated_by: context.userId, updated_at: new Date().toISOString() };
    const q = data.id ? sb.from("salesbot_soegeomraade").update(raekke).eq("id", data.id) : sb.from("salesbot_soegeomraade").insert({ ...raekke, sort: 99 });
    const { data: r, error } = await q.select("id");
    fejl(error);
    if (!r?.length) throw new Error("Søgeområdet blev ikke gemt");
    return { ok: true };
  });

export const gemSoegeemne = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid().optional(), tekst: z.string().trim().min(3).max(120), aktiv: z.boolean(), omfang: z.enum(["by", "land"]).optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const raekke = { tekst: data.tekst, aktiv: data.aktiv, ...(data.omfang ? { omfang: data.omfang } : {}), updated_by: context.userId, updated_at: new Date().toISOString() };
    const q = data.id ? sb.from("salesbot_soegeemne").update(raekke).eq("id", data.id) : sb.from("salesbot_soegeemne").insert({ ...raekke, sort: 99 });
    const { data: r, error } = await q.select("id");
    if (error?.code === "23505") throw new Error("Søgeemnet findes allerede");
    fejl(error);
    if (!r?.length) throw new Error("Søgeemnet blev ikke gemt");
    return { ok: true };
  });

/** Kildegrupper til de landsdækkende søgninger. Domænerne kontrolleres: alt, der ikke er et domæne, afvises med navnet. */
export const gemKildegruppe = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid().optional(), navn: z.string().trim().min(2).max(80), domaener: z.array(z.string().trim().min(1).max(100)).min(1).max(20), aktiv: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const d = reneDomaener(data.domaener);
    if (d.ugyldige.length) throw new Error(`Ikke et domæne: ${d.ugyldige.join(", ")}. Skriv fx avisen.dk`);
    if (!d.ok.length) throw new Error("Skriv mindst ét domæne");
    const raekke = { navn: data.navn, domaener: d.ok, aktiv: data.aktiv, updated_by: context.userId, updated_at: new Date().toISOString() };
    const q = data.id ? sb.from("salesbot_kildegruppe").update(raekke).eq("id", data.id) : sb.from("salesbot_kildegruppe").insert({ ...raekke, sort: 99 });
    const { data: r, error } = await q.select("id");
    if (error?.code === "23505") throw new Error("Der findes allerede en kildegruppe med det navn");
    fejl(error);
    if (!r?.length) throw new Error("Kildegruppen blev ikke gemt");
    return { ok: true };
  });

export const sletSoegning = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ slags: z.enum(["omraade", "emne", "kildegruppe"]), id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { error } = await sb.from(data.slags === "omraade" ? "salesbot_soegeomraade" : data.slags === "emne" ? "salesbot_soegeemne" : "salesbot_kildegruppe").delete().eq("id", data.id);
    fejl(error);
    return { ok: true };
  });
