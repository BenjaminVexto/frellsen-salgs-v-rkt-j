import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { kraevIntern } from "@/lib/kraev-intern";
import { tilfoejTilListe, hentListeKonflikter, konfliktTekst, type ListeKonflikt } from "@/lib/liste-konflikter";
import { danskDato, ugeStart, type Reklame } from "@/lib/salesbot/emner";
import { emneDb, koerUgensEmner, kraevEmneAdgang } from "@/lib/salesbot/emner-koersel";

/**
 * Ugens emner (SalesBot agent 1A) – serverfunktioner. Kun administrator; alt læses og skrives med
 * administratorens egen adgang (RLS), og databasen afviser bureauet endnu en gang.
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

export type EmneForslag = {
  id: string;
  p_nummer: string;
  cvr: string;
  navn: string;
  adresse: string | null;
  postnr: string | null;
  by: string | null;
  ansatte_tekst: string;
  begrundelse: string;
  maerker: string[];
  advarsler: string[];
  reklame: Reklame;
  ringeliste: string | null;
  status: "foreslaaet" | "godkendt";
  company_id: string | null;
};

export const hentUgensEmner = createServerFn({ method: "GET" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const uge = ugeStart(new Date());
    const [ind, agent, distrikter, oversigt, forslag, koersel, regler, felter] = await Promise.all([
      sb.from("salesbot_indstillinger").select("aktiv, liste_id, emne_sync_fra").maybeSingle(),
      sb.from("salesbot_agenter").select("aktiv").eq("kode", "1A").maybeSingle(),
      sb.from("distrikter").select("id, navn, sort, saelger_user_id, daekkes_af_user_id").eq("aktiv", true).order("sort"),
      sb.rpc("distrikt_oversigt"),
      sb
        .from("salesbot_emneforslag")
        .select("id, uge, distrikt_id, p_nummer, cvr, navn, adresse, postnr, by, ansatte_tekst, begrundelse, maerker, advarsler, reklame, ringeliste, status, company_id, raekke")
        .or(`status.eq.foreslaaet,and(status.eq.godkendt,uge.eq.${uge})`)
        .order("raekke")
        .limit(1000),
      sb.from("salesbot_emnekoersel").select("uge, kilde, vurderet, foreslaaet, frafald, regler, oprettet_at").order("oprettet_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, note, aktiv").order("handling").order("type").order("vaerdi"),
      sb.from("cvr_penheder").select("p_number", { count: "exact", head: true }).eq("is_active", true).not("reklame_tjekket_at", "is", null),
    ]);
    for (const r of [ind, agent, distrikter, forslag, koersel, regler]) fejl(r.error);

    const navne = new Map<string, { saelger: string | null; daekkes: string | null }>();
    for (const o of ((oversigt.data ?? []) as any[])) navne.set(o.id, { saelger: o.saelger_navn ?? null, daekkes: o.daekkes_af_navn ?? null });

    const listeId = (ind.data?.liste_id ?? null) as string | null;
    let listeNavn: string | null = null;
    if (listeId) {
      const { data: l } = await sb.from("contact_lists").select("name").eq("id", listeId).maybeSingle();
      listeNavn = l?.name ?? null;
    }
    const pr = new Map<string, EmneForslag[]>();
    for (const f of (forslag.data ?? []) as any[]) {
      const liste = pr.get(f.distrikt_id) ?? [];
      liste.push({
        id: f.id, p_nummer: f.p_nummer, cvr: f.cvr, navn: f.navn, adresse: f.adresse, postnr: f.postnr, by: f.by,
        ansatte_tekst: f.ansatte_tekst, begrundelse: f.begrundelse, maerker: f.maerker ?? [], advarsler: f.advarsler ?? [],
        reklame: f.reklame, ringeliste: f.ringeliste, status: f.status, company_id: f.company_id,
      });
      pr.set(f.distrikt_id, liste);
    }
    const ud = [];
    for (const d of (distrikter.data ?? []) as any[]) {
      // Samme regel som resten af CRM'et: distriktets sælger, ellers den der dækker distriktet.
      const saelgerId = (d.saelger_user_id ?? d.daekkes_af_user_id ?? null) as string | null;
      let ubehandlede = 0;
      if (listeId && saelgerId) {
        const { count, error } = await sb
          .from("contact_list_assignments")
          .select("id", { count: "exact", head: true })
          .eq("contact_list_id", listeId).eq("assigned_to", saelgerId).eq("status", "ny").is("overtaget_at", null);
        fejl(error);
        ubehandlede = count ?? 0;
      }
      const n = navne.get(d.id);
      ud.push({
        id: d.id as string,
        navn: d.navn as string,
        saelger_navn: d.saelger_user_id ? (n?.saelger ?? null) : (n?.daekkes ?? null),
        daekkes: !d.saelger_user_id && !!d.daekkes_af_user_id,
        ubehandlede,
        forslag: pr.get(d.id) ?? [],
      });
    }
    const k = koersel.data as any;
    return {
      uge,
      hoved_aktiv: !!ind.data?.aktiv,
      agent_aktiv: !!agent.data?.aktiv,
      liste: listeId ? { id: listeId, navn: listeNavn ?? "SalesBot-emner" } : null,
      distrikter: ud,
      koersel: k
        ? { uge: k.uge as string, kilde: k.kilde as string, vurderet: Number(k.vurderet), foreslaaet: Number(k.foreslaaet), frafald: (k.frafald ?? {}) as Record<string, number>, regler: (k.regler ?? []) as { id: string; antal: number }[], oprettet_at: k.oprettet_at as string }
        : null,
      regler: ((regler.data ?? []) as any[]).map((r) => ({
        id: r.id as string, type: r.type as "kode" | "ord", vaerdi: r.vaerdi as string, handling: r.handling as "fravaelg" | "marker",
        maerke: (r.maerke ?? null) as string | null, note: (r.note ?? null) as string | null, aktiv: !!r.aktiv,
      })),
      emne_sync_fra: (ind.data?.emne_sync_fra ?? null) as string | null,
      adresser_med_nye_felter: felter.count ?? 0,
    };
  });

/** "Foreslå emner nu": samme kørsel som mandag morgen, men virker også, når agent 1A er slukket. */
export const foreslaaEmnerNu = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    return koerUgensEmner(emneDb(sb), { kilde: "manuel", nu: new Date() });
  });

/** Fjerner et forslag med en årsag og foreslår det næste i rækken fra samme distrikt. */
export const afvisEmne = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid(), aarsag: z.enum(["ikke_relevant", "ikke_nu", "kunde_konkurrent"]) }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: r, error } = await sb
      .from("salesbot_emneforslag")
      .update({ status: "afvist", aarsag: data.aarsag, behandlet_at: new Date().toISOString(), behandlet_af: context.userId })
      .eq("id", data.id).eq("status", "foreslaaet").select("id");
    fejl(error);
    if (!r?.length) throw new Error("Forslaget er allerede behandlet");
    const naeste = await koerUgensEmner(emneDb(sb), { kilde: "afvisning", nu: new Date() });
    return { ok: true, nye: naeste.antal };
  });

/**
 * "Godkend valgte": lægger adresserne på listen SalesBot-emner, tildelt distriktets sælger, med begrundelsen som anledning.
 * Bruger den eksisterende vej (tilfoejTilListe), så reglen om én aktiv liste gælder. Starter ikke agent 2.
 */
export const godkendEmner = createServerFn({ method: "POST" })
  .middleware([kraevIntern])
  .inputValidator((i: unknown) => z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    await adgang(sb, context.userId);
    const { data: ind, error: indFejl } = await sb.from("salesbot_indstillinger").select("liste_id").maybeSingle();
    fejl(indFejl);
    const listeId = ind?.liste_id as string | undefined;
    if (!listeId) throw new Error("Listen SalesBot-emner er ikke valgt i SalesBots indstillinger");
    const { data: fs, error } = await sb
      .from("salesbot_emneforslag")
      .select("id, navn, begrundelse, saelger_user_id, status")
      .in("id", data.ids).eq("status", "foreslaaet");
    fejl(error);

    const sprunget: { navn: string; grund: string }[] = [];
    const klar: { contact_list_id: string; company_id: string; assigned_to: string | null; anledning: string; anledning_dato: string; forslag_id: string; navn: string }[] = [];
    const idag = danskDato(new Date());
    for (const f of (fs ?? []) as any[]) {
      try {
        // 1) Findes der et emne-kort på præcis samme adresse, bruges det. Ellers oprettes et nyt kort med P-enhedens adresse –
        //    men først efter at et søsterkort (samme CVR og postnr.) er tjekket for listekonflikt, så intet kort oprettes forgæves.
        const { data: v, error: vFejl } = await sb.rpc("ugens_emner_virksomhed", { _forslag: f.id, _opret: false });
        fejl(vFejl);
        let companyId = (v?.[0]?.company_id ?? null) as string | null;
        if (!companyId) {
          const soester = (v?.[0]?.soester_id ?? null) as string | null;
          if (soester) {
            const k = (await hentListeKonflikter(sb, listeId, [soester])).filter((x: ListeKonflikt) => x.aarsag !== "pause");
            if (k.length) { sprunget.push({ navn: f.navn, grund: konfliktTekst(k).replace(/^\d+ sprunget over: \d+ /, "") }); continue; }
          }
          const { data: ny, error: nyFejl } = await sb.rpc("ugens_emner_virksomhed", { _forslag: f.id, _opret: true });
          fejl(nyFejl);
          companyId = (ny?.[0]?.company_id ?? null) as string | null;
        }
        if (!companyId) throw new Error("Virksomhedskortet kunne ikke findes eller oprettes");
        klar.push({ contact_list_id: listeId, company_id: companyId, assigned_to: f.saelger_user_id ?? null, anledning: f.begrundelse, anledning_dato: idag, forslag_id: f.id, navn: f.navn });
      } catch (e) {
        sprunget.push({ navn: f.navn, grund: e instanceof Error ? e.message : "Ukendt fejl" });
      }
    }

    const res = await tilfoejTilListe(sb, listeId, klar.map(({ forslag_id: _f, navn: _n, ...r }) => r));
    const indsat = new Set(res.indsatte);
    for (const k of res.sprunget) {
      const r = klar.find((x) => x.company_id === k.company_id);
      if (r) sprunget.push({ navn: r.navn, grund: konfliktTekst([k]).replace(/^\d+ sprunget over: \d+ /, "") });
    }
    const godkendte = klar.filter((r) => indsat.has(r.company_id));
    const laa = klar.filter((r) => !indsat.has(r.company_id) && !res.sprunget.some((k) => k.company_id === r.company_id));
    for (const r of laa) sprunget.push({ navn: r.navn, grund: "lå allerede på listen" });
    for (const r of godkendte) {
      const { error: uFejl } = await sb
        .from("salesbot_emneforslag")
        .update({ status: "godkendt", company_id: r.company_id, behandlet_at: new Date().toISOString(), behandlet_af: context.userId })
        .eq("id", r.forslag_id).eq("status", "foreslaaet");
      fejl(uFejl);
    }
    return { godkendt: godkendte.length, sprunget, liste_id: listeId };
  });

const regelSchema = z.object({
  id: z.string().uuid().optional(),
  type: z.enum(["kode", "ord"]),
  vaerdi: z.string().trim().min(2).max(60),
  handling: z.enum(["fravaelg", "marker"]),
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
