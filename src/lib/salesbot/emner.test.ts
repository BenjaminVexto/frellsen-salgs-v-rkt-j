import { describe, expect, it } from "vitest";
import { beskaeftigelse, senesteFlytning, startdato } from "@/lib/cvr-penhed-felter";
import { ansatteTekst, erAfvist, frafaldTekst, godkendResultat, kraevEmneAdgang, regelTraeffer, reklame, relevans, type Brancheregel, type Kandidat } from "./emner";
import { cvrSignaler, emneKlasse, grundTekst, samlEmner, signalStyrke, type CvrKandidat, type Signal } from "./signaler";
import { bygOplagte, modtagerFor, type Beslutning } from "./oplagte";
import { arbejdsdageEfter, erArbejdsdag, fristBesked, fristPlan, paaskedag, type AabentEmne } from "./arbejdsdage";
import { kanTaendes } from "./typer";

const IDAG = "2026-12-28";
const D1 = "d1";
let nr = 0;
const k = (o: Partial<Kandidat> = {}): Kandidat => ({
  p: `p${++nr}`, cvr: `cvr${nr}`, navn: `Firma ${nr}`, adresse: "Vej 1", postnr: "8000", by: "Aarhus", ansatte: 40, praecis: true, interval: "20-49",
  branche: "621000", vbranche: "621000", reklame_p: false, reklame_v: false,
  distrikt_id: D1, distrikt_navn: "Midtjylland", saelger: "s1", saelger_navn: "Sælger Et", saelger_aktiv: true, ringeliste: null, deler_adresse: null, parent_kunde: null, frafald: null, ...o,
});
const regel = (o: Partial<Brancheregel>): Brancheregel => ({ id: `r-${o.vaerdi}`, type: "kode", vaerdi: "55", handling: "fravaelg", maerke: null, aktiv: true, ...o });
const REGLER = [
  regel({ vaerdi: "55" }), regel({ vaerdi: "56" }), regel({ type: "ord", vaerdi: "kaffe" }),
  regel({ vaerdi: "43", handling: "marker", maerke: "Mange ansatte kan være ude af huset" }),
  regel({ vaerdi: "47", handling: "marker", maerke: "Butik, ofte mange deltidsansatte" }),
];
let sn = 0;
const sig = (o: Partial<Signal> = {}): Signal => ({
  id: `s${++sn}`, cvr: "cvr-a", p_nummer: "pa", type: "flytning", haendelse_dato: null, planlagt: null, kilde: "nyhed", kilde_url: "https://avis.dk/a",
  kilde_dato: "2026-12-01", tekst: "Flytter til nyt domicil", data: {}, vurdering: "god", oprettet_at: "2026-12-20T08:00:00Z", ...o,
});

describe("CVR-felter", () => {
  it("startdato er den tidligste start i livsforløbet", () => {
    expect(startdato([{ periode: { gyldigFra: "2017-12-11" } }, { periode: { gyldigFra: "2008-08-28", gyldigTil: "2010-01-01" } }])).toBe("2008-08-28");
    expect(startdato([])).toBeNull();
  });
  it("falsk flytning: samme adresse i en ny periode tæller ikke", () => {
    const samme = [
      { vejnavn: "Sundsholmen", husnummerFra: 39, postnummer: 9400, periode: { gyldigFra: "1987-04-09", gyldigTil: "2018-10-19" } },
      { vejnavn: "Sundsholmen", husnummerFra: 39, postnummer: 9400, periode: { gyldigFra: "2018-10-20", gyldigTil: null } },
    ];
    expect(senesteFlytning(samme)).toBeNull();
  });
  it("reel flytning: vej, husnummer eller postnummer er ændret – og en senere teknisk periode flytter ikke datoen", () => {
    const a = [
      { vejnavn: "Sintrupvej", husnummerFra: 19, postnummer: 8220, periode: { gyldigFra: "2008-08-28" } },
      { vejnavn: "Oktobervej", husnummerFra: 41, postnummer: 8210, periode: { gyldigFra: "2011-05-13" } },
      { vejnavn: "Oktobervej", husnummerFra: 41, postnummer: 8210, periode: { gyldigFra: "2024-04-02" } },
    ];
    expect(senesteFlytning(a)).toBe("2011-05-13");
    expect(senesteFlytning([{ vejnavn: "A", husnummerFra: 20, postnummer: 2605, periode: { gyldigFra: "2017-01-01" } }, { vejnavn: "A", husnummerFra: 21, postnummer: 2605, periode: { gyldigFra: "2026-01-04" } }])).toBe("2026-01-04");
  });
  it("ansatte et år før hentes fra samme serie – aldrig måned mod år", () => {
    const b = beskaeftigelse({
      aarsbeskaeftigelse: [{ aar: 2025, antalAnsatte: 10, intervalKodeAntalAnsatte: "ANTAL_10_19" }],
      erstMaanedsbeskaeftigelse: [
        { aar: 2025, maaned: 9, antalAnsatte: 40, intervalKodeAntalAnsatte: "ANTAL_20_49" },
        { aar: 2026, maaned: 9, antalAnsatte: 62, intervalKodeAntalAnsatte: "ANTAL_50_99" },
      ],
    });
    expect(b).toMatchObject({ ansatte_praecis: 62, ansatte_serie: "maaned", ansatte_foer: 40, ansatte_foer_periode: "2025-09", beskaeftigelse_periode: "2026-09" });
    const udenFoer = beskaeftigelse({ aarsbeskaeftigelse: [{ aar: 2025, antalAnsatte: 10 }], erstMaanedsbeskaeftigelse: [{ aar: 2026, maaned: 9, antalAnsatte: 62 }] });
    expect(udenFoer).toMatchObject({ ansatte_serie: "maaned", ansatte_foer: null, ansatte_foer_periode: null });
  });
  it("findes kun et interval, gemmes intervallet og ikke et præcist tal", () => {
    const b = beskaeftigelse({ aarsbeskaeftigelse: [{ aar: 2024, intervalKodeAntalAnsatte: "ANTAL_20_49" }, { aar: 2025, intervalKodeAntalAnsatte: "ANTAL_50_99" }] });
    expect(b).toMatchObject({ ansatte_praecis: null, ansatte_interval: "50-99", ansatte_estimat: 75, ansatte_serie: "aar", ansatte_foer: null, ansatte_foer_interval: "20-49", ansatte_foer_periode: "2024" });
  });
});

describe("Filteret (agent 1A): hvem er relevant", () => {
  it("fravalg: branchekode på adressen ELLER virksomheden, og ord i navnet", () => {
    const ramt = (o: Partial<Kandidat>) => regelTraeffer(k(o), REGLER).map((r) => r.vaerdi);
    expect(ramt({ branche: "551000" })).toEqual(["55"]);
    expect(ramt({ branche: "621000", vbranche: "562100" })).toEqual(["56"]);
    expect(ramt({ navn: "Nordisk Kaffehus A/S" })).toEqual(["kaffe"]);
    expect(ramt({ branche: "621000" })).toEqual([]);
    expect(regelTraeffer(k({ branche: "551000" }), [regel({ vaerdi: "55", aktiv: false })])).toEqual([]);
  });
  it("reklamebeskyttet: ja hvis adressen eller virksomheden er det; ellers kun nej, når begge er tjekket", () => {
    expect(reklame({ reklame_p: false, reklame_v: true })).toBe("ja");
    expect(reklame({ reklame_p: false, reklame_v: false })).toBe("nej");
    expect(reklame({ reklame_p: false, reklame_v: null })).toBe("ikke_tjekket");
  });
  it("fjernet: ikke nu gælder 3 måneder, ikke relevant altid, kunde/konkurrent hele CVR-nummeret, støj spærrer ikke adressen", () => {
    const a = k({ p: "pa", cvr: "ca" });
    expect(erAfvist(a, [{ p: "pa", cvr: "ca", aarsag: "ikke_nu", at: "2026-10-15T08:00:00Z" }], IDAG)).toBe(true);
    expect(erAfvist(a, [{ p: "pa", cvr: "ca", aarsag: "ikke_nu", at: "2026-09-20T08:00:00Z" }], IDAG)).toBe(false);
    expect(erAfvist(a, [{ p: "pa", cvr: "ca", aarsag: "ikke_relevant", at: "2020-01-01T08:00:00Z" }], IDAG)).toBe(true);
    expect(erAfvist(k({ p: "andet", cvr: "ca" }), [{ p: "pa", cvr: "ca", aarsag: "kunde_konkurrent", at: "2020-01-01T08:00:00Z" }], IDAG)).toBe(true);
    expect(erAfvist(k({ p: "andet", cvr: "ca" }), [{ p: "pa", cvr: "ca", aarsag: "ikke_relevant", at: "2020-01-01T08:00:00Z" }], IDAG)).toBe(false);
    expect(erAfvist(a, [{ p: "pa", cvr: "ca", aarsag: "stoej", at: "2026-12-27T08:00:00Z" }], IDAG)).toBe(false);
  });
  it("svarer relevant eller årsagen: databasens frafald, fjernet, branche, størrelse og distrikt", () => {
    const o = { idag: IDAG, harSignal: true };
    expect(relevans(k(), REGLER, [], o)).toEqual({ relevant: true, maerker: [] });
    expect(relevans(k({ frafald: "kunde" }), REGLER, [], o)).toEqual({ relevant: false, aarsag: "kunde" });
    expect(relevans(k({ branche: "561010" }), REGLER, [], o)).toEqual({ relevant: false, aarsag: "branche" });
    expect(relevans(k({ ansatte: 24 }), REGLER, [], o)).toEqual({ relevant: false, aarsag: "under_25" });
    expect(relevans(k({ distrikt_id: null }), REGLER, [], o)).toEqual({ relevant: false, aarsag: "uden_distrikt" });
    expect(relevans(k({ p: "px", cvr: "cx" }), REGLER, [{ p: "px", cvr: "cx", aarsag: "ikke_relevant", at: null }], o)).toEqual({ relevant: false, aarsag: "afvist" });
    expect(relevans(k({ branche: "432100" }), REGLER, [], o)).toEqual({ relevant: true, maerker: ["Mange ansatte kan være ude af huset"] });
  });
  it("ukendt antal ansatte afvises ikke, når der er et signal – og vises som ukendt", () => {
    const ny = k({ ansatte: null, praecis: false, interval: null });
    expect(relevans(ny, REGLER, [], { idag: IDAG, harSignal: true }).relevant).toBe(true);
    expect(relevans(ny, REGLER, [], { idag: IDAG, harSignal: false })).toEqual({ relevant: false, aarsag: "ukendt_ansatte" });
    expect(ansatteTekst(ny)).toBe("ukendt antal ansatte");
    expect(ansatteTekst(k({ ansatte: 35, praecis: false, interval: "20-49" }))).toBe("20-49 ansatte (interval)");
  });
  it("1A har ingen afbryder", () => {
    expect(kanTaendes("1A")).toBe(false);
    expect(kanTaendes("2")).toBe(true);
  });
  it("godkendelse: sprungne emner får altid en forklaring, og kun godkendte tæller", () => {
    const r = godkendResultat([
      { p_nummer: "1", navn: "A", godkendt: true, grund: null, company_id: "c1", oprettet: true, sat_paa_pause: 1 },
      { p_nummer: "2", navn: "B", godkendt: false, grund: "er blevet kunde i mellemtiden", company_id: null, oprettet: false, sat_paa_pause: 0 },
      { p_nummer: "3", navn: "C", godkendt: false, grund: " ", company_id: null, oprettet: false, sat_paa_pause: 0 },
    ]);
    expect(r).toEqual({ godkendt: 1, nye_kort: 1, paa_pause: 1, sprunget: [{ navn: "B", grund: "er blevet kunde i mellemtiden" }, { navn: "C", grund: "kunne ikke lægges på listen" }] });
  });
  it("linjen øverst nævner kun årsager med antal", () => {
    expect(frafaldTekst({ kunde: 2, branche: 0, under_25: 1 })).toBe("Faldt fra i filteret: 2 nuværende kunder · 1 under 25 ansatte.");
    expect(frafaldTekst({})).toBe("Ingen faldt fra i filteret.");
  });
  it("adgang: kun administrator – sælger og bureau afvises", async () => {
    const db = (admin: boolean, tm: boolean) => ({ erAdmin: async () => admin, erTelemarketing: async () => tm });
    await expect(kraevEmneAdgang(db(true, false))).resolves.toBeUndefined();
    await expect(kraevEmneAdgang(db(false, false))).rejects.toThrow("Ingen adgang");
    await expect(kraevEmneAdgang(db(false, true))).rejects.toThrow("Ingen adgang");
    await expect(kraevEmneAdgang(db(true, true))).rejects.toThrow("Ingen adgang");
  });
});

describe("Signaler: styrken beregnes i kode", () => {
  it("kommende flytning er stærk med indflytning inden for 9 måneder – uden kendt tidspunkt holdes der øje", () => {
    expect(signalStyrke(sig({ haendelse_dato: "2027-03-01" }), IDAG)).toBe("staerk");
    expect(signalStyrke(sig({ haendelse_dato: "2027-11-01" }), IDAG)).toBe("senere"); // mere end 9 måneder ude
    expect(signalStyrke(sig({ haendelse_dato: "2027-11-01" }), IDAG, 12)).toBe("staerk"); // grænsen er en indstilling
    expect(signalStyrke(sig({ planlagt: true }), IDAG)).toBe("middel");
    expect(signalStyrke(sig({ type: "ny_afdeling", planlagt: true }), IDAG)).toBe("middel");
    expect(signalStyrke(sig({ planlagt: null }), IDAG)).toBe("intet"); // hverken dato eller planlagt: ukendt
  });
  it("sket for 1 måned siden er middel, for 3 måneder siden er intet – datoen går forud for 'planlagt'", () => {
    expect(signalStyrke(sig({ haendelse_dato: "2026-11-28", planlagt: false }), IDAG)).toBe("middel");
    expect(signalStyrke(sig({ haendelse_dato: "2026-09-28", planlagt: false }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ haendelse_dato: "2026-09-28", planlagt: true }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ haendelse_dato: null, planlagt: false }), IDAG)).toBe("intet");
  });
  it("kilden må højst være 6 måneder gammel – 12 ved byggeri, der ikke er færdigt", () => {
    expect(signalStyrke(sig({ planlagt: true, kilde_dato: "2026-05-01" }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ type: "nyt_domicil", haendelse_dato: "2027-06-01", kilde_dato: "2026-05-01" }), IDAG)).toBe("staerk");
    expect(signalStyrke(sig({ type: "nyt_domicil", haendelse_dato: "2027-06-01", kilde_dato: "2025-11-01" }), IDAG)).toBe("middel"); // ældre kilde, tjek status
    // Kendes tidspunktet slet ikke, skal kilden være under 6 måneder gammel – også ved byggeri.
    expect(signalStyrke(sig({ type: "nyt_domicil", planlagt: true, kilde_dato: "2026-05-01" }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ type: "nyt_domicil", planlagt: true, kilde_dato: "2026-09-01" }), IDAG)).toBe("middel"); // tidspunkt ukendt: hold øje
    expect(signalStyrke(sig({ type: "nyt_domicil", haendelse_dato: "2026-12-01", kilde_dato: "2026-05-01" }), IDAG)).toBe("intet"); // færdigt byggeri: 6 måneder
    expect(signalStyrke(sig({ planlagt: true, kilde_dato: null }), IDAG)).toBe("middel"); // dato ukendt: højst middel
  });
  it("vækst kræver mindst 30 % OG mindst 10 flere; ny ansvarlig og opkøb er middel", () => {
    const v = (fra: number, til: number) => signalStyrke(sig({ type: "vaekst", data: { fra, til } }), IDAG);
    expect(v(40, 52)).toBe("middel");
    expect(v(40, 51)).toBe("intet"); // 27,5 %
    expect(v(20, 29)).toBe("intet"); // 45 %, men kun 9 flere
    expect(signalStyrke(sig({ type: "vaekst", data: {} }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ type: "ny_ansvarlig" }), IDAG)).toBe("middel");
    expect(signalStyrke(sig({ type: "opkoeb" }), IDAG)).toBe("middel");
  });
  it("størrelse, jubilæum, pris, regnskab og støj giver intet", () => {
    for (const type of ["stoerrelse", "jubilaeum", "pris", "regnskab", "noget_nyt"]) expect(signalStyrke(sig({ type }), IDAG)).toBe("intet");
    expect(signalStyrke(sig({ planlagt: true, vurdering: "stoej" }), IDAG)).toBe("intet");
  });
  it("A = ét stærkt eller to FORSKELLIGE slags middel; to af samme slags er stadig B", () => {
    const flyttet = sig({ haendelse_dato: "2026-12-01", planlagt: false });
    const sammeFraCvr = sig({ kilde: "cvr", haendelse_dato: "2026-12-01", planlagt: false });
    const nyAfdeling = sig({ type: "ny_afdeling", haendelse_dato: "2026-12-10", planlagt: false });
    const vaekst = sig({ type: "vaekst", data: { fra: 40, til: 62 } });
    expect(emneKlasse([flyttet], IDAG).klasse).toBe("B");
    expect(emneKlasse([flyttet, sammeFraCvr], IDAG).klasse).toBe("B"); // samme flytning fra nyhed og CVR er én
    expect(emneKlasse([flyttet, nyAfdeling], IDAG).klasse).toBe("B"); // begge handler om stedet
    expect(emneKlasse([vaekst, sig({ type: "vaekst", data: { fra: 40, til: 70 } })], IDAG).klasse).toBe("B");
    expect(emneKlasse([flyttet, vaekst], IDAG).klasse).toBe("A");
    expect(emneKlasse([sig({ haendelse_dato: "2027-03-01" })], IDAG).klasse).toBe("A");
    // Flytter på et ukendt tidspunkt: der holdes øje – men sammen med vækst er der to forskellige grunde.
    expect(emneKlasse([sig({ planlagt: true })], IDAG).klasse).toBe("B");
    expect(emneKlasse([sig({ planlagt: true }), vaekst], IDAG).klasse).toBe("A");
    expect(emneKlasse([sig({ type: "jubilaeum" })], IDAG).klasse).toBeNull();
  });
  it("grunden er én almindelig sætning, og to forskellige slags nævnes begge", () => {
    expect(grundTekst([sig({ tekst: "Flytter til nyt domicil i 2027." })])).toBe("Flytter til nyt domicil i 2027.");
    expect(grundTekst([sig({ tekst: "Flyttet til ny adresse" }), sig({ type: "vaekst", tekst: "Vokset fra 40 til 62 ansatte på et år" })]))
      .toBe("Vokset fra 40 til 62 ansatte på et år og flyttet til ny adresse.");
  });
  it("signaler, der kun kender CVR-nummeret, lægges på virksomhedens adresse – uden CVR giver de intet emne", () => {
    const emner = samlEmner([
      sig({ p_nummer: "pa", cvr: "c1", haendelse_dato: "2026-12-01", planlagt: false }),
      sig({ p_nummer: null, cvr: "c1", type: "opkoeb" }),
      sig({ p_nummer: null, cvr: "c2", haendelse_dato: "2027-03-01" }),
      sig({ p_nummer: null, cvr: null, planlagt: true }),
    ], IDAG);
    expect(emner.map((e) => [e.p, e.cvr, e.klasse])).toEqual(expect.arrayContaining([["pa", "c1", "A"], [null, "c2", "A"]]));
    expect(emner).toHaveLength(2);
  });
});

describe("Signaler fra CVR", () => {
  const kand = (o: Partial<CvrKandidat> = {}): CvrKandidat => ({
    p: "1001", cvr: "c1", navn: "Firma", by: "Vejle", synced_at: "2026-12-20T03:00:00Z", startdato: "2015-01-01", flyttet: null,
    ansatte: null, foer: null, serie: null, periode: null, foer_periode: null, cvr_enheder: 1, cvr_nu: null, cvr_foer: null, cvr_kendt: false, ...o,
  });
  it("flyttet inden for 2 måneder giver et signal; ældre flytninger gør ikke", () => {
    const s = cvrSignaler(kand({ flyttet: "2026-11-15" }), IDAG);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: "flytning", haendelse_dato: "2026-11-15", planlagt: false, kilde: "cvr", noegle: "cvr|1001|flytning|2026-11-15", tekst: "Flyttet til ny adresse i Vejle den 15. november 2026" });
    expect(signalStyrke({ ...s[0]!, id: "x", vurdering: "god", oprettet_at: "2026-12-20T00:00:00Z" }, IDAG)).toBe("middel");
    expect(cvrSignaler(kand({ flyttet: "2026-10-27" }), IDAG)).toEqual([]);
  });
  it("ny afdeling inden for 2 måneder – også med ukendt antal ansatte", () => {
    const s = cvrSignaler(kand({ startdato: "2026-12-01", cvr_enheder: 3 }), IDAG);
    expect(s.map((x) => [x.type, x.tekst])).toEqual([["ny_afdeling", "Ny afdeling i Vejle registreret den 1. december 2026"]]);
  });
  it("vækst: mindst 30 % og 10 flere på samme serie", () => {
    const v = cvrSignaler(kand({ ansatte: 62, foer: 40, serie: "maaned", periode: "2026-10", foer_periode: "2025-10" }), IDAG);
    expect(v[0]).toMatchObject({ type: "vaekst", tekst: "Vokset fra 40 til 62 ansatte på et år", noegle: "cvr|1001|vaekst|2026-10" });
    expect(cvrSignaler(kand({ ansatte: 49, foer: 40, serie: "maaned" }), IDAG)).toEqual([]);
    expect(cvrSignaler(kand({ ansatte: 62, foer: 40, serie: null }), IDAG)).toEqual([]);
  });
  it("vækst tæller ikke, når ansatte blot er flyttet fra en anden af virksomhedens adresser", () => {
    const basis = { ansatte: 62, foer: 40, serie: "maaned", periode: "2026-10", cvr_enheder: 2 };
    expect(cvrSignaler(kand({ ...basis, cvr_kendt: true, cvr_nu: 102, cvr_foer: 100 }), IDAG)).toEqual([]);
    expect(cvrSignaler(kand({ ...basis, cvr_kendt: true, cvr_nu: 125, cvr_foer: 100 }), IDAG)).toHaveLength(1);
    // Kendes de øvrige adressers tal ikke, tæller væksten, men mærkes som ikke tjekket.
    expect(cvrSignaler(kand({ ...basis, cvr_kendt: false }), IDAG)[0]?.data).toMatchObject({ cvr_tjekket: false });
  });
});

describe("Oplagte emner: den løbende liste", () => {
  const A = k({ p: "pa", cvr: "ca", navn: "Alfa" });
  const B = k({ p: "pb", cvr: "cb", navn: "Beta" });
  const sA = sig({ p_nummer: "pa", cvr: "ca", haendelse_dato: "2027-03-01", oprettet_at: "2026-12-10T08:00:00Z" });
  const sB = sig({ p_nummer: "pb", cvr: "cb", type: "opkoeb", oprettet_at: "2026-12-20T08:00:00Z" });
  const byg = (o: { penheder?: Kandidat[]; signaler?: Signal[]; beslutninger?: Beslutning[] } = {}) =>
    bygOplagte({ signaler: o.signaler ?? [sA, sB], penheder: o.penheder ?? [A, B], regler: REGLER, beslutninger: o.beslutninger ?? [], idag: IDAG });

  it("A-emner under Oplagte og B-emner under Næsten – uden loft og med nyeste først", () => {
    const mange = Array.from({ length: 30 }, (_, i) => ({ k: k({ p: `m${i}`, cvr: `mc${i}` }), s: sig({ p_nummer: `m${i}`, cvr: `mc${i}`, haendelse_dato: "2027-03-01", oprettet_at: `2026-12-${String(i % 28 + 1).padStart(2, "0")}T08:00:00Z` }) }));
    const l = byg({ penheder: mange.map((m) => m.k), signaler: mange.map((m) => m.s) });
    expect(l.a).toHaveLength(30);
    expect(l.a.map((e) => e.nyeste)).toEqual([...l.a.map((e) => e.nyeste)].sort().reverse());
    const to = byg();
    expect(to.a.map((e) => e.navn)).toEqual(["Alfa"]);
    expect(to.b.map((e) => e.navn)).toEqual(["Beta"]);
  });
  it("filteret fjerner og tæller fravalgt branche og fjernet tidligere – en nuværende kunde holdes der øje med og kan aldrig godkendes", () => {
    const l = byg({ penheder: [{ ...A, frafald: "kunde" }, { ...B, branche: "551010" }] });
    expect(l.a).toEqual([]);
    expect(l.b.map((e) => [e.navn, e.klasse, e.maerker])).toEqual([["Alfa", "B", ["Nuværende kunde"]]]);
    expect(l.frafald).toEqual({ branche: 1 });
    expect(byg({ beslutninger: [{ p: "pa", cvr: "ca", status: "afvist", aarsag: "ikke_nu", at: "2026-12-01T08:00:00Z" }] }).frafald).toEqual({ afvist: 1 });
  });
  it("et godkendt emne vises ikke igen, før der kommer et nyt signal", () => {
    const godkendt: Beslutning = { p: "pa", cvr: "ca", status: "godkendt", aarsag: null, at: "2026-12-15T08:00:00Z" };
    expect(byg({ beslutninger: [godkendt] }).a).toEqual([]);
    const nyt = sig({ p_nummer: "pa", cvr: "ca", type: "opkoeb", oprettet_at: "2026-12-27T08:00:00Z" });
    expect(byg({ signaler: [sA, nyt], beslutninger: [godkendt] }).a.map((e) => e.navn)).toEqual(["Alfa"]);
  });
  it("deaktiveret sælger eller distrikt uden sælger: der SKAL vælges en aktiv modtager", () => {
    const aktive = new Set(["s1", "s2"]);
    const [inaktiv] = byg({ penheder: [{ ...A, saelger_aktiv: false }, B] }).a;
    expect(inaktiv).toMatchObject({ saelger_id: null, saelger_aktiv: false });
    expect(modtagerFor(inaktiv!, null, aktive)).toEqual({ fejl: "distriktet har ingen aktiv sælger – vælg en modtager" });
    expect(modtagerFor(inaktiv!, "s2", aktive)).toEqual({ id: "s2" });
    expect(modtagerFor(inaktiv!, "deaktiveret", aktive)).toEqual({ fejl: "den valgte modtager er ikke en aktiv bruger" });
    const [uden] = byg({ penheder: [{ ...A, saelger: null, saelger_aktiv: false }, B] }).a;
    expect(modtagerFor(uden!, undefined, aktive)).toHaveProperty("fejl");
    const [ok] = byg().a;
    expect(modtagerFor(ok!, null, aktive)).toEqual({ id: "s1" });
    // Sælgeren er aktiv i distriktet, men findes ikke blandt de aktive brugere: tildeles heller ikke.
    expect(modtagerFor(ok!, null, new Set(["s2"]))).toHaveProperty("fejl");
  });
});

describe("Frist på godkendte emner", () => {
  it("danske helligdage og weekender er ikke arbejdsdage", () => {
    expect(paaskedag(2027)).toBe("2027-03-28");
    for (const d of ["2026-12-25", "2026-12-26", "2027-01-01", "2027-03-25", "2027-03-26", "2027-03-29", "2027-05-06", "2027-05-17", "2027-01-02"]) expect(erArbejdsdag(d)).toBe(false);
    for (const d of ["2026-12-24", "2026-12-31", "2027-06-04", "2027-04-23"]) expect(erArbejdsdag(d)).toBe(true); // juleaften, nytårsaften, grundlovsdag og den afskaffede store bededag
  });
  it("fristen tælles hen over jul og påske", () => {
    // Godkendt fredag 18. december 2026: 21, 22, 23, 24 og 28 december er de første fem arbejdsdage.
    expect(arbejdsdageEfter("2026-12-18", "2026-12-27")).toBe(4);
    expect(arbejdsdageEfter("2026-12-18", "2026-12-28")).toBe(5);
    expect(arbejdsdageEfter("2026-12-18", "2027-01-05")).toBe(10); // 29, 30, 31 december, 4 og 5 januar – nytårsdag tæller ikke
    // Godkendt mandag før påske 2027: skærtorsdag, langfredag og 2. påskedag springes over.
    expect(arbejdsdageEfter("2027-03-22", "2027-04-01")).toBe(5);
  });
  const e = (o: Partial<AabentEmne>): AabentEmne => ({ id: "e", navn: "Emne", company_id: "c", godkendt: "2026-12-18", fra_ringeliste: false, varslet: false, overskredet: false, modtager: "Sælger Et", tilstand: "aaben", ...o });
  it("5 arbejdsdage uden kontakt giver besked én gang; 10 udløber fristen én gang", () => {
    expect(fristPlan([e({})], "2026-12-27")).toEqual({ varsl: [], udloebet: [] });
    expect(fristPlan([e({})], "2026-12-28")).toEqual({ varsl: ["e"], udloebet: [] });
    expect(fristPlan([e({ varslet: true })], "2026-12-29")).toEqual({ varsl: [], udloebet: [] });
    expect(fristPlan([e({ varslet: true })], "2027-01-05")).toEqual({ varsl: [], udloebet: ["e"] });
    expect(fristPlan([e({ varslet: true, overskredet: true })], "2027-01-06")).toEqual({ varsl: [], udloebet: [] });
  });
  it("kontaktede og fjernede emner får ingen frist", () => {
    expect(fristPlan([e({ tilstand: "kontaktet" }), e({ id: "f", tilstand: "fjernet" })], "2027-02-01")).toEqual({ varsl: [], udloebet: [] });
  });
  it("én samlet besked uden interne ord: tilbage til ringelisten og overskredet nævnes hver for sig", () => {
    const t = fristBesked({ varslet: [{ navn: "Alfa", modtager: "Mads" }], retur: [{ navn: "Beta" }], overskredet: [{ navn: "Gamma", modtager: null }] });
    expect(t).toBe("Oplagte emner: 1 emne er ikke kontaktet efter 5 arbejdsdage: Alfa (Mads). 1 emne er gået tilbage til ringelisten efter 10 arbejdsdage uden kontakt: Beta. 1 emne har overskredet fristen på 10 arbejdsdage: Gamma.");
    expect(t).not.toMatch(/salesbot|agent|signal|bureau/i);
    expect(fristBesked({ varslet: [], retur: [], overskredet: [] })).toBeNull();
  });
});
