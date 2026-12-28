import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hentAlle } from "@/lib/hent-alle";
import { antalPrPeriode, type ForlaengelseKunde, type ForlaengelseStatus } from "@/lib/aftale-forlaengelse";
import { bygListe, hentAdgang, hentOmsaetning } from "@/lib/aftale-forlaengelse.server";
import {
  hvorforTekst, koebenhavnDato, kortNavn, maskinerTilKlar, overskrift, planlaegUgensFem, spoergOmTekst, teamSaelgere, tomPlan, udbudskunder, udloebIOrd, ugeNummer, ugeStart, ugensKandidater, ugensMaskiner,
  type TeamSaelger, type UfRaekke, type UgensFemSvar, type UgensKop,
} from "@/lib/ugens-fem";

/**
 * "Ugens fem": serverdel. Udvalget lægges af planlaegUgensFem og gemmes atomisk af SQL ugens_fem_anvend.
 * Rører aldrig kontaktlister eller SalesBot og kalder ingen AI – alle tekster er faste skabeloner.
 */

const db = () => supabaseAdmin as any;

type DbRaekke = {
  id: string; saelger_id: string; company_id: string; uge_start: string; runde: number; position: number;
  klaret_at: string | null; klaret_type: "talt" | "booket" | null; resultat: string | null; opfoelgning_dato: string | null;
  activity_id: string | null; status_foer: Record<string, string | null> | null;
};

const tilUf = (r: DbRaekke): UfRaekke => ({
  id: r.id,
  companyId: r.company_id,
  ugeStart: String(r.uge_start).slice(0, 10),
  runde: r.runde,
  position: r.position,
  klaretDato: r.klaret_at ? koebenhavnDato(new Date(r.klaret_at)) : null,
  klaretType: r.klaret_type,
  opfoelgningDato: r.opfoelgning_dato ? String(r.opfoelgning_dato).slice(0, 10) : null,
});

async function laes(saelgerId: string): Promise<{ version: string; raekker: DbRaekke[] }> {
  const { data, error } = await db().rpc("ugens_fem_laes", { _saelger: saelgerId });
  if (error) throw new Error(error.message);
  return { version: data.version as string, raekker: (data.raekker ?? []) as DbRaekke[] };
}

async function sellerListe(saelgerId: string, today: string) {
  const adgang = await hentAdgang(saelgerId);
  // Kopperne følger sælgerens egne afdelinger, ikke det afdelingsfilter, der er valgt på skærmen.
  return bygListe({ today, saelgerId, afdelingNr: null, tilladteAfdelinger: adgang.afdelinger });
}

/** Offentlige udbudskunder blandt kunderne (kun læsning). De er ikke med i Ugens fem, men bliver på den fulde liste. */
async function hentUdbud(companyIds: string[]): Promise<Set<string>> {
  const konti: { id: string; customer_segment_3: string | null }[] = [];
  for (let i = 0; i < companyIds.length; i += 200) {
    const { data, error } = await db().from("companies").select("id, customer_segment_3").in("id", companyIds.slice(i, i + 200));
    if (error) throw new Error(error.message);
    konti.push(...((data ?? []) as typeof konti));
  }
  return udbudskunder(konti);
}

/** Sælgerens kopper. Med gem lægges og gemmes udvalget; uden gem ændres intet ("Se som"). */
export async function ugensFemFor(saelgerId: string, v: { gem: boolean; nyRunde?: boolean }): Promise<UgensFemSvar> {
  const today = koebenhavnDato(new Date());
  const liste = await sellerListe(saelgerId, today);
  const kandidater = ugensKandidater(liste.kunder, await hentUdbud(ugensKandidater(liste.kunder).map((k) => k.companyId)));
  const koe = kandidater.map((k) => k.companyId);

  let udvalg = planlaegUgensFem({ raekker: [], koe, today });
  let raekker: DbRaekke[] = [];
  let eksempel = false;
  let nyRunde = v.gem && !!v.nyRunde;
  for (let forsoeg = 0; ; forsoeg++) {
    const l = await laes(saelgerId);
    raekker = l.raekker;
    udvalg = planlaegUgensFem({ raekker: raekker.map(tilUf), koe, today, nyRunde });
    if (tomPlan(udvalg.plan)) break;
    if (!v.gem) {
      eksempel = true;
      break;
    }
    if (forsoeg >= 4) throw new Error("Ugens fem kunne ikke gemmes. Prøv igen.");
    const { data: ok, error } = await db().rpc("ugens_fem_anvend", { _saelger: saelgerId, _forventet: l.version, _plan: udvalg.plan });
    // En anden fane kan være kommet først: unikke nøgler afviser dubletter, og planen lægges igen.
    if (error && !/duplicate key|unique/i.test(error.message)) throw new Error(error.message);
    if (ok === true) nyRunde = false;
  }

  const kunde = new Map<string, ForlaengelseKunde>(liste.kunder.map((k) => [k.companyId, k]));
  const mangler = udvalg.kopper.map((k) => k.companyId).filter((id) => !kunde.has(id));
  const ekstra = new Map<string, { navn: string; by: string | null; omsaetning: number }>();
  if (mangler.length) {
    const [{ data: c, error }, oms] = await Promise.all([db().from("companies").select("id, name, city").in("id", mangler), hentOmsaetning(mangler, saelgerId)]);
    if (error) throw new Error(error.message);
    for (const x of (c ?? []) as { id: string; name: string; city: string | null }[]) ekstra.set(x.id, { navn: x.name, by: x.city, omsaetning: oms.get(x.id) ?? 0 });
  }

  const tekstData: { omsaetning: number; tidligste: string; klaret: boolean }[] = [];
  const kopper: UgensKop[] = udvalg.kopper.map((r) => {
    const k = kunde.get(r.companyId);
    const e = ekstra.get(r.companyId);
    const maskiner = k ? ugensMaskiner(k) : [];
    const navn = k?.navn ?? e?.navn ?? "Ukendt kunde";
    const omsaetning = k?.omsaetning ?? e?.omsaetning ?? 0;
    const tidligste = maskiner[0]?.binding ?? null;
    tekstData.push({ omsaetning, tidligste: tidligste ?? today, klaret: !!r.klaretDato });
    return {
      id: r.id,
      companyId: r.companyId,
      navn,
      kort: kortNavn(navn),
      by: k?.by ?? e?.by ?? null,
      omsaetning,
      klaret: r.klaretType,
      kanFortrydes: r.klaretDato === today && !r.id.startsWith("ny:"),
      hvorfor: tidligste ? hvorforTekst({ omsaetning, tidligste, maskiner }, today) : null,
      spoerg: maskiner.length ? spoergOmTekst({ maskiner }) : null,
    };
  });

  const uge = ugeStart(today);
  return {
    today,
    ugeNr: ugeNummer(today),
    runde: udvalg.runde,
    overskrift: overskrift({ runde: udvalg.runde, kopper: tekstData, today, flereIKoe: udvalg.koe.length > 0 }),
    kopper,
    klaretIUge: raekker.filter((r) => String(r.uge_start).slice(0, 10) === uge && r.klaret_at).length,
    flereIKoe: udvalg.koe.length > 0,
    naeste: udvalg.koe.slice(0, 5).flatMap((id) => {
      const k = kunde.get(id);
      if (!k) return [];
      const m = ugensMaskiner(k);
      const tidligste = m[0]?.binding ?? k.tidligste;
      return [{ companyId: id, navn: k.navn, by: k.by, maskiner: m.length, udloeb: udloebIOrd(tidligste, today), udloebet: tidligste < today, omsaetning: k.omsaetning }];
    }),
    listeAntal: liste.kunder.length,
    perioder: antalPrPeriode(liste.kunder),
    eksempel,
  };
}

async function egenAabenRaekke(userId: string, rowId: string): Promise<DbRaekke> {
  const { data, error } = await db().from("forlaengelse_ugens_fem").select("*").eq("id", rowId).maybeSingle();
  if (error) throw new Error(error.message);
  const r = data as DbRaekke | null;
  // Kun sælgeren selv kan ændre sine kopper – også når en admin "ser som" sælgeren.
  if (!r || r.saelger_id !== userId) throw new Error("Du kan kun ændre dine egne kunder i Ugens fem.");
  return r;
}

async function kundensMaskiner(userId: string, companyId: string) {
  const liste = await sellerListe(userId, koebenhavnDato(new Date()));
  const k = liste.kunder.find((x) => x.companyId === companyId);
  if (!k || (await hentUdbud([companyId])).has(companyId)) throw new Error("Kunden opfylder ikke længere reglerne for Ugens fem. Genindlæs siden.");
  return ugensMaskiner(k);
}

/**
 * Klarer en kop i ét kald. SQL ugens_fem_klar gemmer aktiviteten, status på maskinerne og koppen i én transaktion:
 * enten gemmes det hele, eller også gemmes intet. Rækken låses, så dobbeltklik og to faner højst giver én aktivitet.
 * Returnerer aktivitetens id.
 */
export async function ugensFemKlar(v: {
  userId: string; rowId: string; type: "talt" | "booket"; note: string | null;
  resultat: ForlaengelseStatus | null; opfoelgning: string | null; afdelingNr: number | null;
}): Promise<string> {
  const r = await egenAabenRaekke(v.userId, v.rowId);
  if (r.klaret_at) throw new Error("Kunden er allerede klaret.");
  if (v.type === "booket" && (!v.opfoelgning || v.opfoelgning < koebenhavnDato(new Date()))) {
    throw new Error("Vælg en opfølgningsdato, der ligger i dag eller senere.");
  }
  // Maskinerne kommer fra sælgerens egen liste, så adgangen er tjekket pr. maskine.
  const maskiner = maskinerTilKlar(await kundensMaskiner(v.userId, r.company_id), v.type);
  const { data, error } = await db().rpc("ugens_fem_klar", {
    _saelger: v.userId,
    _raekke: r.id,
    _type: v.type,
    _note: v.note,
    _resultat: v.type === "talt" ? v.resultat : null,
    _opfoelgning: v.type === "booket" ? v.opfoelgning : null,
    _afdeling: v.afdelingNr,
    _maskiner: maskiner,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

/** Fortryd samme dag: koppen tømmes og status sættes tilbage i én transaktion. Noten (aktiviteten) bliver på kunden. */
export async function ugensFemFortryd(v: { userId: string; rowId: string }) {
  const r = await egenAabenRaekke(v.userId, v.rowId);
  const today = koebenhavnDato(new Date());
  if (!r.klaret_at || koebenhavnDato(new Date(r.klaret_at)) !== today) throw new Error("Fortryd kan kun bruges samme dag.");
  const { raekker } = await laes(v.userId);
  const uge = ugeStart(today);
  const runde = raekker.filter((x) => String(x.uge_start).slice(0, 10) === uge).reduce((m, x) => Math.max(m, x.runde), 1);
  if (String(r.uge_start).slice(0, 10) !== uge || r.runde !== runde) throw new Error("Kunden er ikke længere i de aktuelle kopper.");
  const { error } = await db().rpc("ugens_fem_fortryd", { _saelger: v.userId, _raekke: r.id });
  if (error) throw new Error(error.message);
}

/* ───────── Teamoversigt (admin og support) ───────── */

/** Ugens kunder pr. aktiv sælger, uden den interne sælgerkonto. Læser kun det gemte – opretter aldrig et udvalg. */
export async function ugensFemTeam(v: { afdelingNr: number | null; tilladteAfdelinger: number[] | null }): Promise<{ ugeNr: number; saelgere: TeamSaelger[] }> {
  const today = koebenhavnDato(new Date());
  const uge = ugeStart(today);
  const [{ data: roller, error: rErr }, { data: afd, error: aErr }] = await Promise.all([
    db().from("user_roles").select("user_id").eq("role", "saelger"),
    db().from("user_afdeling_access").select("user_id, afdeling_nr"),
  ]);
  if (rErr) throw new Error(rErr.message);
  if (aErr) throw new Error(aErr.message);
  const afdFor = new Map<string, number[]>();
  for (const a of (afd ?? []) as { user_id: string; afdeling_nr: number }[]) afdFor.set(a.user_id, [...(afdFor.get(a.user_id) ?? []), a.afdeling_nr]);
  const ids = ((roller ?? []) as { user_id: string }[]).map((x) => x.user_id).filter((id) => {
    const mine = afdFor.get(id) ?? [];
    if (v.afdelingNr != null && !mine.includes(v.afdelingNr)) return false;
    return !v.tilladteAfdelinger || mine.some((n) => v.tilladteAfdelinger!.includes(n));
  });
  if (!ids.length) return { ugeNr: ugeNummer(today), saelgere: [] };
  const { data: profiler, error: pErr } = await db().from("profiles")
    .select("id, full_name, is_active, salesperson_no").in("id", ids).order("full_name");
  if (pErr) throw new Error(pErr.message);
  const aktive = teamSaelgere((profiler ?? []) as { id: string; full_name: string; is_active: boolean; salesperson_no: string | null }[]);
  if (!aktive.length) return { ugeNr: ugeNummer(today), saelgere: [] };

  const raekker = await hentAlle<DbRaekke>((fra, til) =>
    db().from("forlaengelse_ugens_fem").select("*").in("saelger_id", aktive.map((p) => p.id)).or(`uge_start.eq.${uge},klaret_at.is.null`).order("id").range(fra, til),
  );
  const cIds = [...new Set(raekker.map((r) => r.company_id))];
  const aIds = raekker.map((r) => r.activity_id).filter((x): x is string => !!x);
  const navne = new Map<string, { navn: string; by: string | null }>();
  const noter = new Map<string, string | null>();
  for (let i = 0; i < cIds.length; i += 200) {
    const { data, error } = await db().from("companies").select("id, name, city").in("id", cIds.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as { id: string; name: string; city: string | null }[]) navne.set(c.id, { navn: c.name, by: c.city });
  }
  for (let i = 0; i < aIds.length; i += 200) {
    const { data, error } = await db().from("activities").select("id, note").in("id", aIds.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const a of (data ?? []) as { id: string; note: string | null }[]) noter.set(a.id, a.note);
  }

  return {
    ugeNr: ugeNummer(today),
    saelgere: aktive.map((p) => {
      const mine = raekker.filter((r) => r.saelger_id === p.id).sort((a, b) => a.runde - b.runde || a.position - b.position);
      const ugens = mine.filter((r) => String(r.uge_start).slice(0, 10) === uge);
      const runde = ugens.reduce((m, r) => Math.max(m, r.runde), 1);
      const aeldreAabne = mine.filter((r) => String(r.uge_start).slice(0, 10) !== uge && !r.klaret_at);
      const aktuelle = [...ugens.filter((r) => r.runde === runde), ...aeldreAabne].slice(0, 5);
      return {
        id: p.id,
        navn: p.full_name,
        kopper: aktuelle.map((r) => !!r.klaret_at),
        klaretIUge: ugens.filter((r) => r.klaret_at).length,
        aabne: mine.filter((r) => !r.klaret_at).length,
        kunder: [...ugens, ...aeldreAabne].map((r) => ({
          id: r.id,
          companyId: r.company_id,
          navn: navne.get(r.company_id)?.navn ?? "Ukendt kunde",
          by: navne.get(r.company_id)?.by ?? null,
          klaret: r.klaret_type,
          resultat: r.resultat,
          note: r.activity_id ? (noter.get(r.activity_id) ?? null) : null,
          opfoelgning: r.opfoelgning_dato ? String(r.opfoelgning_dato).slice(0, 10) : null,
        })),
      };
    }),
  };
}
