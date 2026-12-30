import { fastFrafald, relevans, type Afvisning, type Brancheregel, type Kandidat } from "./emner";
import { Afkortet, JobFejl, lavSpoerg, NoegleAfvist, Stoppet, type Job, type JobResultat, type MotorDb, type MotorDeps } from "./motor.server";
import { laegSammen, TOMT_FORBRUG, type Modelpris } from "./pris";
import { bygSystem } from "./prompt";
import { kildeAnsatte } from "./oplagte";
import { signalStyrke, STED_TYPER, type Signal } from "./signaler";
import {
  AFLEVER_FUND, afvisteDomaener, BY_SPAERREDE, byNorm, bygDatoBruger, bygDatoVaerktoejer, bygSoegeBruger, bygSoegeVaerktoejer, datoKandidater, erBedreKilde, findDublet, firmaKerne, fundSvarSchema,
  fundTidspunkt, fundTilUdkast, genbrugeligt, kildeDatoer, kompletteFund, KORT_BESKED, kunTilfoejelser, laesDatoer, laesStatus, MAX_FUND_KORT, navneStamme, normLink, samlKilder, soegeLinks, taelFund, vaelgMatch,
  type FundLog, type MatchKandidat, type Plan, type RaaFund, type SignalUdkast,
} from "./soegning";
import type { Agent, Profil } from "./typer";
import { vaelgKonto, type KundeKonto } from "./kunder";

/**
 * SalesBot agent 1B – kørslen af ét søgejob (ét distrikt). Genbruger motorens kald (lavSpoerg) med samme budgetvagt,
 * joblog og prisberegning som agent 2 og 3, og kender kun databasen gennem SoegeDb, så den kan afprøves med mocks.
 * Den kontakter ingen og lægger intet på en liste: fund bliver til signaler, som en administrator godkender.
 */

export type NytNyhedssignal = SignalUdkast & { cvr: string | null; p_nummer: string | null };
type Emnedata = Record<string, unknown>;

/** Det, koblingen af ét fund har brug for. Bruges også, når en administrator afklarer et uklart fund. */
export type KoblingDb = {
  /** Nuværende kundekonti, også når CVR ikke har en P-enhed. Kun administrator/serverens læsning. */
  kundekonti?(cvr: string): Promise<KundeKonto[]>;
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
  opdaterKilde(id: string, f: Pick<Signal, "kilde_url" | "kilde_dato" | "haendelse_dato" | "planlagt" | "tekst"> & { data?: Record<string, unknown> }): Promise<void>;
  /** Virksomhedskortet for CVR-nummeret (kunde, tidligere kunde eller emne), hvis det findes. */
  kort?(cvr: string): Promise<string | null>;
  /** Sletter et signal, som netop er gemt, når et andet job fandt samme hændelse samtidig. */
  sletSignal?(id: string): Promise<void>;
  /** Hvilke af CVR-numrene er nuværende kunder? */
  kundeCvr?(cvr: string[]): Promise<Set<string>>;
  /** Antal ansatte ifølge CVR pr. CVR-nummer (kun læsning). Numre uden registrerede ansatte mangler i svaret. */
  cvrAnsatte?(cvr: string[]): Promise<Map<string, number>>;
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
  klasser(signalIds: string[]): Promise<Record<string, "A" | "B" | "senere">>;
  /** Rotationen mærkes pr. søgeområde (bysøgning) eller pr. kildegruppe (landsdækkende). */
  gemSoegning(jobId: string, resultat: Record<string, unknown>, rotation: ({ omraade_id: string; emne_id: string } | { kildegruppe_id: string; emne_id: string })[]): Promise<void>;
};

type Udfald = Pick<FundLog, "udfald" | "aarsag" | "cvr" | "signal_id"> & { klasse?: "senere" };

/**
 * Et fund med et sikkert CVR-nummer: find adressen, kør filteret fra 1A, fjern dubletter og gem signalet.
 * Nuværende kunder og alt andet, filteret afviser, gemmes ikke – det tælles kun pr. årsag.
 */
export async function koblFund(
  u: SignalUdkast, m: { cvr: string; p: string | null }, db: KoblingDb, o: { idag: string; regler: Brancheregel[]; gem: boolean },
): Promise<Udfald> {
  const frafald = (aarsag: string): Udfald => ({ udfald: "frafald", aarsag, cvr: m.cvr, signal_id: null });
  const ny = { cvr: m.cvr, type: u.type, navn: u.navn, by: (u.data["by"] as string | null) ?? null, data: u.data };
  const som = (cvr: string | null, p: string | null): Signal => ({ ...u, id: "", cvr, p_nummer: p, vurdering: "god", oprettet_at: `${o.idag}T00:00:00Z` });
  /** Samme hændelse fra en anden kilde eller nat er ét signal: kilderne samles. Et fjernet emne kommer ikke igen. */
  const somDublet = async (kendt: Signal): Promise<Udfald> => {
    if (kendt.vurdering === "stoej" || kendt.behandling === "fjernet") return { udfald: "dublet", aarsag: "fjernet_foer", cvr: m.cvr, signal_id: kendt.id };
    if (o.gem) await db.opdaterKilde(kendt.id, samlKilder(kendt, u));
    return { udfald: "dublet", aarsag: "dublet", cvr: m.cvr, signal_id: kendt.id };
  };
  /** Fandt et andet job samme hændelse samtidig, beholdes det ældste signal, og det nye samles ind i det. */
  const samtidig = async (id: string): Promise<Udfald | null> => {
    if (!db.sletSignal) return null;
    const alle = await db.kendteSignaler({ cvr: m.cvr, navn: u.navn });
    const egen = alle.find((x) => x.id === id);
    const anden = findDublet(ny, alle.filter((x) => x.id !== id));
    if (!egen || !anden || anden.oprettet_at > egen.oprettet_at || (anden.oprettet_at === egen.oprettet_at && anden.id > id)) return null;
    const r = await somDublet(anden);
    await db.sletSignal(id);
    return r;
  };
  const gem = async (s: NytNyhedssignal, udfald: "nyt" | "kunde", senere: { klasse?: "senere" }): Promise<Udfald> => {
    if (!o.gem) return { udfald, aarsag: null, cvr: m.cvr, signal_id: null, ...senere };
    const id = await db.gemSignal(s);
    if (!id) return { udfald: "dublet", aarsag: "dublet", cvr: m.cvr, signal_id: null };
    return (await samtidig(id)) ?? { udfald, aarsag: null, cvr: m.cvr, signal_id: id, ...senere };
  };
  const konti = db.kundekonti ? await db.kundekonti(m.cvr) : [];
  if (konti.length) {
    // Nuværende kunder kasseres aldrig: fundet sættes på kundekortet. Et stærkt fund om stedet er en "kunde på vej";
    // alt andet er noget, der holdes øje med. En kunde bliver aldrig et emne og lægges aldrig på en liste.
    const styrke = signalStyrke(som(m.cvr, null), o.idag);
    const konto = vaelgKonto(konti, u.data["by"]);
    if (!konto || konti.some((x) => x.ikke_kontakt)) return frafald("ikke_kontakt");
    const kendt = findDublet(ny, await db.kendteSignaler({ cvr: m.cvr, navn: u.navn }));
    if (kendt) return somDublet(kendt);
    return gem({ ...u, company_id: konto.id, data: { ...u.data, kunde: true }, cvr: m.cvr, p_nummer: null }, STED_TYPER.includes(u.type) && styrke === "staerk" ? "kunde" : "nyt", styrke === "senere" ? { klasse: "senere" } : {});
  }
  let adresser = await db.filter(m.cvr);
  if (!adresser.length && o.gem) {
    // Virksomheden findes ikke i CRM'et endnu: hent dens adresser fra CVR. Kortet oprettes først ved afleveringen.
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
  // Styrken beregnes her i koden. "Senere" = en kommende ændring af stedet, der ligger længere ude end grænsen.
  const styrke = signalStyrke(som(m.cvr, k.p), o.idag);
  const staerkt = styrke === "staerk" || styrke === "senere";
  const senere = styrke === "senere" ? { klasse: "senere" as const } : {};
  // "Under 25 ansatte" kasserer ikke et stærkt signal – medmindre kilden selv oplyser et tal under 25.
  const r = relevans({ ...k, distrikt_id: distrikt }, o.regler, await db.afvisninger(m.cvr), { idag: o.idag, harSignal: true, staerkt, kildeAnsatte: kildeAnsatte([u]) });
  // Nuværende og tidligere kunder kasseres ikke: fundet sættes på kortet og holdes der øje med.
  const kunde = !r.relevant && r.aarsag === "kunde";
  // (Kender databasen ikke feltet 'tidligere', gælder dens årsag uændret.)
  if (!r.relevant && !kunde && !(r.aarsag === "tidligere_kunde" && k.tidligere === true)) return frafald(r.aarsag);
  const dublet = findDublet(ny, await db.kendteSignaler({ cvr: m.cvr, navn: u.navn }));
  if (dublet) return somDublet(dublet);
  const kortId = o.gem && db.kort ? await db.kort(m.cvr) : null;
  return gem({ ...u, company_id: kortId, data: kunde ? { ...u.data, kunde: true } : u.data, cvr: m.cvr, p_nummer: k.p }, kunde && staerkt && styrke === "staerk" && STED_TYPER.includes(u.type) ? "kunde" : "nyt", senere);
}

/**
 * Kandidaterne fra CRM og P-enheder, suppleret med CVR, når navnet ikke er entydigt – og mærket med, hvem der er
 * nuværende kunde, så kunden kan vælges, når flere er mulige.
 */
export async function findMatch(
  /** bekraeftet = kontrollanten har læst det fulde navn i kilden; først da må en kobling på navnestammen bruges. */
  f: { virksomhed: string | null; by: string | null; ny_by?: string | null; adresse?: string | null; ny_postnr?: string | null; bekraeftet?: boolean },
  db: Pick<SoegeDb, "kandidater" | "cvrOpslag"> & Pick<KoblingDb, "kundeCvr" | "cvrAnsatte">,
): Promise<ReturnType<typeof vaelgMatch>> {
  let kandidater = await db.kandidater(firmaKerne(f.virksomhed));
  // "Alm. Brand Group": hold også navnestammen op mod kundelisten, så koncernens kunde kan findes.
  const stamme = f.bekraeftet ? navneStamme(firmaKerne(f.virksomhed)) : null;
  if (stamme) kandidater = [...kandidater, ...(await db.kandidater(stamme))];
  let m = vaelgMatch(f, kandidater);
  if (m.slags !== "uklar") return m;
  kandidater = [...kandidater, ...(await db.cvrOpslag(f.virksomhed ?? "", f.by))];
  if (db.kundeCvr) {
    const cvr = [...new Set(kandidater.map((k) => k.cvr).filter((c): c is string => !!c))];
    const kunder = cvr.length ? await db.kundeCvr(cvr) : new Set<string>();
    kandidater = kandidater.map((k) => (k.cvr && kunder.has(k.cvr) ? { ...k, kunde: true } : k));
  }
  m = vaelgMatch(f, kandidater);
  if (m.slags !== "uklar" || !db.cvrAnsatte) return m;
  // Stadig flere mulige: slå ansattetallene op i CVR, så selskabet med medarbejderne kan vælges – før hjemmesiden prøves.
  const kerne = firmaKerne(f.virksomhed);
  const naere = [...new Set(kandidater.filter((k) => k.cvr && kunTilfoejelser(firmaKerne(k.navn), kerne)).map((k) => k.cvr as string))].slice(0, 12);
  if (naere.length < 2) return m;
  const ansatte = await db.cvrAnsatte(naere);
  return vaelgMatch(f, kandidater.map((k) => (k.cvr && naere.includes(k.cvr) ? { ...k, ansatte: ansatte.get(k.cvr) ?? null } : k)));
}

/** Ét fund fra modellen: kontrol af link og værdi, kobling til én virksomhed, og ellers "Skal afklares". Gætter aldrig. */
export async function behandlFund(
  f: RaaFund, links: ReadonlySet<string>, db: SoegeDb, o: { idag: string; regler: Brancheregel[]; gem: boolean; datoer?: ReadonlyMap<string, string> },
): Promise<FundLog> {
  const basis: FundLog = {
    navn: f.virksomhed, by: f.by, type: f.type, tekst: f.tekst, kilde_url: f.kilde_url, kilde_dato: null, haendelse_dato: f.haendelse_dato,
    udfald: "frafald", aarsag: null, cvr: null, klasse: null, signal_id: null,
  };
  const t = fundTilUdkast(f, links, o.idag, o.datoer);
  if ("kasseret" in t) return { ...basis, kilde_url: t.kasseret === "opdigtet_link" ? null : basis.kilde_url, aarsag: t.kasseret };
  const u = t.udkast;
  // Kun den dato, koden selv har bekræftet, er kildens dato.
  basis.kilde_dato = u.kilde_dato;
  if (u.data["dato_ubekraeftet"]) basis.dato_ubekraeftet = true;
  basis.tidspunkt = fundTidspunkt(u);
  // Distriktet findes ud fra den nye adresse, hvis kilden nævner den – ellers den nuværende (ved koblingen).
  const nyBy = (u.data["ny_by"] as string | null) ?? null;
  if (u.data["ny_postnr"] || nyBy) {
    const d = await db.distrikt((u.data["ny_postnr"] as string | null) ?? null, nyBy);
    if (d) u.data = { ...u.data, distrikt_id: d.distrikt_id, distrikt_navn: d.distrikt_navn };
  }
  const m = await findMatch({ virksomhed: u.navn, by: f.by, ny_by: nyBy, adresse: f.adresse, ny_postnr: (u.data["ny_postnr"] as string | null) ?? null }, db);
  if (m.slags === "kunde") {
    // En kunde uden CVR-nummer: et stærkt fund om stedet gemmes på kundekortet som "kunde på vej"; ellers kasseres det.
    const styrke = signalStyrke({ ...u, id: "", cvr: null, p_nummer: null, vurdering: "god", oprettet_at: `${o.idag}T00:00:00Z` }, o.idag);
    if (!m.company_id) return { ...basis, aarsag: "kunde" };
    const senere = styrke === "senere" ? { klasse: "senere" as const } : {};
    const kendt = findDublet({ cvr: null, type: u.type, navn: u.navn, by: f.by, data: u.data }, await db.kendteSignaler({ cvr: null, navn: u.navn }));
    if (kendt) return { ...basis, udfald: "dublet", aarsag: kendt.vurdering === "stoej" || kendt.behandling === "fjernet" ? "fjernet_foer" : "dublet", signal_id: kendt.id };
    const udfald = STED_TYPER.includes(u.type) && styrke === "staerk" ? ("kunde" as const) : ("nyt" as const);
    if (!o.gem) return { ...basis, udfald, ...senere };
    const id = await db.gemSignal({ ...u, company_id: m.company_id, data: { ...u.data, kunde: true }, cvr: null, p_nummer: null });
    return id ? { ...basis, udfald, signal_id: id, ...senere } : { ...basis, udfald: "dublet", aarsag: "dublet" };
  }
  if (m.slags === "sikker") return { ...basis, ...(await koblFund(m.grund ? { ...u, data: { ...u.data, valgt: m.grund } } : u, m, db, o)) };
  // Tvivl: fundet gemmes uden virksomhed. Botten prøver selv at finde CVR-nummeret de næste nætter (loes.server.ts);
  // først efter 3 nætter uden held vises det for en administrator.
  const kendt = findDublet({ cvr: null, type: u.type, navn: u.navn, by: f.by, data: u.data }, await db.kendteSignaler({ cvr: null, navn: u.navn }));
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
    // Landsdækkende søgning: kun kildegruppens domæner. Bysøgning: uden siderne med automatiske adresseskift.
    let tilladte = k.plan.tilladte?.length ? [...k.plan.tilladte] : null;
    let spaerrede = tilladte ? null : [...(k.plan.spaerrede ?? BY_SPAERREDE)];
    let v = bygSoegeVaerktoejer({ ...g, tilladte, spaerrede });
    const noter: string[] = [];
    const afvist: string[] = [];
    /**
     * Første kald. Afviser API'et et domæne, tages det ud, og der prøves igen med de øvrige (højst 3 gange); det står
     * i loggen. Andre job berøres ikke, fordi hver kildegruppe er sit eget job.
     */
    const foersteKald = async () => {
      for (let forsoeg = 0; ; forsoeg++) {
        try {
          return await spoerg(bruger, v, g, { afleverTrodsGraense: true });
        } catch (e) {
          const sendt = tilladte ?? spaerrede ?? [];
          const ramt = e instanceof JobFejl && !(e instanceof Afkortet) && /^API-fejl 400/.test(e.message) ? afvisteDomaener(e.message, sendt) : [];
          if (!ramt.length || forsoeg >= 3) throw e;
          afvist.push(...ramt);
          if (tilladte) {
            tilladte = tilladte.filter((d) => !ramt.includes(d));
            if (!tilladte.length) throw new JobFejl(`API'et afviste alle kildegruppens domæner (${afvist.join(", ")})`, false);
          } else spaerrede = (spaerrede ?? []).filter((d) => !ramt.includes(d));
          v = bygSoegeVaerktoejer({ ...g, tilladte, spaerrede });
        }
      }
    };
    let overGraense = false;
    let indhold: Record<string, unknown>[] = [];
    let raa: unknown;
    try {
      const svar = await foersteKald();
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

    if (afvist.length) noter.push(`API'et afviste ${afvist.length === 1 ? "domænet" : "domænerne"} ${afvist.join(", ")}; der er søgt uden ${afvist.length === 1 ? "det" : "dem"}`);
    const links = soegeLinks(indhold);
    // Kildens dato: først page_age fra søgeresultatet, dernæst datoen fundet på den hentede side – ellers ukendt.
    // En dato, som kun modellen oplyser, bruges aldrig.
    const datoer = kildeDatoer(indhold, k.idag);
    // Manglende kildedato: fund, der ellers ville være stærke, får kildesiden hentet én gang (højst 3 pr. job).
    const hent = datoKandidater(r.data.fund, links, k.idag, datoer);
    if (hent.length) {
      try {
        const d = await spoerg(bygDatoBruger(hent), bygDatoVaerktoejer(hent.length), { soegninger: 0, hentninger: hent.length }, { afleverTrodsGraense: true });
        const hentede = laesDatoer(d.input, d.indhold, hent, k.idag);
        for (const [n, dato] of hentede) if (!datoer.has(n)) datoer.set(n, dato);
        // Var status uklar, bruges den, den hentede side selv oplyser.
        const status = laesStatus(d.input, d.indhold, hent);
        for (const f of r.data.fund) {
          const st = f.status === "uklart" ? status.get(normLink(f.kilde_url) ?? "") : undefined;
          if (st) f.status = st;
        }
        noter.push(`Kildesiden hentet for ${hent.length} fund: dato fundet for ${hentede.size}, status afklaret for ${status.size}`);
      } catch (e) {
        if (!(e instanceof JobFejl)) throw e;
        noter.push("Kildedatoerne kunne ikke hentes; de står fortsat som ukendt");
      }
    }
    const fund: FundLog[] = [];
    for (const f of r.data.fund) fund.push(await behandlFund(f, links, db, { idag: k.idag, regler: k.regler, gem: !proeve, datoer }));
    const nye = fund.filter((f) => f.udfald === "nyt" && f.signal_id).map((f) => f.signal_id as string);
    if (nye.length) {
      const klasser = await db.klasser(nye);
      for (const f of fund) if (f.udfald === "nyt" && f.signal_id) f.klasse = klasser[f.signal_id] ?? f.klasse ?? null;
    }
    const rotation: ({ omraade_id: string; emne_id: string } | { kildegruppe_id: string; emne_id: string })[] = [];
    for (const x of k.plan.soegninger) {
      if (x.kildegruppe_id) rotation.push({ kildegruppe_id: x.kildegruppe_id, emne_id: x.emne_id });
      else if (x.omraade_id) rotation.push({ omraade_id: x.omraade_id, emne_id: x.emne_id });
    }
    const bemaerkning = [
      ...noter,
      overGraense ? "Tokengrænsen blev ramt: det fundne er afleveret, og prisen kan være højere end vist" : null,
      forbrug.soegninger === 0 ? "Modellen lavede ingen søgning" : null,
      proeve ? "Prøvekørsel: intet er gemt som signal" : null,
    ].filter(Boolean).join(". ") || null;
    await db.gemSoegning(job.id, { fund, taelling: taelFund(fund), bemaerkning, proeve }, forbrug.soegninger > 0 ? rotation : []);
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
