import { describe, expect, it, vi } from "vitest";
import { beskaeftigelse, senesteFlytning, startdato } from "@/lib/cvr-penhed-felter";
import { ansatteTekst, erAfvist, frafaldTekst, godkendResultat, nyAdresse, regelTraeffer, reklame, trinOgBegrundelse, ugeStart, vaekst, vaelgEmner, type Brancheregel, type Kandidat } from "./emner";
import { koerUgensEmner, kraevEmneAdgang, type EmneDb, type GemArgs, type UgeRaekke } from "./emner-koersel";

const IDAG = "2026-12-28";
const D1 = "d1";
const D2 = "d2";
let nr = 0;
const k = (o: Partial<Kandidat> = {}): Kandidat => ({
  p: `p${++nr}`, cvr: `cvr${nr}`, navn: `Firma ${nr}`, adresse: "Vej 1", postnr: "8000", by: "Aarhus", ansatte: 40, praecis: true, interval: "20-49",
  serie: "maaned", foer: null, startdato: null, flyttet: null, branche: "621000", vbranche: "621000", reklame_p: false, reklame_v: false,
  distrikt_id: D1, distrikt_navn: "Midtjylland", saelger: "s1", ringeliste: null, deler_adresse: null, parent_kunde: null, ...o,
});
const regel = (o: Partial<Brancheregel>): Brancheregel => ({ id: `r-${o.vaerdi}`, type: "kode", vaerdi: "55", handling: "fravaelg", maerke: null, aktiv: true, ...o });
const REGLER = [
  regel({ vaerdi: "55" }), regel({ vaerdi: "56" }), regel({ type: "ord", vaerdi: "kaffe" }),
  regel({ vaerdi: "43", handling: "marker", maerke: "Mange ansatte kan være ude af huset" }),
  regel({ vaerdi: "47", handling: "marker", maerke: "Butik, ofte mange deltidsansatte" }),
];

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

describe("Agent 1A: regler", () => {
  it("fravalg: branchekode på adressen ELLER virksomheden, og ord i navnet", () => {
    const ramt = (o: Partial<Kandidat>) => regelTraeffer(k(o), REGLER).map((r) => r.vaerdi);
    expect(ramt({ branche: "551000" })).toEqual(["55"]);
    expect(ramt({ branche: "621000", vbranche: "562100" })).toEqual(["56"]);
    expect(ramt({ navn: "Nordisk Kaffehus A/S" })).toEqual(["kaffe"]);
    expect(ramt({ branche: "621000" })).toEqual([]);
    expect(regelTraeffer(k({ branche: "551000" }), [regel({ vaerdi: "55", aktiv: false })])).toEqual([]);
  });
  it("vækst kræver mindst 20 % OG mindst 5 flere, præcise tal og samme serie", () => {
    expect(vaekst(k({ ansatte: 62, foer: 40 }))).toEqual({ fra: 40, til: 62 });
    expect(vaekst(k({ ansatte: 30, foer: 26 }))).toBeNull(); // +4
    expect(vaekst(k({ ansatte: 110, foer: 100 }))).toBeNull(); // 10 %
    expect(vaekst(k({ ansatte: 75, foer: 35, praecis: false }))).toBeNull(); // interval
    expect(vaekst(k({ ansatte: 62, foer: 40, serie: null }))).toBeNull();
  });
  it("ny adresse kun med dato inden for 6 måneder; begrundelsen nævner altid datoen", () => {
    expect(nyAdresse(k({ startdato: "2026-10-05" }), IDAG)).toEqual({ dato: "2026-10-05", type: "afdeling" });
    expect(nyAdresse(k({ startdato: "2010-01-01", flyttet: "2026-08-01" }), IDAG)).toEqual({ dato: "2026-08-01", type: "adresse" });
    expect(nyAdresse(k({ startdato: "2026-06-01" }), IDAG)).toBeNull();
    expect(trinOgBegrundelse(k({ startdato: "2026-10-05", ansatte: 85 }), IDAG)).toEqual({ trin: 1, begrundelse: "Ny afdeling i oktober 2026, 85 ansatte" });
    expect(trinOgBegrundelse(k({ ansatte: 62, foer: 40 }), IDAG)).toEqual({ trin: 2, begrundelse: "Fra 40 til 62 ansatte på et år" });
    expect(trinOgBegrundelse(k({ ansatte: 75, praecis: false, interval: "50-99" }), IDAG)).toEqual({ trin: 4, begrundelse: "50-99 ansatte (interval) på adressen" });
    expect(trinOgBegrundelse(k(), IDAG).begrundelse).not.toMatch(/\bny\b/i);
    expect(ansatteTekst(k({ ansatte: 40 }))).toBe("40 ansatte");
  });
  it("reklamebeskyttet: ja hvis adressen eller virksomheden er det; ellers kun nej, når begge er tjekket", () => {
    expect(reklame({ reklame_p: false, reklame_v: true })).toBe("ja");
    expect(reklame({ reklame_p: false, reklame_v: false })).toBe("nej");
    expect(reklame({ reklame_p: false, reklame_v: null })).toBe("ikke_tjekket");
  });
  it("afvisning: ikke nu gælder 3 måneder, ikke relevant altid, kunde/konkurrent hele CVR-nummeret", () => {
    const e = { p: "p1", cvr: "c1" };
    expect(erAfvist(e, [{ p: "p1", cvr: "c1", aarsag: "ikke_nu", at: "2026-10-15T08:00:00Z" }], IDAG)).toBe(true);
    expect(erAfvist(e, [{ p: "p1", cvr: "c1", aarsag: "ikke_nu", at: "2026-09-20T08:00:00Z" }], IDAG)).toBe(false);
    expect(erAfvist(e, [{ p: "p1", cvr: "c1", aarsag: "ikke_relevant", at: "2020-01-01T00:00:00Z" }], IDAG)).toBe(true);
    expect(erAfvist(e, [{ p: "p9", cvr: "c1", aarsag: "ikke_relevant", at: "2026-12-01T00:00:00Z" }], IDAG)).toBe(false);
    expect(erAfvist(e, [{ p: "p9", cvr: "c1", aarsag: "kunde_konkurrent", at: "2020-01-01T00:00:00Z" }], IDAG)).toBe(true);
  });
  it("ugen starter mandag dansk tid", () => {
    expect(ugeStart(new Date("2026-12-28T05:00:00Z"))).toBe("2026-12-28");
    expect(ugeStart(new Date("2027-01-03T22:59:00Z"))).toBe("2026-12-28");
    expect(ugeStart(new Date("2027-01-03T23:00:00Z"))).toBe("2027-01-04");
  });
});

describe("Agent 1A: udvælgelse", () => {
  it("streng rækkefølge: umarkerede trin 1-4, derefter markerede trin 1-4", () => {
    const liste = [
      k({ p: "stor", ansatte: 500 }),
      k({ p: "markeret-stor", ansatte: 900, branche: "432100" }),
      k({ p: "vaekst", ansatte: 62, foer: 40 }),
      k({ p: "ny-markeret", ansatte: 30, startdato: "2026-11-01", branche: "471100" }),
      k({ p: "ny", ansatte: 26, startdato: "2026-09-01" }),
      k({ p: "nyhed", ansatte: 27, nyhed: { tekst: "Åbner nyt domicil", dato: "2026-12-01" } }),
      k({ p: "lille", ansatte: 25 }),
    ];
    const v = vaelgEmner(liste, REGLER, [], { idag: IDAG });
    expect(v.forslag.map((f) => f.p_nummer)).toEqual(["ny", "vaekst", "nyhed", "stor", "lille", "ny-markeret", "markeret-stor"]);
    expect(v.forslag.find((f) => f.p_nummer === "ny-markeret")?.maerker).toEqual(["Butik, ofte mange deltidsansatte"]);
    expect(v.forslag.find((f) => f.p_nummer === "nyhed")?.begrundelse).toBe("Åbner nyt domicil (december 2026)");
  });
  it("en umarkeret i vækst går før en markeret med ny adresse – også når der kun er plads til én", () => {
    const liste = [
      k({ p: "butik-ny", ansatte: 300, startdato: "2026-11-01", branche: "471100" }),
      k({ p: "byg-ny", ansatte: 200, flyttet: "2026-10-01", branche: "432100" }),
      k({ p: "vaekst", ansatte: 62, foer: 40 }),
    ];
    expect(vaelgEmner(liste, REGLER, [], { idag: IDAG }).forslag.map((f) => `${f.p_nummer}:${f.trin}`)).toEqual(["vaekst:2", "butik-ny:1", "byg-ny:1"]);
    expect(vaelgEmner(liste, REGLER, [], { idag: IDAG, prDistrikt: 1 }).forslag.map((f) => f.p_nummer)).toEqual(["vaekst"]);
  });
  it("fravalgte brancher og afviste vælges ikke, men tælles", () => {
    const liste = [k({ p: "hotel", branche: "551000" }), k({ p: "ok" }), k({ p: "nej", cvr: "x" })];
    const v = vaelgEmner(liste, REGLER, [{ p: "nej", cvr: "x", aarsag: "ikke_relevant", at: "2026-01-01T00:00:00Z" }], { idag: IDAG });
    expect(v.forslag.map((f) => f.p_nummer)).toEqual(["ok"]);
    expect(v.frafald).toEqual({ branche: 1, afvist: 1 });
    expect(v.regler.find((r) => r.id === "r-55")?.antal).toBe(1);
  });
  it("højst én adresse pr. CVR pr. distrikt – samme CVR må gerne foreslås i et andet distrikt", () => {
    const liste = [
      k({ p: "a1", cvr: "A", ansatte: 90 }), k({ p: "a2", cvr: "A", ansatte: 80 }),
      k({ p: "a3", cvr: "A", ansatte: 70, distrikt_id: D2 }), k({ p: "b1", cvr: "B", ansatte: 60 }),
    ];
    expect(vaelgEmner(liste, [], [], { idag: IDAG }).forslag.map((f) => f.p_nummer)).toEqual(["a1", "a3", "b1"]);
  });
  it("10 pr. distrikt, og det næste i rækken rykker op, når pladser er brugt", () => {
    const liste = Array.from({ length: 14 }, (_, i) => k({ p: `n${String(i).padStart(2, "0")}`, ansatte: 100 - i }));
    expect(vaelgEmner(liste, [], [], { idag: IDAG }).forslag).toHaveLength(10);
    const fyld = vaelgEmner(liste, [], [], { idag: IDAG, optaget: { [D1]: 9 }, udelukP: liste.slice(0, 9).map((x) => x.p), brugteCvr: liste.slice(0, 9).map((x) => `${x.cvr}|${D1}`) });
    expect(fyld.forslag.map((f) => f.p_nummer)).toEqual(["n09"]);
  });
  it("godkendelse: sprungne emner får altid en forklaring, og kun godkendte tæller", () => {
    const r = (o: object) => ({ forslag_id: "f", navn: "Firma", godkendt: true, grund: null, company_id: "c", oprettet: false, sat_paa_pause: 0, ...o });
    const ud = godkendResultat([
      r({ navn: "Kort findes" }), r({ navn: "Nyt kort", oprettet: true }), r({ navn: "På ringeliste", sat_paa_pause: 1 }),
      r({ navn: "Blevet kunde", godkendt: false, grund: "er blevet kunde i mellemtiden", company_id: null }),
      r({ navn: "Uden grund", godkendt: false, grund: " ", company_id: null }),
    ]);
    expect(ud).toEqual({ godkendt: 3, nye_kort: 1, paa_pause: 1, sprunget: [{ navn: "Blevet kunde", grund: "er blevet kunde i mellemtiden" }, { navn: "Uden grund", grund: "kunne ikke lægges på listen" }] });
  });
  it("linjen øverst nævner kun årsager med antal", () => {
    expect(frafaldTekst(1234, { kunde: 1000, ukendt_ansatte: 34, branche: 0 })).toBe("1.234 adresser vurderet. Faldt fra: 1.000 nuværende kunder · 34 ukendt antal ansatte.");
  });
});

function mockDb(o: { hoved?: boolean; agent?: boolean; kandidater?: Kandidat[] } = {}) {
  const tabel: (UgeRaekke & { uge: string })[] = [];
  const gemt: GemArgs[] = [];
  const db: EmneDb = {
    afbrydere: vi.fn(async () => ({ hoved: o.hoved ?? true, agent: o.agent ?? true })),
    grundlag: vi.fn(async () => ({ vurderet: 100, frafald: { kunde: 60 }, kandidater: o.kandidater ?? [], afvisninger: [] })),
    regler: vi.fn(async () => REGLER),
    ugensRaekker: vi.fn(async (uge: string) => tabel.filter((r) => r.uge === uge)),
    // Efterligner SQL ugens_emner_gem: åbne forslag erstattes, og et P-nummer kan kun stå åbent én gang.
    gem: vi.fn(async (a: GemArgs) => {
      gemt.push(a);
      if (a.erstat) for (let i = tabel.length - 1; i >= 0; i--) if (tabel[i]?.status === "foreslaaet") tabel.splice(i, 1);
      let n = 0;
      for (const r of a.raekker) {
        if (tabel.some((t) => t.p_nummer === r.p_nummer && t.status === "foreslaaet")) continue;
        tabel.push({ uge: a.uge, p_nummer: r.p_nummer, cvr: r.cvr, distrikt_id: r.distrikt_id, status: "foreslaaet" });
        n++;
      }
      return n;
    }),
  };
  return { db, tabel, gemt };
}
const NU = new Date("2026-12-28T05:30:00Z");

describe("Agent 1A: kørsel", () => {
  it("slukket afbryder: den planlagte kørsel gør intet – hverken læser eller gemmer", async () => {
    for (const o of [{ hoved: false }, { agent: false }]) {
      const m = mockDb({ ...o, kandidater: [k()] });
      const r = await koerUgensEmner(m.db, { kilde: "plan", nu: NU });
      expect(r.koert).toBe(false);
      expect(m.db.grundlag).not.toHaveBeenCalled();
      expect(m.db.gem).not.toHaveBeenCalled();
    }
    expect((await koerUgensEmner(mockDb({ agent: false }).db, { kilde: "plan", nu: NU })).grund).toBe("Agent 1A er slukket");
  });
  it("'Foreslå emner nu' virker også, når agent 1A er slukket", async () => {
    const m = mockDb({ agent: false, kandidater: [k(), k()] });
    const r = await koerUgensEmner(m.db, { kilde: "manuel", nu: NU });
    expect(r).toMatchObject({ koert: true, antal: 2, uge: "2026-12-28" });
    expect(m.gemt[0]?.koersel).toMatchObject({ kilde: "manuel", vurderet: 100, frafald: { kunde: 60 } });
  });
  it("to kørsler i samme uge giver ingen dubletter; godkendte bliver stående og tæller med i de 10", async () => {
    const liste = Array.from({ length: 15 }, (_, i) => k({ p: `u${String(i).padStart(2, "0")}`, ansatte: 200 - i }));
    const m = mockDb({ kandidater: liste });
    await koerUgensEmner(m.db, { kilde: "manuel", nu: NU });
    const foerste = m.tabel.find((t) => t.p_nummer === "u00");
    if (foerste) foerste.status = "godkendt";
    await koerUgensEmner(m.db, { kilde: "plan", nu: NU });
    const p = m.tabel.map((t) => t.p_nummer);
    expect(new Set(p).size).toBe(p.length);
    expect(m.tabel).toHaveLength(10);
    expect(m.tabel.filter((t) => t.status === "godkendt").map((t) => t.p_nummer)).toEqual(["u00"]);
    expect(p).not.toContain("u10");
  });
  it("efter en afvisning fyldes der op med det næste i rækken, uden at de øvrige røres", async () => {
    const liste = Array.from({ length: 12 }, (_, i) => k({ p: `v${String(i).padStart(2, "0")}`, ansatte: 200 - i }));
    const m = mockDb({ kandidater: liste });
    await koerUgensEmner(m.db, { kilde: "manuel", nu: NU });
    const afvist = m.tabel.find((t) => t.p_nummer === "v03");
    if (afvist) afvist.status = "afvist";
    (m.db.grundlag as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ vurderet: 100, frafald: {}, kandidater: liste, afvisninger: [{ p: "v03", cvr: afvist?.cvr ?? "", aarsag: "ikke_nu", at: NU.toISOString() }] });
    const r = await koerUgensEmner(m.db, { kilde: "afvisning", nu: NU });
    expect(r.antal).toBe(1);
    expect(m.gemt[1]).toMatchObject({ erstat: false, koersel: null });
    expect(m.gemt[1]?.raekker.map((x) => x.p_nummer)).toEqual(["v10"]);
  });
  it("adgang: kun administrator – sælger og bureau afvises", async () => {
    const rolle = (admin: boolean, tm: boolean) => ({ erAdmin: async () => admin, erTelemarketing: async () => tm });
    await expect(kraevEmneAdgang(rolle(true, false))).resolves.toBeUndefined();
    await expect(kraevEmneAdgang(rolle(false, false))).rejects.toThrow("Ingen adgang");
    await expect(kraevEmneAdgang(rolle(false, true))).rejects.toThrow("Ingen adgang");
    await expect(kraevEmneAdgang(rolle(true, true))).rejects.toThrow("Ingen adgang");
  });
});
