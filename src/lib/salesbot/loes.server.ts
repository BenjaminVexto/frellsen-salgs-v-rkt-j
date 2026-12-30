import type { Brancheregel } from "./emner";
import { JobFejl, lavSpoerg, NoegleAfvist, Stoppet, type Job, type JobResultat, type MotorDeps, type Spoerg } from "./motor.server";
import { laegSammen, reservation, TOMT_FORBRUG, type Modelpris } from "./pris";
import { bygSystem } from "./prompt";
import { maanederFoer, tidspunktTekst, tjekPlan, type Signal } from "./signaler";
import { erKontrolleret } from "./kontrol";
import { findMatch, koblFund, type KoblingDb, type SoegeDb } from "./soeg-motor.server";
import {
  bygBekraeftBruger, bygBekraeftVaerktoejer, bygIdBruger, bygIdVaerktoejer, findDublet, ID_GRAENSE, laesBekraeftSvar, laesCvrSvar, loesStatus, MAX_BEKRAEFT, MAX_ID_FUND, MAX_ID_NAETTER,
  navnPasser, nytForsoeg, samlKilder, taelFund, type AndenKilde, type SignalUdkast,
} from "./soegning";

/**
 * SalesBot løser selv de fund, den ikke kunne koble sikkert: den finder CVR-nummeret på virksomhedens egen hjemmeside,
 * samler dubletter og bekræfter gamle planer – uden en administrator. Kører som ét job efter nattens søgning (eller fra
 * knappen "Behandl kendte fund igen") gennem samme budgetvagt, joblog og prisberegning som resten af SalesBot.
 * Den kontakter ingen og lægger intet på en liste.
 */

export type LoesUdfald = "loest" | "kunde" | "venter" | "kunne_ikke" | "frafald" | "samlet" | "bekraeftet" | "aendret" | "ubekraeftet";
export type LoesLog = { signal_id: string; navn: string; udfald: LoesUdfald; note: string; cvr: string | null };

export type SignalRettelse = Partial<Pick<Signal, "cvr" | "p_nummer" | "company_id" | "haendelse_dato" | "navn" | "tekst" | "planlagt" | "kilde_dato">> & { data?: Record<string, unknown>; behandling?: "fjernet"; behandlet_at?: string };
export type LoesDb = SoegeDb & {
  /** Nyhedsfund uden virksomhed, som ingen har taget stilling til – ældste først. */
  uloeste(): Promise<Signal[]>;
  /** Alle nyhedsfund, som ingen har taget stilling til. */
  aktive(): Promise<Signal[]>;
  /** Virksomhedens navn i CVR – eller null, når nummeret ikke findes. */
  cvrNavn(cvr: string): Promise<string | null>;
  opdaterSignal(id: string, r: SignalRettelse): Promise<void>;
  handlMaaneder(): Promise<number>;
};

const renData = (d: Record<string, unknown> | null | undefined): Record<string, unknown> => {
  const { forslag: _f, loes: _l, valgt: _v, ...rest } = d ?? {};
  return rest;
};

/**
 * Ét uløst fund: først de sikre regler (vaelgMatch), dernæst – hvis der er råd i nat – CVR-nummeret fra virksomhedens
 * egen hjemmeside. Nummeret godtages kun, når det står i den hentede tekst, er gyldigt og findes i CVR med et navn, der
 * passer. Ellers prøves igen næste nat; efter 3 nætter går fundet til administrator.
 */
export async function loesSignal(
  s: Signal, db: LoesDb, o: { idag: string; regler: Brancheregel[]; identificer: ((s: Signal) => Promise<string | null>) | null },
): Promise<LoesLog> {
  const navn = s.navn ?? "";
  const log = (udfald: LoesUdfald, note: string, cvr: string | null = null): LoesLog => ({ signal_id: s.id, navn, udfald, note, cvr });
  const d = s.data ?? {};
  let m = await findMatch({ virksomhed: navn, by: (d["by"] as string | null) ?? null, ny_by: (d["ny_by"] as string | null) ?? null, adresse: (d["adresse"] as string | null) ?? null, ny_postnr: (d["ny_postnr"] as string | null) ?? null, bekraeftet: erKontrolleret(s) }, db);
  let note = "navnet er ikke entydigt, og hjemmesiden er ikke søgt endnu";
  if (m.slags === "uklar" && o.identificer) {
    const cvr = await o.identificer(s);
    const cvrNavn = cvr ? await db.cvrNavn(cvr) : null;
    if (cvr && cvrNavn && navnPasser(navn, cvrNavn)) m = { slags: "sikker", cvr, p: null, navn: cvrNavn, grund: "CVR-nummeret står på virksomhedens egen hjemmeside" };
    else note = !cvr ? "fandt ikke et CVR-nummer på virksomhedens egen hjemmeside" : !cvrNavn ? `CVR-nummer ${cvr} fra hjemmesiden findes ikke i CVR` : `CVR-nummer ${cvr} fra hjemmesiden tilhører ${cvrNavn}, som ikke passer med navnet`;
  }
  if (m.slags === "uklar" || (m.slags === "kunde" && !m.company_id)) {
    // En nat tæller kun, når botten faktisk har prøvet hjemmesiden.
    const l = o.identificer ? nytForsoeg(d, o.idag, note) : loesStatus(d);
    await db.opdaterSignal(s.id, { data: { ...d, ...(m.slags === "uklar" ? { forslag: m.forslag } : {}), loes: l } });
    return log(l.naetter >= MAX_ID_NAETTER ? "kunne_ikke" : "venter", note);
  }
  if (m.slags === "kunde") {
    await db.opdaterSignal(s.id, { company_id: m.company_id, data: { ...renData(d), kunde: true, valgt: "nuværende kunde med samme navn og by" } });
    return log("kunde", "sat på kundekortet");
  }
  const cvr = m.cvr;
  const u: SignalUdkast = {
    company_id: null, navn, type: s.type, haendelse_dato: s.haendelse_dato, planlagt: s.planlagt, kilde: "nyhed", kilde_url: s.kilde_url, kilde_dato: s.kilde_dato, tekst: s.tekst,
    // Kort, hvorfor netop dette selskab blev valgt – gemmes på signalet.
    data: { ...renData(d), ...(m.grund ? { valgt: m.grund } : {}) },
  };
  // Koblingen er den samme som for et nyt fund – men i stedet for at gemme et nyt signal rettes det eksisterende.
  const { sletSignal: _slet, ...uden } = db;
  const proxy: KoblingDb = {
    ...uden,
    kendteSignaler: async (q) => (await db.kendteSignaler(q)).filter((x) => x.id !== s.id),
    gemSignal: async (n) => {
      await db.opdaterSignal(s.id, { cvr: n.cvr, p_nummer: n.p_nummer, company_id: n.company_id ?? null, data: n.data });
      return s.id;
    },
  };
  const r = await koblFund(u, { cvr, p: m.p }, proxy, { idag: o.idag, regler: o.regler, gem: true });
  const nu = new Date().toISOString();
  if (r.udfald === "dublet") {
    // Samme hændelse findes allerede på virksomheden: kilden er samlet ind dér, og dette fund udgår.
    if (r.aarsag === "fjernet_foer" || !db.sletSignal) await db.opdaterSignal(s.id, { cvr, behandling: "fjernet", behandlet_at: nu, data: { ...renData(d), frafald: r.aarsag ?? "dublet" } });
    else await db.sletSignal(s.id);
    return log("samlet", r.aarsag === "fjernet_foer" ? "samme hændelse er fjernet tidligere" : "samlet med et kendt fund om samme hændelse", cvr);
  }
  if (r.udfald === "frafald") {
    await db.opdaterSignal(s.id, { cvr, behandling: "fjernet", behandlet_at: nu, data: { ...u.data, frafald: r.aarsag ?? "frafald" } });
    return log("frafald", r.aarsag ?? "frafald", cvr);
  }
  return log(r.udfald === "kunde" ? "kunde" : "loest", `${r.udfald === "kunde" ? "nuværende kunde – sat på kundekortet" : "virksomheden er fundet"}${m.grund ? `: ${m.grund}` : ""}`, cvr);
}

/** Dubletter blandt de fund, ingen har taget stilling til: det ældste beholdes, og de øvrige samles ind i det. */
export function findSamlinger(signaler: Signal[]): { behold: Signal; slet: Signal }[] {
  const beholdt: Signal[] = [];
  const ud: { behold: Signal; slet: Signal }[] = [];
  for (const s of [...signaler].sort((a, b) => a.oprettet_at.localeCompare(b.oprettet_at) || a.id.localeCompare(b.id))) {
    if (s.kilde !== "nyhed" || s.vurdering !== "god" || s.behandling) continue;
    const kendt = findDublet({ cvr: s.cvr, type: s.type, navn: s.navn ?? "", by: (s.data?.["by"] as string | null) ?? null, data: s.data ?? null }, beholdt);
    if (kendt) ud.push({ behold: kendt, slet: s });
    else beholdt.push(s);
  }
  return ud;
}

/** Fund, der nu er inden for grænsen, men hvis kilde er over 6 måneder gammel: planen bekræftes med én søgning. */
export function skalBekraeftes(signaler: Signal[], idag: string, mdr: number): Signal[] {
  return signaler.filter((s) => !!s.cvr && !s.behandling && !s.data?.["plan_tjekket"] && !!s.kilde_dato && s.kilde_dato < maanederFoer(idag, 6) && tjekPlan(s, idag, mdr)).slice(0, MAX_BEKRAEFT);
}

/** Det højeste, behandlingen kan koste: op til 5 opslag på hjemmesider og 3 bekræftelser af planer. */
export function loesHoejstPris(i: { uloeste: number; bekraeft: number }, agent: { max_tokens: number }, pris: Modelpris): number {
  const id = reservation({ promptTegn: 4000, maxTokens: agent.max_tokens, maxSoegninger: ID_GRAENSE.soegninger, maxHentninger: ID_GRAENSE.hentninger }, pris);
  const bekraeft = reservation({ promptTegn: 4000, maxTokens: agent.max_tokens, maxSoegninger: 1, maxHentninger: 0 }, pris);
  return Math.round((Math.min(MAX_ID_FUND, i.uloeste) * id + Math.min(MAX_BEKRAEFT, i.bekraeft) * bekraeft) * 10000) / 10000;
}
/**
 * Hvilke uløste fund må botten prøve hjemmesiden for nu? Ikke dem, der er opgivet – og om natten heller ikke dem, der
 * allerede er prøvet i dag. Knappen "Behandl kendte fund igen" (igenIdag) prøver med det samme; et ekstra forsøg samme
 * dag tæller ikke som en ny nat.
 */
export const kanIdentificeres = (s: Signal, idag: string, igenIdag = false): boolean => {
  const l = loesStatus(s.data);
  return (igenIdag || l.sidst !== idag) && l.naetter < MAX_ID_NAETTER;
};

export type LoesDeps = Pick<MotorDeps, "fetch" | "apiKey" | "vent"> & { db: LoesDb; /** Kørslen er bestilt med knappen: prøv også fund, der er prøvet i dag. */ igenIdag?: boolean };

/** Kører ét job. Kaster aldrig. Stopper budgetvagten undervejs, beholdes det, der allerede er løst. */
export async function koerLoesJob(jobId: string, deps: LoesDeps): Promise<JobResultat> {
  const { db } = deps;
  let forbrug = TOMT_FORBRUG;
  let prisUsd = 0;
  const ud = (status: JobResultat["status"], besked?: string): JobResultat => ({ status, forbrug, prisUsd, ...(besked ? { besked } : {}) });
  let job: Job | null = null;
  const loest: LoesLog[] = [];
  try {
    job = await db.claim(jobId);
    if (!job) return ud("sprunget_over");
    const k = await db.hentSoegeKontekst(job);
    if (!k.agent || k.agent.kode !== "1B") throw new JobFejl("Agent 1B findes ikke", false);
    if (!k.profil) throw new JobFejl("Der er ingen aktiv profil", false);
    const spoerg: Spoerg = lavSpoerg({
      deps, jobId: job.id, agent: k.agent, model: k.model, pris: k.pris, system: bygSystem(k.agent, k.profil),
      paaForbrug: (f, p) => { forbrug = laegSammen(forbrug, f); prisUsd += p; },
    });
    let stoppet: string | null = null;
    let brugt = 0;
    const identificer = async (s: Signal): Promise<string | null> => {
      brugt++;
      try {
        const svar = await spoerg(bygIdBruger({ navn: s.navn ?? "", by: (s.data?.["by"] as string | null) ?? null, tekst: s.tekst }), bygIdVaerktoejer(), { ...ID_GRAENSE }, { afleverTrodsGraense: true });
        return laesCvrSvar(svar.input, svar.indhold);
      } catch (e) {
        if (e instanceof JobFejl) return null; // en fejl i ét opslag stopper ikke de andre
        throw e;
      }
    };
    // 1) Find virksomheden bag de uløste fund.
    for (const s of await db.uloeste()) {
      try {
        loest.push(await loesSignal(s, db, { idag: k.idag, regler: k.regler, identificer: !stoppet && brugt < MAX_ID_FUND && kanIdentificeres(s, k.idag, deps.igenIdag === true) ? identificer : null }));
      } catch (e) {
        if (!(e instanceof Stoppet)) throw e;
        stoppet = e.message;
      }
    }
    // 2) Saml samme hændelse fra flere kilder og job til én.
    for (const p of findSamlinger(await db.aktive())) {
      await db.opdaterKilde(p.behold.id, samlKilder(p.behold, p.slet));
      if (db.sletSignal) await db.sletSignal(p.slet.id);
      loest.push({ signal_id: p.slet.id, navn: p.slet.navn ?? "", udfald: "samlet", note: "samme hændelse fra en anden kilde", cvr: p.behold.cvr });
    }
    // 3) Gamle planer, der nu er inden for grænsen: én søgning for at se, om planen holder.
    const mdr = await db.handlMaaneder();
    for (const s of stoppet ? [] : skalBekraeftes(await db.aktive(), k.idag, mdr)) {
      try {
        const svar = await spoerg(bygBekraeftBruger({ navn: s.navn ?? "", by: (s.data?.["by"] as string | null) ?? null, tekst: s.tekst, tidspunkt: tidspunktTekst(s) }, k.idag), bygBekraeftVaerktoejer(), { soegninger: 1, hentninger: 0 }, { afleverTrodsGraense: true });
        const b = laesBekraeftSvar(svar.input, svar.indhold, k.idag);
        const kilder = [...((s.data?.["kilder"] as AndenKilde[] | undefined) ?? []), ...(b.kilde_url ? [{ url: b.kilde_url, dato: b.kilde_dato }] : [])];
        const data: Record<string, unknown> = { ...(s.data ?? {}), plan_tjekket: k.idag, kilder, ...(b.status === "holder" ? { plan_bekraeftet: k.idag } : {}), ...(b.periode ? { periode: b.periode, plan_bekraeftet: k.idag } : {}) };
        await db.opdaterSignal(s.id, { data, ...(b.periode ? { haendelse_dato: null } : {}) });
        loest.push({ signal_id: s.id, navn: s.navn ?? "", udfald: b.status === "holder" ? "bekraeftet" : b.periode ? "aendret" : "ubekraeftet", note: b.status === "holder" ? "en nyere kilde bekræfter planen" : b.periode ? "tidspunktet er ændret" : "planen kunne ikke bekræftes", cvr: s.cvr });
      } catch (e) {
        if (e instanceof Stoppet) { stoppet = e.message; break; }
        if (!(e instanceof JobFejl)) throw e;
      }
    }
    if (stoppet) return ud("stoppet", stoppet);
    await db.gemSoegning(job.id, { fund: [], taelling: taelFund([]), loest, bemaerkning: `${loest.filter((l) => l.udfald === "loest" || l.udfald === "kunde").length} fund løst, ${loest.filter((l) => l.udfald === "samlet").length} samlet, ${loest.filter((l) => l.udfald === "venter").length} prøves igen, ${loest.filter((l) => l.udfald === "kunne_ikke").length} kunne ikke løses` }, []);
    return ud("faerdig");
  } catch (e) {
    if (e instanceof Stoppet) return ud("stoppet", e.message);
    if (!job) return ud("fejl", "Jobbet kunne ikke startes");
    try {
      if (e instanceof NoegleAfvist) {
        await db.noegleAfvist(job.id);
        return ud("fejl", "API-nøglen afvises");
      }
      const tekst = e instanceof JobFejl ? e.message : "Uventet fejl under behandlingen af fundene";
      if (!(e instanceof JobFejl)) console.error("[salesbot] uventet fejl i behandling af fund", e instanceof Error ? e.message : String(e));
      await db.fejl(job.id, tekst, false);
      return ud("fejl", tekst);
    } catch {
      return ud("fejl", "Fejlen kunne ikke gemmes");
    }
  }
}
