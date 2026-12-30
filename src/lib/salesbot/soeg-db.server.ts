import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { syncPenhederByCvrs } from "@/lib/cvr-penhed-sync.server";
import { danskDato, type Afvisning, type Brancheregel, type Kandidat } from "./emner";
import { motorDb } from "./db.server";
import { erArbejdsdag } from "./arbejdsdage";
import { findSamlinger, kanIdentificeres, koerLoesJob, loesHoejstPris, skalBekraeftes, type LoesDb } from "./loes.server";
import { htmlTilTekst, kontrolRaekkefoelge, MAX_KONTROL } from "./kontrol";
import { koerKontrolJob, kontrolHoejstPris, type KontrolDb } from "./kontrol.server";
import { hentHandlMaaneder, hentListe, SIGNAL_FELTER } from "./oplagte-db";
import type { Modelpris } from "./pris";
import { maanederFoer, signalGruppe, type Signal } from "./signaler";
import { byNorm, nyesteAnsatte } from "./soegning";
import { koerSoegeJobHelt, type KoblingDb, type SoegeDb } from "./soeg-motor.server";
import { firmaKerne, hoejstPris, lavPlan, samlKilder, stoejRegler, type Kildegruppe, type KoerselType, type Landsrotation, type MatchKandidat, type Omraade, type Plan, type Rotation, type Soegeemne } from "./soegning";
import { SAMMENLIGN_MODELLER } from "./typer";

/** Databasen og CVR-opslaget for agent 1B. Alle regler ligger i soegning.ts, signaler.ts, emner.ts og SQL-funktionerne. */

const tjek = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const tal = (v: unknown): number => Number(v ?? 0);

/** Koblingens databaseadgang oven på en Supabase-klient: serverens (søgningen) eller administratorens egen (afklaring). */
export function koblingDb(sb: any, jobId: string | null, nu: Date): KoblingDb {
  const idag = danskDato(nu);
  return {
    async kundekonti(cvr) {
      return (tjek<any>(await sb.rpc("kunde_paa_vej_konti", { _cvr: [cvr], _ids: [] })) ?? []) as import("./kunder").KundeKonto[];
    },
    async distrikt(postnr, by) {
      return (tjek<any>(await sb.rpc("signal_distrikt", { _postnr: postnr ?? "", _by: by ?? "" })) ?? null) as { distrikt_id: string; distrikt_navn: string } | null;
    },
    async filter(cvr) {
      return (tjek<any>(await sb.rpc("emne_filter", { _cvr: [cvr] })) ?? []) as Kandidat[];
    },
    async hentAdresser(cvr) {
      const r = await syncPenhederByCvrs([cvr]);
      if (r.error) throw new Error("Virksomhedens adresser kunne ikke hentes fra CVR");
    },
    async afvisninger(cvr) {
      const r = tjek<any[]>(await sb.from("salesbot_emne").select("p_nummer, cvr, aarsag, behandlet_at").eq("cvr", cvr).eq("status", "afvist")) ?? [];
      return r.map((x): Afvisning => ({ p: x.p_nummer, cvr: x.cvr, aarsag: x.aarsag, at: x.behandlet_at }));
    },
    async kendteSignaler(q) {
      // Tre år tilbage: en hændelse under "Kommer senere" kan være fundet længe før, den sker.
      let s = sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("kilde", "nyhed").gte("oprettet_at", maanederFoer(idag, 36)).limit(200);
      s = q.cvr ? s.eq("cvr", q.cvr) : s.is("cvr", null);
      return (tjek<any[]>(await s) ?? []) as Signal[];
    },
    async gemSignal(s) {
      const hvem = s.cvr ?? `${firmaKerne(s.navn)}|${String(s.data["by"] ?? "").toLowerCase()}`;
      // To hændelser i samme virksomhed med forskellig ny adresse er to signaler.
      const gade = String(s.data["ny_adresse"] ?? "").toLowerCase().replace(/\s+/g, " ").trim();
      const nyt = /\d/.test(gade) ? gade : String(s.data["ny_postnr"] ?? "") || byNorm(s.data["ny_by"]);
      const r = await sb.from("salesbot_signal").insert({
        cvr: s.cvr, p_nummer: s.p_nummer, company_id: s.company_id ?? null, navn: s.navn, type: s.type, haendelse_dato: s.haendelse_dato, planlagt: s.planlagt, kilde: "nyhed",
        kilde_url: s.kilde_url, kilde_dato: s.kilde_dato, tekst: s.tekst, data: s.data, job_id: jobId,
        noegle: `nyhed|${hvem}|${signalGruppe(s.type)}|${idag}${nyt ? `|${nyt}` : ""}`.slice(0, 300),
      }).select("id");
      if (r.error?.code === "23505") return null; // samme hændelse er netop gemt
      return (tjek<any[]>(r)?.[0]?.id ?? null) as string | null;
    },
    async opdaterKilde(id, f) {
      tjek(await sb.from("salesbot_signal").update(f).eq("id", id));
    },
    async kort(cvr) {
      return (tjek<any>(await sb.rpc("salesbot_kort", { _cvr: cvr })) ?? null) as string | null;
    },
    async sletSignal(id) {
      // Kun et fund, som ingen har taget stilling til, må samles ind i et andet.
      tjek(await sb.from("salesbot_signal").delete().eq("id", id).eq("kilde", "nyhed").is("behandlet_at", null).is("vurderet_at", null));
    },
    cvrAnsatte: cvrAnsatteOpslag,
    async kundeCvr(cvr) {
      const k = (tjek<any>(await sb.rpc("kunde_paa_vej_konti", { _cvr: cvr.slice(0, 60), _ids: [] })) ?? []) as { cvr: string | null }[];
      return new Set(k.map((x) => x.cvr).filter((c): c is string => !!c));
    },
  };
}

const CVR_VIRKSOMHED_URL = "http://distribution.virk.dk/cvr-permanent/virksomhed/_search";
const CVR_PENHED_URL = "http://distribution.virk.dk/cvr-permanent/produktionsenhed/_search";

/** Antal ansatte ifølge CVR for de givne CVR-numre – ét læsende opslag. Kan CVR ikke nås, gives ingen tal. */
export async function cvrAnsatteOpslag(cvr: string[]): Promise<Map<string, number>> {
  const user = process.env["CVR_USERNAME"];
  const pass = process.env["CVR_PASSWORD"];
  const numre = [...new Set(cvr.filter((c) => /^\d{8}$/.test(c)))].slice(0, 20);
  const ud = new Map<string, number>();
  if (!user || !pass || !numre.length) return ud;
  const M = "Vrvirksomhed.virksomhedMetadata.";
  try {
    const res = await fetch(CVR_VIRKSOMHED_URL, {
      method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        _source: ["Vrvirksomhed.cvrNummer", `${M}nyesteErstMaanedsbeskaeftigelse`, `${M}nyesteMaanedsbeskaeftigelse`, `${M}nyesteKvartalsbeskaeftigelse`, `${M}nyesteAarsbeskaeftigelse`],
        query: { terms: { "Vrvirksomhed.cvrNummer": numre.map(Number) } }, size: numre.length,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return ud;
    for (const h of (((await res.json()) as any)?.hits?.hits ?? []) as any[]) {
      const v = h?._source?.Vrvirksomhed;
      const n = nyesteAnsatte(v?.virksomhedMetadata);
      if (v?.cvrNummer != null && n != null) ud.set(String(v.cvrNummer), n);
    }
  } catch {
    return new Map();
  }
  return ud;
}

/** Opslag i CVR på navn (og by) med den eksisterende adgang. Kan CVR ikke nås, gives ingen kandidater – fundet bliver da uklart. */
export async function cvrNavneopslag(navn: string, by: string | null): Promise<MatchKandidat[]> {
  const user = process.env["CVR_USERNAME"];
  const pass = process.env["CVR_PASSWORD"];
  if (!user || !pass || navn.trim().length < 2) return [];
  const auth = Buffer.from(`${user}:${pass}`).toString("base64");
  const kald = async (url: string, payload: unknown): Promise<any[]> => {
    try {
      const res = await fetch(url, { method: "POST", headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return [];
      return ((await res.json()) as any)?.hits?.hits ?? [];
    } catch {
      return [];
    }
  };
  const navnematch = (felt: string) => ({ match: { [felt]: { query: navn, operator: "and" } } });
  const [v, p] = await Promise.all([
    kald(CVR_VIRKSOMHED_URL, {
      _source: ["Vrvirksomhed.cvrNummer", "Vrvirksomhed.virksomhedMetadata.nyesteNavn.navn", "Vrvirksomhed.virksomhedMetadata.nyesteBeliggenhedsadresse"],
      query: { bool: { must: [navnematch("Vrvirksomhed.virksomhedMetadata.nyesteNavn.navn")], should: [{ match: { "Vrvirksomhed.virksomhedMetadata.sammensatStatus": "Aktiv" } }, { match: { "Vrvirksomhed.virksomhedMetadata.sammensatStatus": "NORMAL" } }], minimum_should_match: 1 } },
      size: 15,
    }),
    by
      ? kald(CVR_PENHED_URL, {
          _source: ["VrproduktionsEnhed.pNummer", "VrproduktionsEnhed.produktionsEnhedMetadata.nyesteCvrNummerRelation", "VrproduktionsEnhed.produktionsEnhedMetadata.nyesteNavn", "VrproduktionsEnhed.produktionsEnhedMetadata.nyesteBeliggenhedsadresse"],
          query: { bool: { must: [navnematch("VrproduktionsEnhed.produktionsEnhedMetadata.nyesteNavn.navn"), { match: { "VrproduktionsEnhed.produktionsEnhedMetadata.sammensatStatus": "Aktiv" } }] } },
          size: 15,
        })
      : Promise.resolve([]),
  ]);
  const ud: MatchKandidat[] = [];
  for (const h of v) {
    const x = h?._source?.Vrvirksomhed;
    const a = x?.virksomhedMetadata?.nyesteBeliggenhedsadresse;
    if (x?.cvrNummer != null) ud.push({ cvr: String(x.cvrNummer), navn: x.virksomhedMetadata?.nyesteNavn?.navn ?? null, by: a?.postdistrikt ?? null, postnr: a?.postnummer != null ? String(a.postnummer) : null, p: null, kilde: "cvr" });
  }
  for (const h of p) {
    const x = h?._source?.VrproduktionsEnhed;
    const m = x?.produktionsEnhedMetadata;
    const a = m?.nyesteBeliggenhedsadresse;
    if (x?.pNummer != null && m?.nyesteCvrNummerRelation != null) ud.push({ cvr: String(m.nyesteCvrNummerRelation), navn: m?.nyesteNavn?.navn ?? null, by: a?.postdistrikt ?? null, postnr: a?.postnummer != null ? String(a.postnummer) : null, p: String(x.pNummer), kilde: "cvr" });
  }
  return ud;
}

function modelpris(p: any): Modelpris | null {
  return p ? { input_usd: tal(p.input_usd), output_usd: tal(p.output_usd), cache_read_usd: tal(p.cache_read_usd), cache_write_usd: tal(p.cache_write_usd), soegning_usd: tal(p.soegning_usd), max_prompt_tokens: p.max_prompt_tokens ?? null } : null;
}

const AGENT_FELTER = "kode, navn, instruks, model, max_soegninger, max_hentninger, max_tokens, aktiv, max_soegninger_nat";

export function soegeDb(nu: Date = new Date()): SoegeDb {
  const sb = supabaseAdmin as any;
  return {
    claim: motorDb.claim, foerKald: motorDb.foerKald, efterKald: motorDb.efterKald, fejl: motorDb.fejl, noegleAfvist: motorDb.noegleAfvist,
    ...koblingDb(sb, null, nu),
    async hentSoegeKontekst(job) {
      const [j, agent, profil, regler, stoej] = await Promise.all([
        sb.from("salesbot_job").select("resultat, model_valg").eq("id", job.id).maybeSingle(),
        sb.from("salesbot_agenter").select(AGENT_FELTER).eq("kode", "1B").maybeSingle(),
        sb.from("salesbot_profil").select("firma, maalgruppe, roller, budskaber, maa_ikke_loves, tone, naeste_skridt, afsender").eq("aktiv", true).maybeSingle(),
        sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, aktiv"),
        sb.from("salesbot_signal").select("type, vurdering_aarsag").eq("kilde", "nyhed").eq("vurdering", "stoej").not("vurderet_at", "is", null).order("vurderet_at", { ascending: false }).limit(80),
      ]);
      for (const r of [j, agent, profil, regler, stoej]) tjek(r);
      const model = (j.data?.model_valg ?? agent.data?.model ?? "") as string;
      const pris = model ? tjek<any>(await sb.from("salesbot_modelpriser").select("*").eq("model", model).maybeSingle()) : null;
      const plan = (j.data?.resultat ?? null) as Plan | null;
      return {
        agent: agent.data ?? null, profil: profil.data ?? null, pris: modelpris(pris), model,
        plan: plan && Array.isArray(plan.soegninger) ? plan : null,
        stoej: stoejRegler(((stoej.data ?? []) as any[]).map((s) => ({ type: s.type, aarsag: s.vurdering_aarsag }))),
        regler: (regler.data ?? []) as Brancheregel[], idag: danskDato(nu),
      };
    },
    async kandidater(kerne) {
      return (tjek<any>(await sb.rpc("signal_match_kandidater", { _kerne: kerne })) ?? []) as MatchKandidat[];
    },
    cvrOpslag: cvrNavneopslag,
    async klasser(ids) {
      const liste = await hentListe(sb, nu);
      const ud: Record<string, "A" | "B" | "senere"> = {};
      for (const e of [...liste.a, ...liste.b, ...liste.senere]) for (const id of e.signal_ids) if (ids.includes(id)) ud[id] = e.klasse;
      return ud;
    },
    async gemSoegning(jobId, resultat, rotation) {
      tjek(await sb.rpc("salesbot_gem_soegning", { _job: jobId, _r: resultat, _rotation: rotation }));
    },
  };
}

/** Kører ét søgejob med de rigtige afhængigheder. Kaster aldrig, så en fejl i ét distrikt ikke stopper de andre. */
export async function koerSalesbotSoegning(jobId: string): Promise<{ status: string; besked: string | null }> {
  try {
    const r = await koerSoegeJobHelt(jobId, {
      db: soegeDb(), fetch: (input, init) => fetch(input, init), apiKey: process.env["ANTHROPIC_API_KEY"], vent: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    });
    return { status: r.status, besked: r.besked ?? null };
  } catch (e) {
    console.error("[salesbot] søgning fejlede", e instanceof Error ? e.name : "fejl");
    return { status: "fejl", besked: "Uventet fejl i søgningen" };
  }
}

export type SoegeGrundlag = {
  hovedAktiv: boolean;
  agent: { aktiv: boolean; model: string; max_soegninger: number; max_hentninger: number; max_tokens: number; max_soegninger_nat: number } | null;
  distrikter: { id: string; navn: string }[];
  omraader: Omraade[];
  emner: Soegeemne[];
  rotation: Rotation[];
  kildegrupper: Kildegruppe[];
  landsrotation: Landsrotation[];
  priser: Record<string, Modelpris>;
};

/** Alt, planen bygges af. Læses med den klient, der kalder (serverens eller administratorens egen). */
export async function hentSoegeGrundlag(sb: any): Promise<SoegeGrundlag> {
  const [ind, agent, distrikter, omraader, emner, rotation, priser, grupper, land] = await Promise.all([
    sb.from("salesbot_indstillinger").select("aktiv").maybeSingle(),
    sb.from("salesbot_agenter").select(AGENT_FELTER).eq("kode", "1B").maybeSingle(),
    sb.from("distrikter").select("id, navn").eq("aktiv", true).order("navn"),
    sb.from("salesbot_soegeomraade").select("id, distrikt_id, byer, sort, aktiv").order("sort").order("id"),
    sb.from("salesbot_soegeemne").select("id, tekst, sort, aktiv, omfang").order("sort").order("id"),
    sb.from("salesbot_soegerotation").select("omraade_id, emne_id, sidst_soegt_at").limit(5000),
    sb.from("salesbot_modelpriser").select("*"),
    sb.from("salesbot_kildegruppe").select("id, navn, domaener, sort, aktiv").order("sort").order("navn"),
    sb.from("salesbot_landsrotation").select("kildegruppe_id, emne_id, sidst_soegt_at").limit(2000),
  ]);
  for (const r of [ind, agent, distrikter, omraader, emner, rotation, priser, grupper, land]) tjek(r);
  const a = agent.data;
  return {
    hovedAktiv: !!ind.data?.aktiv,
    agent: a ? { aktiv: !!a.aktiv, model: a.model, max_soegninger: tal(a.max_soegninger), max_hentninger: tal(a.max_hentninger), max_tokens: tal(a.max_tokens), max_soegninger_nat: tal(a.max_soegninger_nat) } : null,
    distrikter: (distrikter.data ?? []) as { id: string; navn: string }[],
    omraader: (omraader.data ?? []) as Omraade[],
    emner: (emner.data ?? []) as Soegeemne[],
    rotation: (rotation.data ?? []) as Rotation[],
    kildegrupper: (grupper.data ?? []) as Kildegruppe[],
    landsrotation: (land.data ?? []) as Landsrotation[],
    priser: Object.fromEntries(((priser.data ?? []) as any[]).map((p) => [p.model as string, modelpris(p) as Modelpris])),
  };
}

export function planFraGrundlag(g: SoegeGrundlag, type: KoerselType, idag: string, distriktId?: string | null) {
  const plan = lavPlan({
    type, hovedAktiv: g.hovedAktiv, agentAktiv: !!g.agent?.aktiv, prKald: Math.min(2, g.agent?.max_soegninger ?? 0), prNat: Math.min(12, g.agent?.max_soegninger_nat ?? 0), idag,
    distrikter: g.distrikter, omraader: g.omraader, emner: g.emner, rotation: g.rotation, kildegrupper: g.kildegrupper, landsrotation: g.landsrotation, distriktId: distriktId ?? null,
    modeller: SAMMENLIGN_MODELLER.filter((m) => !!g.priser[m]),
  });
  const pris = g.agent ? g.priser[g.agent.model] : null;
  if (!plan.grund && type !== "sammenlign" && g.agent && pris && g.agent.model.startsWith("claude-haiku-") && hoejstPris(plan.job, g.agent, pris) >= 0.4) {
    return { grund: "Den højeste natpris overstiger 0,40 USD. Slå en kildegruppe fra eller sænk grænserne på agent 1B.", job: [] };
  }
  return plan;
}

/**
 * Første trin i kørslen: lægger planen og opretter ét job pr. distrikt. Er SalesBot eller agenten slukket, eller er
 * det ikke natten før en arbejdsdag, oprettes intet. Kaldt igen med samme kørsel gives de samme job tilbage.
 */
export async function planlaegSoegning(i: { koerselId: string; type: KoerselType; distriktId?: string | null; bestiltAf?: string | null }): Promise<{ grund: string | null; job: { id: string }[] }> {
  const sb = supabaseAdmin as any;
  const plan = planFraGrundlag(await hentSoegeGrundlag(sb), i.type, danskDato(new Date()), i.distriktId);
  if (plan.grund) return { grund: plan.grund, job: [] };
  const r = tjek<any>(await sb.rpc("salesbot_soeg_opret", { _koersel: i.koerselId, _type: i.type, _bestilt_af: i.bestiltAf ?? null, _job: plan.job })) ?? {};
  if (r.fejl) return { grund: String(r.fejl), job: [] };
  return { grund: null, job: ((r.job ?? []) as { id: string; status: string }[]).filter((j) => j.status === "koe").map((j) => ({ id: j.id })) };
}

/* ---------- Botten løser selv uløste fund (loes.server.ts) ---------- */

async function cvrNavnOpslag(cvr: string): Promise<string | null> {
  const user = process.env["CVR_USERNAME"];
  const pass = process.env["CVR_PASSWORD"];
  if (!user || !pass || !/^\d{8}$/.test(cvr)) return null;
  try {
    const res = await fetch(CVR_VIRKSOMHED_URL, {
      method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ _source: ["Vrvirksomhed.virksomhedMetadata.nyesteNavn.navn"], query: { term: { "Vrvirksomhed.cvrNummer": Number(cvr) } }, size: 1 }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return ((await res.json()) as any)?.hits?.hits?.[0]?._source?.Vrvirksomhed?.virksomhedMetadata?.nyesteNavn?.navn ?? null;
  } catch {
    return null;
  }
}

const uloesteSignaler = (sb: any, idag: string) =>
  sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("kilde", "nyhed").eq("vurdering", "god").is("cvr", null).is("company_id", null).is("behandlet_at", null)
    .gte("oprettet_at", maanederFoer(idag, 12)).order("oprettet_at").order("id").limit(60);
const aktiveSignaler = (sb: any, idag: string) =>
  sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("kilde", "nyhed").eq("vurdering", "god").is("behandlet_at", null).is("vurderet_at", null)
    .gte("oprettet_at", maanederFoer(idag, 37)).order("oprettet_at").order("id").limit(500);

export function loesDb(nu: Date = new Date()): LoesDb {
  const sb = supabaseAdmin as any;
  const idag = danskDato(nu);
  return {
    ...soegeDb(nu),
    async uloeste() { return (tjek<any[]>(await uloesteSignaler(sb, idag)) ?? []) as Signal[]; },
    async aktive() { return (tjek<any[]>(await aktiveSignaler(sb, idag)) ?? []) as Signal[]; },
    cvrNavn: cvrNavnOpslag,
    async opdaterSignal(id, r) { tjek(await sb.from("salesbot_signal").update(r).eq("id", id)); },
    handlMaaneder: () => hentHandlMaaneder(sb),
  };
}

/** Kører jobbet, der løser uløste fund. Kaster aldrig. */
export async function koerSalesbotLoes(jobId: string): Promise<{ status: string; besked: string | null }> {
  try {
    // Bestilt med knappen "Behandl kendte fund igen": prøv også de fund, der allerede er prøvet i dag.
    const j = await (supabaseAdmin as any).from("salesbot_job").select("koersel_type").eq("id", jobId).maybeSingle();
    const r = await koerLoesJob(jobId, { igenIdag: j.data?.koersel_type === "manuel", db: loesDb(), fetch: (input, init) => fetch(input, init), apiKey: process.env["ANTHROPIC_API_KEY"], vent: (ms) => new Promise((ok) => setTimeout(ok, ms)) });
    return { status: r.status, besked: r.besked ?? null };
  } catch (e) {
    console.error("[salesbot] behandling af fund fejlede", e instanceof Error ? e.name : "fejl");
    return { status: "fejl", besked: "Uventet fejl under behandlingen af fundene" };
  }
}

/** Hvad der er at behandle, og hvad det højst kan koste. Læses med den klient, der kalder. */
export async function loesOverblik(sb: any, nu: Date, manuel = false): Promise<{ uloeste: number; kan_soeges: number; bekraeft: number; hoejst_usd: number | null }> {
  const idag = danskDato(nu);
  const [u, a, g, mdr] = await Promise.all([uloesteSignaler(sb, idag), aktiveSignaler(sb, idag), hentSoegeGrundlag(sb), hentHandlMaaneder(sb)]);
  const uloeste = (tjek<any[]>(u) ?? []) as Signal[];
  const kan = uloeste.filter((s) => kanIdentificeres(s, idag, manuel)).length;
  const bekraeft = skalBekraeftes((tjek<any[]>(a) ?? []) as Signal[], idag, mdr).length;
  const pris = g.agent ? g.priser[g.agent.model] : null;
  return { uloeste: uloeste.length, kan_soeges: kan, bekraeft, hoejst_usd: g.agent && pris ? loesHoejstPris({ uloeste: kan, bekraeft }, g.agent, pris) : null };
}

/**
 * Første trin efter nattens søgning: opretter ét job, når der er uløste fund eller planer at bekræfte. Natkørslen kræver
 * hovedafbryder og tændt agent 1B og kører kun natten før en dansk arbejdsdag; knappen kræver kun hovedafbryderen.
 */
export async function planlaegLoes(i: { type: "nat" | "manuel"; bestiltAf?: string | null }): Promise<{ grund: string | null; jobId: string | null }> {
  const sb = supabaseAdmin as any;
  const nu = new Date();
  const g = await hentSoegeGrundlag(sb);
  if (!g.hovedAktiv) return { grund: "SalesBot er slukket", jobId: null };
  if (i.type === "nat" && !g.agent?.aktiv) return { grund: "Agent 1B er slukket", jobId: null };
  if (i.type === "nat" && !erArbejdsdag(danskDato(nu))) return { grund: "Der behandles kun natten før en arbejdsdag", jobId: null };
  const o = await loesOverblik(sb, nu, i.type === "manuel");
  if (!o.uloeste && !o.bekraeft) {
    // Intet kræver et kald – men dubletter samles alligevel uden omkostning.
    const db = loesDb(nu);
    for (const p of findSamlinger(await db.aktive())) {
      await db.opdaterKilde(p.behold.id, samlKilder(p.behold, p.slet));
      if (db.sletSignal) await db.sletSignal(p.slet.id);
    }
    return { grund: "Ingen uløste fund", jobId: null };
  }
  const r = tjek<any>(await sb.rpc("salesbot_loes_opret", { _type: i.type, _bestilt_af: i.bestiltAf ?? null, _plan: { uloeste: o.uloeste, bekraeft: o.bekraeft } })) ?? {};
  if (r.fejl) return { grund: String(r.fejl), jobId: null };
  return { grund: null, jobId: (r.id ?? null) as string | null };
}

/* ---------- Kontrollanten (agent 1C, kontrol.server.ts) ---------- */

const ukontrolleredeSignaler = (sb: any, idag: string) =>
  sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("kilde", "nyhed").eq("vurdering", "god").is("behandlet_at", null).is("data->kontrol", null)
    .not("kilde_url", "is", null).gte("oprettet_at", maanederFoer(idag, 37)).order("oprettet_at", { ascending: false }).order("id").limit(300);

/**
 * Henter kildens side med serveren og giver den læsbare tekst, afkortet. Kun almindelige http(s)-adresser på et
 * domænenavn; kan siden ikke hentes eller læses, er svaret null, og modellen må selv hente netop den adresse.
 */
export async function hentKildeside(url: string): Promise<string | null> {
  try {
    const u = new URL(url);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !/^[a-z0-9æøå.-]+\.[a-zæøå]{2,}$/i.test(u.hostname)) return null;
    const res = await fetch(u.toString(), {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; FrellsenCRM/1.0)", Accept: "text/html,application/xhtml+xml" }, redirect: "follow", signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok || !/html|text/i.test(res.headers.get("content-type") ?? "")) return null;
    return htmlTilTekst((await res.text()).slice(0, 800_000));
  } catch {
    return null;
  }
}

export function kontrolDb(nu: Date = new Date()): KontrolDb {
  const sb = supabaseAdmin as any;
  const idag = danskDato(nu);
  return {
    claim: motorDb.claim, foerKald: motorDb.foerKald, efterKald: motorDb.efterKald, fejl: motorDb.fejl, noegleAfvist: motorDb.noegleAfvist,
    async hentKontrolKontekst(job) {
      const [j, agent, profil] = await Promise.all([
        sb.from("salesbot_job").select("model_valg").eq("id", job.id).maybeSingle(),
        sb.from("salesbot_agenter").select(AGENT_FELTER).eq("kode", "1C").maybeSingle(),
        sb.from("salesbot_profil").select("firma, maalgruppe, roller, budskaber, maa_ikke_loves, tone, naeste_skridt, afsender").eq("aktiv", true).maybeSingle(),
      ]);
      for (const r of [j, agent, profil]) tjek(r);
      const model = (j.data?.model_valg ?? agent.data?.model ?? "") as string;
      const pris = model ? tjek<any>(await sb.from("salesbot_modelpriser").select("*").eq("model", model).maybeSingle()) : null;
      return { agent: agent.data ?? null, profil: profil.data ?? null, pris: modelpris(pris), model, idag };
    },
    async ukontrollerede() {
      const [raekker, mdr, agent] = await Promise.all([ukontrolleredeSignaler(sb, idag), hentHandlMaaneder(sb), sb.from("salesbot_agenter").select("max_soegninger_nat").eq("kode", "1C").maybeSingle()]);
      const max = Math.min(MAX_KONTROL, Math.max(0, tal(agent.data?.max_soegninger_nat ?? MAX_KONTROL)));
      return kontrolRaekkefoelge((tjek<any[]>(raekker) ?? []) as Signal[], idag, mdr, max);
    },
    async opdaterSignal(id, r) { tjek(await sb.from("salesbot_signal").update(r).eq("id", id)); },
    async distrikt(postnr, by) {
      return (tjek<any>(await sb.rpc("signal_distrikt", { _postnr: postnr ?? "", _by: by ?? "" })) ?? null) as { distrikt_id: string; distrikt_navn: string } | null;
    },
    async gemSoegning(jobId, resultat) { tjek(await sb.rpc("salesbot_gem_soegning", { _job: jobId, _r: resultat, _rotation: [] })); },
  };
}

/** Kører nattens kontrol. Kaster aldrig. */
export async function koerSalesbotKontrol(jobId: string): Promise<{ status: string; besked: string | null }> {
  try {
    const r = await koerKontrolJob(jobId, { db: kontrolDb(), hentSide: hentKildeside, fetch: (input, init) => fetch(input, init), apiKey: process.env["ANTHROPIC_API_KEY"], vent: (ms) => new Promise((ok) => setTimeout(ok, ms)) });
    return { status: r.status, besked: r.besked ?? null };
  } catch (e) {
    console.error("[salesbot] kontrol af fund fejlede", e instanceof Error ? e.name : "fejl");
    return { status: "fejl", besked: "Uventet fejl under kontrollen af fundene" };
  }
}

/** Hvor mange fund der venter på kontrol, hvor mange der tages i næste kørsel, og hvad det højst kan koste. */
export async function kontrolOverblik(sb: any, nu: Date): Promise<{ venter: number; naeste: number; hoejst_usd: number | null }> {
  const idag = danskDato(nu);
  const [raekker, mdr, agent, priser] = await Promise.all([
    ukontrolleredeSignaler(sb, idag), hentHandlMaaneder(sb),
    sb.from("salesbot_agenter").select(AGENT_FELTER).eq("kode", "1C").maybeSingle(), sb.from("salesbot_modelpriser").select("*"),
  ]);
  const alle = kontrolRaekkefoelge((tjek<any[]>(raekker) ?? []) as Signal[], idag, mdr, 300);
  const a = agent.data;
  const naeste = Math.min(alle.length, MAX_KONTROL, Math.max(0, tal(a?.max_soegninger_nat ?? MAX_KONTROL)));
  const pris = a ? modelpris(((priser.data ?? []) as any[]).find((p) => p.model === a.model)) : null;
  return { venter: alle.length, naeste, hoejst_usd: a && pris ? kontrolHoejstPris(naeste, { max_tokens: tal(a.max_tokens), max_soegninger: tal(a.max_soegninger) }, pris) : null };
}

/**
 * Første trin efter nattens søgning: opretter ét kontroljob, når der er nye fund at kontrollere. Natkørslen kræver
 * hovedafbryder og tændt agent 1C og kører kun natten før en dansk arbejdsdag; knappen kræver kun hovedafbryderen.
 * Dubletter samles først, så samme hændelse ikke kontrolleres to gange.
 */
export async function planlaegKontrol(i: { type: "nat" | "manuel"; bestiltAf?: string | null }): Promise<{ grund: string | null; jobId: string | null }> {
  const sb = supabaseAdmin as any;
  const nu = new Date();
  const [ind, agent] = await Promise.all([sb.from("salesbot_indstillinger").select("aktiv").maybeSingle(), sb.from("salesbot_agenter").select("aktiv").eq("kode", "1C").maybeSingle()]);
  if (!tjek<any>(ind)?.aktiv) return { grund: "SalesBot er slukket", jobId: null };
  if (i.type === "nat" && !tjek<any>(agent)?.aktiv) return { grund: "Agent 1C er slukket", jobId: null };
  if (i.type === "nat" && !erArbejdsdag(danskDato(nu))) return { grund: "Der kontrolleres kun natten før en arbejdsdag", jobId: null };
  const db = loesDb(nu);
  for (const p of findSamlinger(await db.aktive())) {
    await db.opdaterKilde(p.behold.id, samlKilder(p.behold, p.slet));
    if (db.sletSignal) await db.sletSignal(p.slet.id);
  }
  const o = await kontrolOverblik(sb, nu);
  if (!o.naeste) return { grund: "Ingen nye fund at kontrollere", jobId: null };
  const r = tjek<any>(await sb.rpc("salesbot_kontrol_opret", { _type: i.type, _bestilt_af: i.bestiltAf ?? null, _plan: { fund: o.naeste } })) ?? {};
  if (r.fejl) return { grund: String(r.fejl), jobId: null };
  return { grund: null, jobId: (r.id ?? null) as string | null };
}
