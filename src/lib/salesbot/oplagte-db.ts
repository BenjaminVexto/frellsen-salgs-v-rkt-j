import { hentAlle } from "@/lib/hent-alle";
import { danskDato, type Brancheregel, type Kandidat } from "./emner";
import { bygOplagte, nytDistrikt, type Beslutning, type DistriktInfo, type OplagteListe } from "./oplagte";
import { erOffentligSegment, findKam, type AftaleKam, type KamRaekke } from "@/lib/kam";
import { bygKunderPaaVej, erKundePaaVej, vaelgKonto, type KundeKonto, type KundePaaVej } from "./kunder";
import { cvrSignaler, HANDL_MAANEDER, maanederFoer, samlEmner, type CvrKandidat, type Signal } from "./signaler";
import { fristBesked, fristPlan, type AabentEmne } from "./arbejdsdage";

/**
 * Databaseadgangen for Oplagte emner oven på en Supabase-klient: administratorens egen (RLS) eller serverens
 * (den daglige kørsel). Alle regler ligger i de rene filer (signaler.ts, emner.ts, oplagte.ts, arbejdsdage.ts).
 */

const tjek = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const portioner = <T>(liste: T[], n: number): T[][] => {
  const ud: T[][] = [];
  for (let i = 0; i < liste.length; i += n) ud.push(liste.slice(i, i + n));
  return ud;
};

export const SIGNAL_FELTER = "id, company_id, cvr, p_nummer, navn, type, haendelse_dato, planlagt, kilde, kilde_url, kilde_dato, tekst, data, vurdering, oprettet_at, behandling";

/** Hvor mange måneder før indflytningen der skal handles (indstilling; 9 som standard). */
export async function hentHandlMaaneder(sb: any): Promise<number> {
  const { data } = await sb.from("salesbot_indstillinger").select("handl_maaneder").maybeSingle();
  const n = Number(data?.handl_maaneder);
  return Number.isInteger(n) && n >= 1 && n <= 24 ? n : HANDL_MAANEDER;
}

/** Distrikternes sælgere (sælgeren, ellers den der dækker distriktet) og om de er aktive brugere. */
export async function hentDistrikter(sb: any, ids: string[]): Promise<Record<string, DistriktInfo>> {
  const ud: Record<string, DistriktInfo> = {};
  if (!ids.length) return ud;
  const d = (tjek<any[]>(await sb.from("distrikter").select("id, navn, saelger_user_id, daekkes_af_user_id").in("id", ids)) ?? []) as any[];
  const saelgere = [...new Set(d.map((x) => x.saelger_user_id ?? x.daekkes_af_user_id).filter(Boolean))];
  const p = saelgere.length ? ((tjek<any[]>(await sb.from("profiles").select("id, full_name, is_active").in("id", saelgere)) ?? []) as any[]) : [];
  for (const x of d) {
    const saelger = (x.saelger_user_id ?? x.daekkes_af_user_id ?? null) as string | null;
    const pr = p.find((y) => y.id === saelger);
    ud[x.id] = { navn: x.navn ?? null, saelger, saelger_navn: pr?.full_name ?? null, saelger_aktiv: pr?.is_active === true };
  }
  return ud;
}

export async function hentListe(sb: any, nu: Date): Promise<OplagteListe & { regler: Brancheregel[] }> {
  const idag = danskDato(nu);
  const handlMaaneder = await hentHandlMaaneder(sb);
  // Tre år tilbage: et signal under "Kommer senere" kan være fundet længe før, det sker. Ældre signaler kan aldrig tælle.
  const fra = maanederFoer(idag, 37);
  const signaler = await hentAlle<Signal>((f, t) =>
    sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("vurdering", "god").gte("oprettet_at", fra).order("oprettet_at", { ascending: false }).order("id").range(f, t),
  );
  const regler = (tjek<any[]>(await sb.from("salesbot_brancheregel").select("id, type, vaerdi, handling, maerke, aktiv")) ?? []) as Brancheregel[];
  const cvr = [...new Set(samlEmner(signaler, idag, handlMaaneder).map((e) => e.cvr))];
  const penheder: Kandidat[] = [];
  const beslutninger: Beslutning[] = [];
  for (const del of portioner(cvr, 200)) {
    penheder.push(...((tjek<any>(await sb.rpc("emne_filter", { _cvr: del })) ?? []) as Kandidat[]));
    const b = await hentAlle<any>((f, t) => sb.from("salesbot_emne").select("id, p_nummer, cvr, status, aarsag, behandlet_at").in("cvr", del).order("id").range(f, t));
    beslutninger.push(...b.map((x) => ({ p: x.p_nummer, cvr: x.cvr, status: x.status, aarsag: x.aarsag, at: x.behandlet_at })));
  }
  // Signaler, der kender den nye adresse, flytter emnet til det distrikt: hent de distrikters sælgere.
  const distrikter = await hentDistrikter(sb, [...new Set(signaler.map((s) => nytDistrikt([s])).filter((d): d is string => !!d))]);
  return { ...bygOplagte({ signaler, penheder, regler, beslutninger, idag, distrikter, handlMaaneder }), regler };
}

/**
 * Kunder på vej: stærke fund om nuværende kunder, som ingen har taget stilling til. Kundestatus læses igen her, og
 * den ansvarlige er KAM (samme regel som på kundekortet), ellers kontoens sælger. Læses med administratorens egen adgang.
 */
export async function hentKunderPaaVej(sb: any, nu: Date): Promise<KundePaaVej[]> {
  const idag = danskDato(nu);
  const signaler = (tjek<any[]>(await sb.from("salesbot_signal").select(SIGNAL_FELTER).eq("kilde", "nyhed").eq("vurdering", "god").is("behandlet_at", null)
    .eq("data->>kunde", "true").gte("oprettet_at", maanederFoer(idag, 37)).order("oprettet_at", { ascending: false }).limit(300)) ?? []) as Signal[];
  if (!signaler.length) return [];
  const cvr = [...new Set(signaler.map((s) => s.cvr).filter((c): c is string => !!c))];
  const ids = [...new Set(signaler.map((s) => s.company_id).filter((c): c is string => !!c))];
  const [konti, rows, aftaler] = await Promise.all([
    sb.rpc("kunde_paa_vej_konti", { _cvr: cvr, _ids: ids }),
    hentAlle<KamRaekke>((f, t) => sb.from("kam_tildeling").select("niveau, noegle, kam_user_id, ingen_kam").order("niveau").order("noegle").range(f, t)),
    sb.from("agreements").select("id, kp1_code, kp2_code, ansvarlig_id").not("ansvarlig_id", "is", null),
  ]);
  const k = (tjek<any>(konti) ?? []) as KundeKonto[];
  const a = (tjek<any[]>(aftaler) ?? []) as AftaleKam[];
  const kamIds = [...new Set([...rows.map((r) => r.kam_user_id), ...a.map((x) => x.ansvarlig_id)].filter((x): x is string => !!x))];
  const profiler = kamIds.length ? ((tjek<any[]>(await sb.from("profiles").select("id, full_name, is_active").in("id", kamIds)) ?? []) as any[]) : [];
  const prId = new Map(profiler.map((p) => [p.id as string, p]));
  const handlMaaneder = await hentHandlMaaneder(sb);
  // Distriktet, hvor det sker: det nye sted, hvis fundet kender det – ellers kundekortets egen adresse.
  const sted = new Map<string, string>();
  for (const s of signaler) {
    if (!erKundePaaVej(s, idag, handlMaaneder)) continue;
    let id = typeof s.data?.["distrikt_id"] === "string" ? (s.data["distrikt_id"] as string) : null;
    if (!id) {
      const konto = vaelgKonto(k.filter((x) => !x.ikke_kontakt && ((s.cvr && x.cvr === s.cvr) || (!!s.company_id && x.id === s.company_id))), s.data?.["by"]);
      const proev = async (postnr: unknown, by: unknown) => {
        if (!postnr && !by) return null;
        const r = await sb.rpc("signal_distrikt", { _postnr: String(postnr ?? ""), _by: String(by ?? "") });
        return ((r.error ? null : r.data)?.distrikt_id ?? null) as string | null;
      };
      id = (await proev(s.data?.["ny_postnr"], s.data?.["ny_by"])) ?? (konto ? await proev(konto.postnr, konto.by) : null);
    }
    if (id) sted.set(s.id, id);
  }
  const distrikter = await hentDistrikter(sb, [...new Set(sted.values())]);
  return bygKunderPaaVej({
    signaler, konti: k, idag, handlMaaneder,
    lokal: (s) => {
      const d = distrikter[sted.get(s.id) ?? ""];
      return d?.saelger ? { id: d.saelger, navn: d.saelger_navn ?? "Uden navn", aktiv: d.saelger_aktiv, distrikt_navn: d.navn } : null;
    },
    kam: (konto) => {
      // Offentlige kunder får aldrig KAM: modtageren er kontoens sælger. Låst uden KAM håndteres af findKam.
      if (erOffentligSegment(konto.segment3)) return null;
      const f = findKam({ id: konto.id, cvr: konto.cvr, segment1: konto.segment1, segment2: konto.segment2 }, a, rows);
      const p = f ? prId.get(f.userId) : undefined;
      return f ? { id: f.userId, navn: (p?.full_name ?? "Uden navn") as string, aktiv: p?.is_active === true } : null;
    },
  });
}

/** Finder nye signaler i CVR-data og gemmer dem. Samme signal gemmes aldrig to gange (entydig nøgle). */
export async function opdaterCvrSignaler(sb: any, nu: Date): Promise<{ fundet: number; nye: number }> {
  const idag = danskDato(nu);
  const kandidater = (tjek<any>(await sb.rpc("cvr_signal_kandidater")) ?? []) as CvrKandidat[];
  const raekker = kandidater.flatMap((k) => cvrSignaler(k, idag));
  let nye = 0;
  for (const del of portioner(raekker, 200)) {
    const r = tjek<any[]>(await sb.from("salesbot_signal").upsert(del, { onConflict: "noegle", ignoreDuplicates: true }).select("id"));
    nye += r?.length ?? 0;
  }
  return { fundet: raekker.length, nye };
}

/**
 * Dagens frister: besked efter 5 arbejdsdage uden kontakt; efter 10 går emner fra bureauets ringeliste tilbage dertil,
 * og de øvrige markeres som overskredet. Kun med serverens adgang. Én besked pr. administrator pr. dag.
 */
export async function koerFrister(sb: any, nu: Date): Promise<{ varslet: number; retur: number; overskredet: number; beskeder: number }> {
  const idag = danskDato(nu);
  const raa = (tjek<any>(await sb.rpc("oplagte_emner_aabne")) ?? []) as any[];
  const emner: AabentEmne[] = raa.map((e) => ({
    id: e.id, navn: e.navn, company_id: e.company_id ?? null, godkendt: danskDato(new Date(e.behandlet_at)), fra_ringeliste: !!e.fra_ringeliste,
    varslet: !!e.varslet_at, overskredet: !!e.overskredet_at, modtager: e.modtager ?? null, tilstand: e.tilstand,
  }));
  const plan = fristPlan(emner, idag);
  const r = tjek<any>(await sb.rpc("oplagte_emner_frist_gem", { _varsl: plan.varsl, _udloebet: plan.udloebet })) ?? {};
  const find = (ids: string[] | undefined) => (ids ?? []).map((id) => emner.find((e) => e.id === id)).filter((e): e is AabentEmne => !!e);
  const res = { varslet: find(r.varslet), retur: find(r.retur), overskredet: find(r.overskredet) };
  const tekst = fristBesked(res);
  let beskeder = 0;
  // Notifikationer hænger altid på en virksomhed; beskeden lægges på det første emne, den nævner.
  const virksomhed = [...res.varslet, ...res.retur, ...res.overskredet].find((e) => e.company_id)?.company_id;
  if (tekst && virksomhed) {
    const admins = (tjek<any[]>(await sb.from("user_roles").select("user_id").eq("role", "admin")) ?? []).map((x) => x.user_id as string);
    const aktive = admins.length ? (tjek<any[]>(await sb.from("profiles").select("id").in("id", admins).eq("is_active", true)) ?? []).map((x) => x.id as string) : [];
    const midnat = new Date(`${idag}T00:00:00Z`).toISOString();
    for (const id of [...new Set(aktive)]) {
      const { count } = await sb.from("notifications").select("id", { count: "exact", head: true }).eq("recipient_id", id).eq("notification_type", "oplagte_frist").gte("created_at", midnat);
      if ((count ?? 0) > 0) continue;
      tjek(await sb.from("notifications").insert({ recipient_id: id, sender_id: id, company_id: virksomhed, message: tekst, notification_type: "oplagte_frist" }));
      beskeder++;
    }
  }
  return { varslet: res.varslet.length, retur: res.retur.length, overskredet: res.overskredet.length, beskeder };
}
