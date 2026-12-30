import { lavAfleverPlan, type AfleverLinje } from "@/lib/salesbot/aflevering";
import { danskDato } from "@/lib/salesbot/emner";
import type { PlanLinje } from "@/lib/salesbot/overblik";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { godkendResultat, kraevEmneAdgang, type GodkendRaekke } from "@/lib/salesbot/emner";
import { modtagerFor, type OplagtEmne } from "@/lib/salesbot/oplagte";
import { hentKunderPaaVej, hentListe, opdaterCvrSignaler } from "@/lib/salesbot/oplagte-db";
import { STOEJ_AARSAGER } from "@/lib/salesbot/soegning";

/**
 * Oplagte emner – serverfunktioner. Kun administrator; alt læses og skrives med administratorens egen adgang (RLS),
 * og databasen afviser bureauet og sælgere endnu en gang. Listen beregnes altid på serveren: klasse, grund og
 * modtager tages aldrig fra browseren.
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

/** Aktive brugere, der kan få et emne: sælgere og administratorer – aldrig bureauet. */
async function aktiveModtagere(sb: any): Promise<{ id: string; navn: string }[]> {
  const [roller, profiler] = await Promise.all([
    sb.from("user_roles").select("user_id, role"),
    sb.from("profiles").select("id, full_name").eq("is_active", true).order("full_name"),
  ]);
  fejl(roller.error); fejl(profiler.error);
  const bureau = new Set(((roller.data ?? []) as any[]).filter((r) => r.role === "telemarketing").map((r) => r.user_id));
  const interne = new Set(((roller.data ?? []) as any[]).filter((r) => r.role === "saelger" || r.role === "admin").map((r) => r.user_id));
  return ((profiler.data ?? []) as any[]).filter((p) => interne.has(p.id) && !bureau.has(p.id)).map((p) => ({ id: p.id as string, navn: (p.full_name ?? "Uden navn") as string }));
}

export type { OplagtEmne };
export type { KundePaaVej } from "@/lib/salesbot/kunder";

export const hentOplagteEmner = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const [liste, ind, regler, felter, modtagere, overskredne, kunder, aflev] = await Promise.all([
      hentListe(sb, new Date()),
      sb.from("salesbot_indstillinger").select("aktiv, liste_id, emne_sync_fra, aflever_direkte").maybeSingle(),
      sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, note, aktiv").order("handling").order("type").order("vaerdi"),
      sb.from("cvr_penheder").select("p_number", { count: "exact", head: true }).eq("is_active", true).not("reklame_tjekket_at", "is", null),
      aktiveModtagere(sb),
      sb.from("salesbot_emne").select("id, navn, company_id, modtager_id, behandlet_at, varslet_at, overskredet_at").eq("status", "godkendt").is("lukket_at", null)
        .or("varslet_at.not.is.null,overskredet_at.not.is.null").order("behandlet_at").limit(200),
      hentKunderPaaVej(sb, new Date()),
      // Det, der er afleveret – eller ikke kunne afleveres – den seneste måned, nyeste først.
      sb.from("salesbot_aflevering").select("id, noegle, slags, tilstand, navn, modtager_navn, grund, forklaring, tidspunkt, company_id, opdateret_at")
        .in("tilstand", ["afleveret", "sprunget"]).gte("opdateret_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).order("opdateret_at", { ascending: false }).limit(120),
    ]);
    for (const r of [ind, regler, overskredne, aflev]) fejl(r.error);
    const listeId = (ind.data?.liste_id ?? null) as string | null;
    let listeNavn: string | null = null;
    if (listeId) {
      const { data: l } = await sb.from("contact_lists").select("name").eq("id", listeId).maybeSingle();
      listeNavn = l?.name ?? null;
    }
    const navn = new Map(modtagere.map((m) => [m.id, m.navn]));
    return {
      a: liste.a,
      b: liste.b,
      senere: liste.senere,
      kunder,
      frafald: liste.frafald,
      hoved_aktiv: !!ind.data?.aktiv,
      aflever_direkte: !!ind.data?.aflever_direkte,
      afleveringer: ((aflev.data ?? []) as (AfleverLinje & { noegle: string })[]),
      // Det, der afleveres ved næste kørsel (eller ville være sendt, når kontakten er slukket), beregnet nu af samme kode som natkørslen.
      plan: lavAfleverPlan({ a: liste.a, kunder, idag: danskDato(new Date()) }).map((p): PlanLinje => ({
        noegle: p.noegle, slags: p.slags, navn: p.navn, grund: p.grund, tidspunkt: p.tidspunkt, modtager_navn: p.modtager_navn, venter: p.venter, p: p.p, signal_id: p.signal_id,
        company_id: p.company_id, distrikt_navn: p.distrikt_navn,
      })),
      liste: listeId ? { id: listeId, navn: listeNavn ?? "Oplagte emner" } : null,
      modtagere,
      uden_kontakt: ((overskredne.data ?? []) as any[]).map((e) => ({
        id: e.id as string, navn: e.navn as string, company_id: (e.company_id ?? null) as string | null,
        modtager: navn.get(e.modtager_id) ?? null, godkendt_at: e.behandlet_at as string, overskredet: !!e.overskredet_at,
      })),
      regler: ((regler.data ?? []) as any[]).map((r) => ({
        id: r.id as string, type: r.type as "kode" | "ord", vaerdi: r.vaerdi as string, handling: r.handling as "fravaelg" | "marker" | "uden_vaekst",
        maerke: (r.maerke ?? null) as string | null, note: (r.note ?? null) as string | null, aktiv: !!r.aktiv,
      })),
      emne_sync_fra: (ind.data?.emne_sync_fra ?? null) as string | null,
      adresser_med_nye_felter: felter.count ?? 0,
    };
  });

/** "Hent signaler fra CVR nu": det samme som den daglige kørsel, men virker også, når hovedafbryderen er slukket. */
export const hentCvrSignalerNu = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    return opdaterCvrSignaler(sb, new Date());
  });

const valgSchema = z.array(z.object({ p: z.string().regex(/^\d{1,12}$/), modtager: z.string().uuid().nullable().optional() })).min(1).max(200);

/**
 * "Godkend valgte": lægger adresserne på sælgerens liste med grunden som anledning. Alt sker i databasen
 * (oplagte_emner_godkend), ét emne ad gangen i ét trin, så der aldrig efterlades et halvt resultat, og et dobbeltklik
 * giver ingen dubletter. Emner uden en aktiv modtager springes over med en forklaring. Starter ingen søgning.
 */
export const godkendOplagte = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ emner: valgSchema }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const [liste, modtagere, ind] = await Promise.all([hentListe(sb, new Date()), aktiveModtagere(sb), sb.from("salesbot_indstillinger").select("liste_id").maybeSingle()]);
    fejl(ind.error);
    const aktive = new Set(modtagere.map((m) => m.id));
    const prP = new Map([...liste.a, ...liste.b].map((e) => [e.p, e]));
    const sprunget: { navn: string; grund: string }[] = [];
    const klar: Record<string, unknown>[] = [];
    for (const v of data.emner) {
      const e = prP.get(v.p);
      if (!e) { sprunget.push({ navn: `P-nummer ${v.p}`, grund: "står ikke længere på listen" }); continue; }
      const m = modtagerFor(e, v.modtager, aktive);
      if ("fejl" in m) { sprunget.push({ navn: e.navn, grund: m.fejl }); continue; }
      if (e.klasse === "senere") { sprunget.push({ navn: e.navn, grund: "kommer senere og kan ikke godkendes endnu" }); continue; }
      // Et fund, der ikke er kontrolleret mod kilden, må aldrig afleveres.
      if (e.kontrol !== "ok") { sprunget.push({ navn: e.navn, grund: "er ikke kontrolleret mod kilden endnu" }); continue; }
      klar.push({ p: e.p, modtager: m.id, klasse: e.klasse, grund: e.grund, kilde_url: e.kilde_url, kilde_dato: e.kilde_dato, distrikt_id: e.distrikt_id, distrikt_navn: e.distrikt_navn,
        // Kun sat, når listen selv har ladet en tidligere kunde komme med (stærkt signal); databasen tjekker det igen.
        tidligere_kunde: e.tidligere_kunde });
    }
    let rows: GodkendRaekke[] = [];
    if (klar.length) {
      const r = await sb.rpc("oplagte_emner_godkend", { _emner: klar });
      fejl(r.error);
      rows = (r.data ?? []) as GodkendRaekke[];
    }
    const res = godkendResultat(rows);
    // Læring: de godkendte emners signaler er vurderet som gode.
    const gode = rows.filter((r) => r.godkendt).flatMap((r) => prP.get(r.p_nummer)?.signal_ids ?? []);
    if (gode.length) {
      const { error: gFejl } = await sb.from("salesbot_signal").update({ vurderet_at: new Date().toISOString(), vurderet_af: context.userId }).in("id", gode);
      if (gFejl) console.error("[oplagte] vurderingen kunne ikke gemmes", gFejl.code ?? "fejl");
    }
    // Hvert distrikt har sin egen liste: find den, det (første) godkendte emne blev lagt på.
    const foerste = rows.find((r) => r.godkendt && r.company_id);
    let lagt: { id: string; navn: string } | null = null;
    if (foerste) {
      const { data: e } = await sb.from("salesbot_emne").select("liste_id").eq("company_id", foerste.company_id).eq("status", "godkendt").order("behandlet_at", { ascending: false }).limit(1).maybeSingle();
      const id = (e?.liste_id ?? ind.data?.liste_id ?? null) as string | null;
      if (id) {
        const { data: l } = await sb.from("contact_lists").select("name").eq("id", id).maybeSingle();
        lagt = { id, navn: (l?.name ?? "Oplagte emner") as string };
      }
    }
    return { ...res, sprunget: [...sprunget, ...res.sprunget], liste_id: lagt?.id ?? null, liste: lagt };
  });

/** Fjerner emner med en årsag. "Forkert eller støj" mærker også selve signalerne som støj, så de ikke tæller igen. */
export const fjernOplagte = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ p: z.array(z.string().regex(/^\d{1,12}$/)).min(1).max(200), aarsag: z.enum(["ikke_relevant", "ikke_nu", "kunde_konkurrent", "stoej"]), stoej_aarsag: z.enum(Object.keys(STOEJ_AARSAGER) as [keyof typeof STOEJ_AARSAGER, ...(keyof typeof STOEJ_AARSAGER)[]]).optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const liste = await hentListe(sb, new Date());
    const prP = new Map([...liste.a, ...liste.b, ...liste.senere].map((e) => [e.p, e]));
    const valgte = data.p.map((p) => prP.get(p)).filter((e): e is OplagtEmne => !!e);
    if (!valgte.length) throw new Error("Emnerne står ikke længere på listen");
    const { data: r, error } = await sb.from("salesbot_emne").insert(valgte.map((e) => ({
      p_nummer: e.p, cvr: e.cvr, navn: e.navn, adresse: e.adresse, postnr: e.postnr, bynavn: e.by, distrikt_id: e.distrikt_id || null, distrikt_navn: e.distrikt_navn,
      // Et emne under "Kommer senere" har ingen klasse endnu; det gemmes som B, der er den laveste.
      klasse: e.klasse === "senere" ? "B" : e.klasse, grund: e.grund, kilde_url: e.kilde_url, kilde_dato: e.kilde_dato, status: "afvist", aarsag: data.aarsag, behandlet_af: context.userId,
    }))).select("id");
    fejl(error);
    if (!r?.length) throw new Error("Emnerne blev ikke fjernet");
    if (data.aarsag === "stoej") {
      const ids = valgte.flatMap((e) => e.signal_ids);
      const { error: sFejl } = await sb.from("salesbot_signal").update({ vurdering: "stoej", vurdering_aarsag: STOEJ_AARSAGER[data.stoej_aarsag ?? "andet"], vurderet_at: new Date().toISOString(), vurderet_af: context.userId }).in("id", ids);
      fejl(sFejl);
    }
    return { fjernet: r.length };
  });

/**
 * Kunder på vej, "Giv besked til sælger": administratoren vælger kundekortet og bekræfter en aktiv modtager. Beskeden og
 * opfølgningen på kundekortet oprettes i ét trin i databasen (kunde_paa_vej_besked), som også tjekker det hele igen.
 * Intet sendes automatisk, kunden kontaktes aldrig, og fundet lægges aldrig på en liste.
 */
export const givKundeBesked = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({
    signal_id: z.string().uuid(), company_id: z.string().uuid(), modtager: z.string().uuid(),
    tekst: z.string().trim().min(10).max(500), dato: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    // Fundet skal stadig stå på listen, og kortet skal være et af dets kundekort – begge dele beregnet på serveren.
    const [kunder, modtagere] = await Promise.all([hentKunderPaaVej(sb, new Date()), aktiveModtagere(sb)]);
    const k = kunder.find((x) => x.signal_id === data.signal_id);
    if (!k) throw new Error("Fundet står ikke længere under Kunder på vej");
    if (k.kontrol !== "ok") throw new Error("Fundet er ikke kontrolleret mod kilden endnu");
    if (!k.konti.some((x) => x.id === data.company_id)) throw new Error("Kundekortet hører ikke til fundet");
    if (!modtagere.some((m) => m.id === data.modtager)) throw new Error("Vælg en aktiv modtager");
    const { data: r, error } = await sb.rpc("kunde_paa_vej_besked", { _signal: data.signal_id, _company: data.company_id, _modtager: data.modtager, _tekst: data.tekst, _dato: data.dato });
    fejl(error);
    if (r?.fejl) throw new Error(String(r.fejl));
    return { ok: true, company_id: data.company_id };
  });

/** Kunder på vej, "Fjern": fundet forsvinder fra listen og kommer ikke igen på samme hændelse. Ingen får besked. */
export const fjernKundePaaVej = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ signal_id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: r, error } = await sb.from("salesbot_signal").update({ behandling: "fjernet", behandlet_at: new Date().toISOString(), behandlet_af: context.userId })
      .eq("id", data.signal_id).eq("kilde", "nyhed").eq("data->>kunde", "true").is("behandlet_at", null).select("id");
    fejl(error);
    if (!r?.length) throw new Error("Der er allerede taget stilling til fundet");
    return { ok: true };
  });

const regelSchema = z.object({
  id: z.string().uuid().optional(),
  type: z.enum(["kode", "ord"]),
  vaerdi: z.string().trim().min(2).max(60),
  handling: z.enum(["fravaelg", "marker", "uden_vaekst"]),
  maerke: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
  aktiv: z.boolean(),
});

export const gemBrancheregel = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => regelSchema.parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    if (data.type === "kode" && !/^\d{2,6}$/.test(data.vaerdi)) throw new Error("En branchekode skal være 2-6 cifre");
    if (data.handling === "marker" && !data.maerke) throw new Error("Skriv den tekst, adressen skal markeres med");
    const raekke = {
      type: data.type,
      vaerdi: data.type === "ord" ? data.vaerdi.toLowerCase() : data.vaerdi,
      handling: data.handling,
      maerke: data.handling === "marker" ? data.maerke : null,
      note: data.note || null,
      aktiv: data.aktiv,
      updated_by: context.userId,
    };
    const q = data.id ? sb.from("salesbot_brancheregel").update(raekke).eq("id", data.id) : sb.from("salesbot_brancheregel").insert(raekke);
    const { data: r, error } = await q.select("id");
    if (error?.code === "23505") throw new Error("Reglen findes allerede");
    fejl(error);
    if (!r?.length) throw new Error("Reglen blev ikke gemt");
    return { ok: true };
  });

export const sletBrancheregel = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { error } = await sb.from("salesbot_brancheregel").delete().eq("id", data.id);
    fejl(error);
    return { ok: true };
  });

/** Starter eller stopper genopfriskningen af emner fra CVR (køen henter dem kun, når den er startet). */
export const saetEmneGenopfriskning = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ start: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: r, error } = await sb.from("salesbot_indstillinger").update({ emne_sync_fra: data.start ? new Date().toISOString() : null }).eq("id", true).select("id");
    fejl(error);
    if (!r?.length) throw new Error("Indstillingen blev ikke gemt");
    return { ok: true };
  });
