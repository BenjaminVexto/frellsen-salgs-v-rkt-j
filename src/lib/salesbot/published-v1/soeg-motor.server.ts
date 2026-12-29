import { fastFrafald, relevans, type Afvisning, type Brancheregel, type Kandidat } from "./emner";
import { Afkortet, JobFejl, lavSpoerg, NoegleAfvist, Stoppet, type Job, type JobResultat, type MotorDb, type MotorDeps } from "../motor.server";
import { laegSammen, TOMT_FORBRUG, type Modelpris } from "../pris";
import { bygSystem } from "./prompt";
import { signalStyrke, type Signal } from "./signaler";
import {
  AFLEVER_FUND, byNorm, bygDatoBruger, bygDatoVaerktoejer, bygSoegeBruger, bygSoegeVaerktoejer, datoKandidater, erBedreKilde, findDublet, firmaKerne, fundSvarSchema, fundTilUdkast,
  genbrugeligt, kompletteFund, KORT_BESKED, laesDatoer, MAX_FUND_KORT, normLink, soegeLinks, taelFund, vaelgMatch,
  type FundLog, type MatchKandidat, type Plan, type RaaFund, type SignalUdkast,
} from "./soegning";
import type { Agent, Profil } from "../typer";

/**
 * SalesBot agent 1B – kørslen af ét søgejob (ét distrikt). Genbruger motorens kald (lavSpoerg) med samme budgetvagt,
 * joblog og prisberegning som agent 2 og 3, og kender kun databasen gennem SoegeDb, så den kan afprøves med mocks.
 * Den kontakter ingen og lægger intet på en liste: fund bliver til signaler, som en administrator godkender.
 */

export type NytNyhedssignal = SignalUdkast & { cvr: string | null; p_nummer: string | null };

/** Det, koblingen af ét fund har brug for. Bruges også, når en administrator afklarer et uklart fund. */
export type KoblingDb = {
  /** Distriktet for den nye adresse (postnummer, ellers by). */
  distrikt(postnr: string | null, by: string | null): Promise<{ distrikt_id: string; distrikt_navn: string } | null>;
  /** Filteret fra 1A for virksomhedens adresser. */
  filter(cvr: string): Promise<Kandidat[]>;
  /** Henter virksomhedens adresser fra CVR, når den ikke findes i CRM'et endnu. */
  hentAdresser(cvr: string): Promise<void>;
  afvisninger(cvr: string): Promise<Afvisning[]>;
  /** Kendte nyhedssignaler for virksomheden (også dem, der er vurderet som støj) fra det seneste år. */
  kendteSignaler(q: { cvr: string | null; navn: string }): Promise<Signal[]>;
  /** Gemmer signalet og returnerer dets id – eller null, hvis det samme signal netop er gemt af en anden. */
  gemSignal(s: NytNyhedssignal): Promise<string | null>;
  opdaterKilde(id: string, f: Pick<Signal, "kilde_url" | "kilde_dato" | "haendelse_dato" | "planlagt" | "tekst">): Promise<void>;
};

export type SoegeKontekst = {
  agent: Agent | null; profil: Profil | null; pris: Modelpris | null; model: string; plan: Plan | null;
  /** Korte regler fra de seneste støj-vurderinger. */
  stoej: string[];
  regler: Brancheregel[];
  /** Dags dato i Danmark, ÅÅÅÅ-MM-DD. */
  idag: string;
};

export type SoegeDb = Pick<MotorDb, "claim" | "foerKald" | "efterKald" | "fejl" | "noegleAfvist"> & KoblingDb & {
  hentSoegeKontekst(job: Job): Promise<SoegeKontekst>;
  /** Emner, kunder og P-enheder, hvis navn indeholder kernen af det fundne navn. */
  kandidater(kerne: string): Promise<MatchKandidat[]>;
  /** Opslag i CVR på navn og by. */
  cvrOpslag(navn: string, by: string | null): Promise<MatchKandidat[]>;
  /** Hvilken klasse de nye signalers emner har fået (beregnet af signaler.ts – aldrig af modellen). */
  klasser(signalIds: string[]): Promise<Record<string, "A" | "B">>;
  gemSoegning(jobId: string, resultat: Record<string, unknown>, rotation: { omraade_id: string; emne_id: string }[]): Promise<void>;
};

type Udfald = Pick<FundLog, "udfald" | "aarsag" | "cvr" | "signal_id">;

/**
 * Et fund med et sikkert CVR-nummer: find adressen, kør filteret fra 1A, fjern dubletter og gem signalet.
 * Nuværende kunder og alt andet, filteret afviser, gemmes ikke – det tælles kun pr. årsag.
 */
export async function koblFund(
  u: SignalUdkast, m: { cvr: string; p: string | null }, db: KoblingDb, o: { idag: string; regler: Brancheregel[]; gem: boolean },
): Promise<Udfald> {
  const frafald = (aarsag: string): Udfald => ({ udfald: "frafald", aarsag, cvr: m.cvr, signal_id: null });
  let adresser = await db.filter(m.cvr);
  if (!adresser.length && o.gem) {
    // Virksomheden findes ikke i CRM'et endnu: hent dens adresser fra CVR. Kortet oprettes først ved godkendelse.
    await db.hentAdresser(m.cvr);
    adresser = await db.filter(m.cvr);
  }
  if (!adresser.length) return o.gem ? frafald("ikke_fundet") : { udfald: "nyt", aarsag: "Findes ikke i CRM'et endnu", cvr: m.cvr, signal_id: null };
  const by = byNorm(u.data["by"]);
  const iByen = adresser.filter((k) => !fastFrafald(k) && by && byNorm(k.by) === by);
  const k = (m.p ? adresser.find((x) => x.p === m.p) : undefined)
    ?? (iByen.length === 1 ? iByen[0] : undefined)
    ?? [...adresser].sort((x, y) => Number(!!fastFrafald(x)) - Number(!!fastFrafald(y)) || (y.ansatte ?? -1) - (x.ansatte ?? -1) || x.p.localeCompare(y.p))[0];
  if (!k) return frafald("ikke_fundet");
  // Distriktet følger den nye adresse, hvis den kendes, ellers den nuværende.
  const distrikt = typeof u.data["distrikt_id"] === "string" ? (u.data["distrikt_id"] as string) : k.distrikt_id;
  // En tidligere kunde gemmes kun, når netop dette fund er stærkt; styrken beregnes her i koden.
  const staerkt = signalStyrke({ ...u, id: "", cvr: m.cvr, p_nummer: k.p, vurdering: "god", oprettet_at: `${o.idag}T00:00:00Z` }, o.idag) === "staerk";
  const r = relevans({ ...k, distrikt_id: distrikt }, o.regler, await db.afvisninger(m.cvr), { idag: o.idag, harSignal: true, staerkt });
  if (!r.relevant) return frafald(r.aarsag);
  const dublet = findDublet({ cvr: m.cvr, type: u.type, navn: u.navn, by: (u.data["by"] as string | null) ?? null }, await db.kendteSignaler({ cvr: m.cvr, navn: u.navn }));
  if (dublet) {
    // Samme hændelse fra en anden kilde eller nat er ét signal. Et fjernet emne kommer ikke igen på samme hændelse.
    if (dublet.vurdering === "stoej") return { udfald: "dublet", aarsag: "fjernet_foer", cvr: m.cvr, signal_id: dublet.id };
    if (o.gem && erBedreKilde(u, dublet)) await db.opdaterKilde(dublet.id, { kilde_url: u.kilde_url, kilde_dato: u.kilde_dato, haendelse_dato: u.haendelse_dato ?? dublet.haendelse_dato, planlagt: u.planlagt ?? dublet.planlagt, tekst: u.tekst });
    return { udfald: "dublet", aarsag: "dublet", cvr: m.cvr, signal_id: dublet.id };
  }
  if (!o.gem) return { udfald: "nyt", aarsag: null, cvr: m.cvr, signal_id: null };
  const id = await db.gemSignal({ ...u, cvr: m.cvr, p_nummer: k.p });
  return id ? { udfald: "nyt", aarsag: null, cvr: m.cvr, signal_id: id } : { udfald: "dublet", aarsag: "dublet", cvr: m.cvr, signal_id: null };
}

/** Ét fund fra modellen: kontrol af link og værdi, kobling til én virksomhed, og ellers "Skal afklares". Gætter aldrig. */
export async function behandlFund(f: RaaFund, links: ReadonlySet<string>, db: SoegeDb, o: { idag: string; regler: Brancheregel[]; gem: boolean }): Promise<FundLog> {
  const basis: FundLog = {
    navn: f.virksomhed, by: f.by, type: f.type, tekst: f.tekst, kilde_url: f.kilde_url, kilde_dato: f.kilde_dato, haendelse_dato: f.haendelse_dato,
    udfald: "frafald", aarsag: null, cvr: null, klasse: null, signal_id: null,
  };
  const t = fundTilUdkast(f, links, o.idag);
  if ("kasseret" in t) return { ...basis, kilde_url: t.kasseret === "opdigtet_link" ? null : basis.kilde_url, aarsag: t.kasseret };
  const u = t.udkast;
  basis.kilde_dato = u.kilde_dato;
  const nyBy = (u.data["ny_by"] as string | null) ?? null;
  if (u.data["ny_postnr"] || nyBy) {
    const d = await db.distrikt((u.data["ny_postnr"] as string | null) ?? null, nyBy);
    if (d) u.data = { ...u.data, distrikt_id: d.distrikt_id, distrikt_navn: d.distrikt_navn };
  }
  const soeg = { virksomhed: u.navn, by: f.by, ny_by: nyBy };
  let kandidater = await db.kandidater(firmaKerne(u.navn));
  let m = vaelgMatch(soeg, kandidater);
  if (m.slags === "uklar") {
    kandidater = [...kandidater, ...(await db.cvrOpslag(u.navn, f.by))];
    m = vaelgMatch(soeg, kandidater);
  }
  if (m.slags === "kunde") return { ...basis, aarsag: "kunde" };
  if (m.slags === "sikker") return { ...basis, ...(await koblFund(u, m, db, o)) };
  // Tvivl: fundet gemmes uden virksomhed og vises under "Skal afklares" med op til 3 forslag.
  const kendt = findDublet({ cvr: null, type: u.type, navn: u.navn, by: f.by }, await db.kendteSignaler({ cvr: null, navn: u.navn }));
  if (kendt) return { ...basis, udfald: "dublet", aarsag: kendt.vurdering === "stoej" ? "fjernet_foer" : "dublet", signal_id: kendt.id };
  if (!o.gem) return { ...basis, udfald: "uklar" };
  const id = await db.gemSignal({ ...u, data: { ...u.data, forslag: m.forslag }, cvr: null, p_nummer: null });
  return id ? { ...basis, udfald: "uklar", signal_id: id } : { ...basis, udfald: "dublet", aarsag: "dublet" };
}

export type SoegeDeps = Pick<MotorDeps, "fetch" | "apiKey" | "vent"> & { db: SoegeDb };

/** Kører ét søgejob. Kaster aldrig: en fejl i ét distrikt ender som jobbets status og stopper ikke de andre. */
export async function koerSoegeJob(jobId: string, deps: SoegeDeps): Promise<JobResultat> {
  const { db } = deps;
  let forbrug = TOMT_FORBRUG;
  let prisUsd = 0;
  const ud = (status: JobResultat["status"], besked?: string): JobResultat => ({ status, forbrug, prisUsd, ...(besked ? { besked } : {}) });
  let job: Job | null = null;
  try {
    job = await db.claim(jobId);
    if (!job) return ud("sprunget_over");
    const k = await db.hentSoegeKontekst(job);
    if (!k.agent || k.agent.kode !== "1B") throw new JobFejl("Agent 1B findes ikke", false);
    if (!k.profil) throw new JobFejl("Der er ingen aktiv profil", false);
    if (!k.plan?.soegninger.length) throw new JobFejl("Jobbet har ingen søgninger", false);
    const proeve = job.proeve === true;
    // Grænsen gælder det, der er planlagt for dette distrikt – aldrig mere end agentens egen grænse.
    const g = { soegninger: Math.min(k.plan.soegninger.length, Math.max(0, k.agent.max_soegninger)), hentninger: Math.max(0, k.agent.max_hentninger) };
    if (g.soegninger === 0) throw new JobFejl("Agenten må ikke søge (højst søgninger er 0)", false);

    const spoerg = lavSpoerg({
      deps, jobId: job.id, agent: k.agent, model: k.model, pris: k.pris, system: bygSystem(k.agent, k.profil),
      paaForbrug: (f, p) => { forbrug = laegSammen(forbrug, f); prisUsd += p; },
    });
    // Rammes tokengrænsen, afleveres det, der er fundet, og der kaldes ikke igen.
    const bruger = bygSoegeBruger(k.plan, k.idag, k.stoej);
    const v = bygSoegeVaerktoejer(g);
    const noter: string[] = [];
    let overGraense = false;
    let indhold: Record<string, unknown>[] = [];
    let raa: unknown;
    try {
      const svar = await spoerg(bruger, v, g, { afleverTrodsGraense: true });
      indhold = svar.indhold; raa = svar.input; overGraense = svar.overGraense;
    } catch (e) {
      if (!(e instanceof Afkortet)) throw e;
      // Afkortet svar: ét nyt forsøg med højst 5 fund. Søgeresultaterne genbruges, så der ikke søges (og betales) igen.
      indhold = e.indhold;
      const genbrug = genbrugeligt(e.indhold);
      const harResultater = genbrug.some((b) => b["type"] === "web_search_tool_result");
      try {
        const s2 = harResultater
          ? await spoerg(bruger, { ...v, tool_choice: { type: "tool", name: AFLEVER_FUND } }, { soegninger: 0, hentninger: 0 }, { afleverTrodsGraense: true, genbrug, opfoelgning: KORT_BESKED })
          : await spoerg(`${bruger}\n\n${KORT_BESKED}`, v, g, { afleverTrodsGraense: true });
        indhold = [...e.indhold, ...s2.indhold]; raa = s2.input; overGraense = s2.overGraense;
        noter.push(`Svaret blev afkortet; andet forsøg med højst ${MAX_FUND_KORT} fund lykkedes`);
      } catch (e2) {
        // Budgetvagten, en afvist nøgle og uventede fejl stopper jobbet som altid.
        if (!(e2 instanceof JobFejl)) throw e2;
        if (e2 instanceof Afkortet) indhold = [...e.indhold, ...e2.indhold];
        const andet = e2 instanceof Afkortet ? kompletteFund(e2.indhold) : [];
        const reddet = andet.length ? andet : kompletteFund(e.indhold);
        // Intet komplet fund: distriktet fejler, og søgningen markeres ikke som udført.
        if (!reddet.length) throw e2 instanceof Afkortet ? new JobFejl("Svaret blev afkortet (max_tokens), også i andet forsøg", false) : e2;
        raa = { fund: reddet };
        noter.push(`Svaret var ufuldstændigt: det blev afkortet to gange, og kun de ${reddet.length} komplette fund er brugt`);
      }
    }
    const r = fundSvarSchema.safeParse(raa);
    if (!r.success) throw new JobFejl("Ugyldigt svar fra agenten", false);

    const links = soegeLinks(indhold);
    // Manglende kildedato: fund, der ellers ville være stærke, får kildesiden hentet én gang (højst 3 pr. distrikt).
    // Datoen bruges kun, når den faktisk står på siden; ellers er den fortsat ukendt.
    const hent = datoKandidater(r.data.fund, links, k.idag);
    if (hent.length) {
      try {
        const d = await spoerg(bygDatoBruger(hent), bygDatoVaerktoejer(hent.length), { soegninger: 0, hentninger: hent.length }, { afleverTrodsGraense: true });
        const datoer = laesDatoer(d.input, d.indhold, hent, k.idag);
        for (const f of r.data.fund) {
          const dato = f.kilde_dato && f.kilde_dato <= k.idag ? undefined : datoer.get(normLink(f.kilde_url) ?? "");
          if (dato) f.kilde_dato = dato;
        }
        noter.push(`Kildedato hentet fra siden for ${datoer.size} af ${hent.length} fund`);
      } catch (e) {
        if (!(e instanceof JobFejl)) throw e;
        noter.push("Kildedatoerne kunne ikke hentes; de står fortsat som ukendt");
      }
    }
    const fund: FundLog[] = [];
    for (const f of r.data.fund) fund.push(await behandlFund(f, links, db, { idag: k.idag, regler: k.regler, gem: !proeve }));
    const nye = fund.filter((f) => f.udfald === "nyt" && f.signal_id).map((f) => f.signal_id as string);
    if (nye.length) {
      const klasser = await db.klasser(nye);
      for (const f of fund) if (f.udfald === "nyt" && f.signal_id) f.klasse = klasser[f.signal_id] ?? null;
    }
    const bemaerkning = [
      ...noter,
      overGraense ? "Tokengrænsen blev ramt: det fundne er afleveret, og prisen kan være højere end vist" : null,
      forbrug.soegninger === 0 ? "Modellen lavede ingen søgning" : null,
      proeve ? "Prøvekørsel: intet er gemt som signal" : null,
    ].filter(Boolean).join(". ") || null;
    await db.gemSoegning(job.id, { fund, taelling: taelFund(fund), bemaerkning, proeve }, forbrug.soegninger > 0 ? k.plan.soegninger.map((s) => ({ omraade_id: s.omraade_id, emne_id: s.emne_id })) : []);
    return ud("faerdig");
  } catch (e) {
    if (e instanceof Stoppet) return ud("stoppet", e.message);
    if (!job) return ud("fejl", "Jobbet kunne ikke startes");
    try {
      if (e instanceof NoegleAfvist) {
        await db.noegleAfvist(job.id);
        return ud("fejl", "API-nøglen afvises");
      }
      const tekst = e instanceof JobFejl ? e.message : "Uventet fejl i søgningen";
      if (!(e instanceof JobFejl)) console.error("[salesbot] uventet fejl i søgning", e instanceof Error ? e.message : String(e));
      const status = await db.fejl(job.id, tekst, e instanceof JobFejl ? e.proevIgen : false);
      return ud(status === "koe" ? "proev_igen" : "fejl", tekst);
    } catch {
      return ud("fejl", "Fejlen kunne ikke gemmes");
    }
  }
}

/** Kører jobbet og prøver én gang til ved en midlertidig fejl (højst 2 forsøg, som de øvrige agenter). */
export async function koerSoegeJobHelt(jobId: string, deps: SoegeDeps): Promise<Pick<JobResultat, "status" | "besked">> {
  let r = await koerSoegeJob(jobId, deps);
  if (r.status === "proev_igen") r = await koerSoegeJob(jobId, deps);
  return { status: r.status === "proev_igen" ? "fejl" : r.status, ...(r.besked ? { besked: r.besked } : {}) };
}
