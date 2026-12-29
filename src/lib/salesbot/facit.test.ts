import { describe, expect, it } from "vitest";
import { afleverTekst, arbejdsdagFrem, lavAfleverPlan } from "./aflevering";
import type { Kandidat } from "./emner";
import { bygKunderPaaVej, type KundeKonto } from "./kunder";
import { findSamlinger, kanIdentificeres, loesSignal, skalBekraeftes, type LoesDb, type SignalRettelse } from "./loes.server";
import { bygOplagte } from "./oplagte";
import { forskelligNyAdresse, periodeGraenser, signalStyrke, tidspunktTekst, type Signal } from "./signaler";
import { cvrITekst, gyldigtCvr, kildeNiveau, kunneIkkeLoeses, laesBekraeftSvar, laesCvrSvar, loesStatus, navnPasser, samlKilder, type MatchKandidat } from "./soegning";

/**
 * Facit for de gemte svar fra søgningen 29/12-2026 kl. 19.58 (dags dato 29/12-2026). Fundene er dem, der ligger i
 * databasen efter søgningen; virksomhederne er mocks af det, CRM og CVR svarer. Ingen kald til Claude.
 */
const IDAG = "2026-12-29";
const sig = (o: Partial<Signal> & { id: string; navn: string }): Signal => ({
  cvr: null, p_nummer: null, company_id: null, type: "nyt_domicil", haendelse_dato: null, planlagt: true, kilde: "nyhed", kilde_url: `https://kilde.dk/${o.id}`, kilde_dato: "2026-12-01",
  tekst: "", data: {}, vurdering: "god", oprettet_at: "2026-12-29T18:59:00Z", ...o,
});
const GEMTE = (): Signal[] => [
  sig({ id: "eg", navn: "EG", type: "flytning", kilde_dato: "2026-12-17", tekst: "Flytter hovedkontor fra Ballerup til Marmorvej 1 i Nordhavn i februar 2027, med cirka 250 medarbejdere", data: { by: "København", ny_adresse: "Marmorvej 1, Nordhavn", periode: "2027-02" } }),
  sig({ id: "ls", navn: "Lån & Spar", kilde_dato: "2026-11-16", tekst: "Flytter hovedsæde fra Højbro Plads til det kommende kontorhus JORD i Nordhavn; byggeriet starter i 2027", data: { by: "København", ny_by: "JORD, Nordhavn" } }),
  sig({ id: "dfh", navn: "Det Faglige Hus", kilde_dato: "2026-06-18", tekst: "Får nyt hovedkontor i nyt højhus på Esbjerg Brygge med 350 medarbejdere, med indflytning ved udgangen af 2027", data: { by: "Esbjerg", ny_by: "Esbjerg Brygge, Esbjerg", periode: "2027" } }),
  sig({ id: "bh", navn: "Bruun & Hjejle", kilde_dato: "2026-03-05", tekst: "Får nyt kontordomicil i Københavns Nordhavn; indflytning forventes i første halvår af 2027", data: { by: null, ny_by: "Københavns Nordhavn", periode: "2027-H1", kilder: [{ url: "https://dansk-byudvikling.dk/bh", dato: "2026-03-05" }] } }),
  sig({ id: "dla", navn: "DLA Piper", kilde_dato: "2026-04-24", tekst: "Får kontorer i de øverste etager af Danmarks højeste bygning på Mindet i Aarhus, når den står færdig omkring maj 2027", data: { by: "Aarhus", ny_by: "Mindet på Aarhus Havn, Aarhus", periode: "2027-05" } }),
  sig({ id: "td", navn: "Team Danmark", cvr: "79162728", p_nummer: "1003199456", kilde_dato: "2025-08-18", tekst: "Får nyt domicil, Team Danmark Hus, i Brøndby Sportsby; bygningen forventes færdig i 2027", data: { by: "Brøndby", ny_by: "Brøndby Sportsby", periode: "2027" } }),
  sig({ id: "nrgi", navn: "NRGi", cvr: "41989912", p_nummer: "1003067348", type: "ombygning", kilde_dato: "2026-05-21", tekst: "Udvider hovedkontoret i Aarhus med en tilbygning på ca. 3.500 m², færdig ved udgangen af 2027", data: { by: "Aarhus", periode: "2027" } }),
];
const KANDIDATER: Record<string, MatchKandidat[]> = {
  EG: [
    { cvr: "40406093", navn: "EG A/S", by: "Ballerup", kilde: "cvr" }, { cvr: "84667811", navn: "EG A/S", by: "Aalborg Øst", kilde: "cvr" }, { cvr: "46066979", navn: "Studio EG", by: "København N", kilde: "cvr" },
    { cvr: "84667811", navn: "EG Danmark A/S", by: "Ballerup", kilde: "crm", id: "konto-eg" },
  ],
  // Selskaber og afdelinger, som CVR svarede 29/12-2026 (kun læsning).
  "Bruun & Hjejle": [
    { cvr: "31808006", navn: "Bruun & Hjejle I/S", by: "København K", postnr: "1165", kilde: "cvr" }, { cvr: "37975192", navn: "Bruun & Hjejle Advokatpartnerselskab", by: "København K", postnr: "1165", kilde: "cvr" },
    { cvr: "37270725", navn: "Bruun & Hjejle Komplementar ApS", by: "København K", postnr: "1165", kilde: "cvr" },
  ],
  "Lån & Spar": [
    { cvr: "14045589", navn: "LÅN & SPAR FOND", by: "København K", postnr: "1200", kilde: "cvr" }, { cvr: "13538530", navn: "LÅN & SPAR BANK A/S", by: "København K", postnr: "1200", kilde: "cvr" },
    { cvr: "66355012", navn: "INVESTERINGSFORENINGEN LÅN & SPAR INVEST", by: "København K", postnr: "1209", kilde: "cvr" },
    { cvr: "13538530", navn: "LÅN & SPAR BANK A/S Rådgivningscenter Aalborg", by: "Aalborg", postnr: "9000", p: "1002939520", kilde: "cvr" },
  ],
  "Det Faglige Hus": [
    { cvr: "34723001", navn: "Det Faglige Hus Forsikringsagentur A/S", by: "Esbjerg", postnr: "6700", kilde: "cvr" }, { cvr: "26820146", navn: "Det Faglige Hus - A-kasse", by: "Esbjerg Ø", postnr: "6705", kilde: "cvr" },
    { cvr: "26820146", navn: "Det Faglige Hus - A-kasse", by: "Ringsted", postnr: "4100", p: "1012878121", kilde: "cvr" },
  ],
  "DLA Piper": [
    { cvr: "35209352", navn: "DLA Piper Denmark Advokatpartnerselskab", by: "København Ø", postnr: "2100", kilde: "cvr" }, { cvr: "34091706", navn: "DLA Piper Denmark Komplementar ApS", by: "København Ø", postnr: "2100", kilde: "cvr" },
    { cvr: "35209352", navn: "DLA Piper Denmark Advokatpartnerselskab", by: "Aarhus C", postnr: "8000", p: "1018466496", kilde: "cvr" },
    { cvr: "35209352", navn: "DLA Piper Denmark Advokatpartnerselskab", by: "København Ø", postnr: "2100", p: "1018382543", kilde: "cvr" },
  ],
  // To uafhængige firmaer med samme navn i hver sin landsdel: uklart, uanset ansattetal.
  "Nova Byg": [{ cvr: "11111111", navn: "Nova Byg A/S", by: "Aalborg", postnr: "9000", kilde: "cvr" }, { cvr: "22222222", navn: "Nova Byg ApS", by: "Odense C", postnr: "5000", kilde: "cvr" }],
};
/** Nyeste ansattetal i CVR 29/12-2026 (september 2026). Selskaber uden registrerede ansatte står ikke i svaret. */
const ANSATTE: Record<string, number> = { "37975192": 331, "31808006": 0, "35209352": 364, "26820146": 263, "34723001": 14, "13538530": 640, "66355012": 4, "40406093": 6, "11111111": 120, "22222222": 8 };
const NOVA = (): Signal => sig({ id: "nova", navn: "Nova Byg", tekst: "Flytter til nyt domicil i Kolding i marts 2027", data: { by: null, ny_by: "Kolding", periode: "2027-03" } });
const adr = (o: Partial<Kandidat>): Kandidat => ({
  p: "1", cvr: "1", navn: "x", adresse: "Vej 1", postnr: "1000", by: "København K", ansatte: 60, praecis: true, interval: null, branche: "691000", vbranche: "691000", reklame_p: false, reklame_v: false,
  distrikt_id: "d-kbh", distrikt_navn: "Storkøbenhavn", saelger: "s-kbh", saelger_navn: "Sælger København", saelger_aktiv: true, ringeliste: null, deler_adresse: null, parent_kunde: null, frafald: null, ...o,
});
const ADRESSER: Record<string, Kandidat[]> = {
  // CVR tæller ikke partnerne: adressen står med under 25 ansatte.
  "37975192": [adr({ p: "1014000001", cvr: "37975192", navn: "Bruun & Hjejle Advokatpartnerselskab", ansatte: 12 })],
  "35209352": [adr({ p: "1018466496", cvr: "35209352", navn: "DLA Piper Denmark Advokatpartnerselskab", by: "Aarhus C", postnr: "8000", distrikt_id: "d-mj", distrikt_navn: "Midtjylland" })],
  "26820146": [adr({ p: "1009376042", cvr: "26820146", navn: "Det Faglige Hus - A-kasse", by: "Esbjerg Ø", postnr: "6705", distrikt_id: "d-sv", distrikt_navn: "Sydvestjylland" })],
  "13538530": [adr({ p: "1002939465", cvr: "13538530", navn: "LÅN & SPAR BANK A/S", postnr: "1200" })],
  "79162728": [adr({ p: "1003199456", cvr: "79162728", navn: "Team Danmark", by: "Brøndby", distrikt_id: "d-sj", distrikt_navn: "Syd- og Midtsjælland" })],
  "41989912": [adr({ p: "1003067348", cvr: "41989912", navn: "NRGi", by: "Aarhus", distrikt_id: "d-mj", distrikt_navn: "Midtjylland" })],
};
const KONTO_EG: KundeKonto = { id: "konto-eg", cvr: "84667811", navn: "EG Danmark A/S", by: "Ballerup", postnr: "2750", kundetype: "aktiv_kunde", segment1: null, segment2: null, segment3: null, seneste_koeb: "2026-12-01", saelger_id: "ole", saelger_navn: "Ole Reher", saelger_aktiv: true, ikke_kontakt: false };

function mock(signaler: Signal[]) {
  const lager = new Map(signaler.map((s) => [s.id, s]));
  const db = {
    kandidater: async (kerne: string) => Object.entries(KANDIDATER).find(([n]) => n.toLowerCase().replace(/[^a-zæøå]+/g, " ").trim() === kerne)?.[1] ?? [],
    cvrOpslag: async () => [],
    cvrAnsatte: async (cvr: string[]) => new Map(cvr.filter((c) => ANSATTE[c] != null).map((c) => [c, ANSATTE[c] as number])),
    kundeCvr: async (cvr: string[]) => new Set(cvr.filter((c) => c === "84667811")),
    kundekonti: async (cvr: string) => (cvr === "84667811" ? [KONTO_EG] : []),
    distrikt: async () => null,
    filter: async (cvr: string) => ADRESSER[cvr] ?? [],
    hentAdresser: async () => {},
    afvisninger: async () => [],
    kendteSignaler: async (q: { cvr: string | null }) => [...lager.values()].filter((s) => (q.cvr ? s.cvr === q.cvr : !s.cvr)),
    gemSignal: async () => { throw new Error("der må ikke gemmes nye signaler"); },
    opdaterKilde: async (id: string, f: Partial<Signal>) => { lager.set(id, { ...(lager.get(id) as Signal), ...f }); },
    kort: async () => null,
    sletSignal: async (id: string) => { lager.delete(id); },
    opdaterSignal: async (id: string, r: SignalRettelse) => { lager.set(id, { ...(lager.get(id) as Signal), ...r } as Signal); },
    cvrNavn: async (cvr: string) => (cvr === "13538530" ? "LÅN & SPAR BANK A/S" : cvr === "40406093" ? "EG A/S" : cvr === "11111111" ? "Nova Byg A/S" : null),
  } as unknown as LoesDb;
  return { db, lager };
}
const loesAlle = async (m: ReturnType<typeof mock>, identificer: ((s: Signal) => Promise<string | null>) | null = null, idag = IDAG) => {
  const ud: Record<string, string> = {};
  for (const s of [...m.lager.values()].filter((x) => !x.cvr && !x.company_id)) ud[s.navn ?? ""] = (await loesSignal(s, m.db, { idag, regler: [], identificer })).udfald;
  return ud;
};

describe("Facit: de gemte fund fra 29/12 kl. 19.58", () => {
  it("EG er kunden på 84667811 (ikke EG A/S i Ballerup): handl nu, ansvarlig Ole Reher – og aldrig på en liste", async () => {
    const m = mock(GEMTE());
    const r = await loesAlle(m);
    expect(r["EG"]).toBe("kunde");
    const eg = m.lager.get("eg") as Signal;
    expect(eg).toMatchObject({ cvr: "84667811", company_id: "konto-eg", data: { kunde: true } });
    expect(signalStyrke(eg, IDAG)).toBe("staerk");
    const kunder = bygKunderPaaVej({ signaler: [...m.lager.values()], konti: [KONTO_EG], idag: IDAG, kam: () => null });
    expect(kunder.map((k) => [k.navn, k.tidspunkt, k.konti[0]?.ansvarlig?.navn])).toEqual([["EG", "februar 2027", "Ole Reher"]]);
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect([...liste.a, ...liste.b, ...liste.senere].some((e) => e.cvr === "84667811")).toBe(false);
    const plan = lavAfleverPlan({ a: liste.a, kunder, idag: IDAG });
    const post = plan.find((p) => p.slags === "kunde");
    expect(post).toMatchObject({ navn: "EG", modtager: "ole", modtager_navn: "Ole Reher", company_id: "konto-eg", venter: null, dato: "2027-01-04" });
    expect(post?.emne).toBeUndefined();
    expect(afleverTekst({ tilstand: "ville", navn: "EG", modtager_navn: "Ole Reher", grund: eg.tekst, forklaring: null })).toMatch(/^Ville have sendt: EG til Ole Reher, fordi: Flytter hovedkontor/);
  });

  it("Bruun & Hjejle er ét emne, handl nu, i Storkøbenhavn – under 25 ansatte i CVR kasserer ikke et stærkt signal", async () => {
    const m = mock(GEMTE());
    expect((await loesAlle(m))["Bruun & Hjejle"]).toBe("loest");
    // Selskabet med medarbejderne: Advokatpartnerselskabet (331 ansatte), ikke I/S'et (0) eller Komplementar-selskabet.
    expect(m.lager.get("bh")).toMatchObject({ cvr: "37975192", p_nummer: "1014000001" });
    expect(m.lager.get("bh")?.data?.["valgt"]).toBe("flest ansatte ifølge CVR (331 mod 0) blandt 2 selskaber med navnet");
    const liste = bygOplagte({ signaler: [...m.lager.values()].filter((s) => s.id === "bh"), penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.a.map((e) => [e.navn, e.distrikt_navn, e.forventet])).toEqual([["Bruun & Hjejle Advokatpartnerselskab", "Storkøbenhavn", "1. halvår 2027"]]);
    const plan = lavAfleverPlan({ a: liste.a, kunder: [], idag: IDAG });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ slags: "emne", modtager: "s-kbh", venter: null, emne: { p: "1014000001", klasse: "A", distrikt_id: "d-kbh" } });
    // Oplyser kilden selv under 25 medarbejdere, kasseres fundet.
    const lille = mock([{ ...(GEMTE()[3] as Signal), data: { ...(GEMTE()[3] as Signal).data, medarbejdere: 12 } }]);
    expect((await loesAlle(lille))["Bruun & Hjejle"]).toBe("frafald");
    expect(lille.lager.get("bh")).toMatchObject({ behandling: "fjernet", data: { frafald: "under_25" } });
    // Uden aktiv sælger i distriktet venter emnet og vises for administrator; reklamebeskyttede ligeså.
    const uden = lavAfleverPlan({ a: liste.a.map((e) => ({ ...e, saelger_aktiv: false })), kunder: [], idag: IDAG });
    expect(uden[0]).toMatchObject({ modtager: null, venter: "Distriktet Storkøbenhavn har ingen aktiv sælger" });
    expect(lavAfleverPlan({ a: liste.a.map((e) => ({ ...e, reklame: "ja" as const })), kunder: [], idag: IDAG })[0]?.venter).toMatch(/reklamebeskyttet/);
  });

  it("DLA Piper, NRGi, Det Faglige Hus og Lån & Spar holdes der øje med, og Team Danmark er én række", async () => {
    const m = mock(GEMTE());
    const r = await loesAlle(m);
    // Selskabet med medarbejderne vælges af koden, før hjemmesiden prøves (ingen kald).
    expect([r["DLA Piper"], r["Det Faglige Hus"], r["Lån & Spar"]]).toEqual(["loest", "loest", "loest"]);
    expect([m.lager.get("dla")?.cvr, m.lager.get("dfh")?.cvr, m.lager.get("ls")?.cvr]).toEqual(["35209352", "26820146", "13538530"]);
    expect(m.lager.get("dla")).toMatchObject({ p_nummer: "1018466496", data: { valgt: "eneste selskab med navnet, når holding-, komplementar- og lignende selskaber ses bort fra – ligger i Aarhus C" } });
    // DLA Piper: virksomhedens egen side siger november 2027 – det vinder over "bygningen står færdig i maj".
    const egen = { ...(m.lager.get("dla") as Signal), id: "dla2", kilde_url: "https://denmark.dlapiper.com/da/nyhed/nyt-domicil", kilde_dato: "2025-01-23", tekst: "Flytter til nyt domicil i Aarhus i november 2027 med ca. 150 medarbejdere", data: { by: "Aarhus", periode: "2027-11" } };
    m.lager.set("dla", { ...(m.lager.get("dla") as Signal), ...samlKilder(m.lager.get("dla") as Signal, egen) });
    expect(m.lager.get("dla")).toMatchObject({ kilde_dato: "2026-04-24", data: { periode: "2027-11" } });
    expect([...m.lager.values()].filter((s) => kunneIkkeLoeses(s.data))).toEqual([]);
    const styrke = (id: string) => signalStyrke(m.lager.get(id) as Signal, IDAG);
    expect(styrke("dfh")).toBe("senere"); // udgangen af 2027 = 4. kvartal
    expect(tidspunktTekst(m.lager.get("dfh") as Signal)).toBe("4. kvartal 2027");
    expect(styrke("ls")).toBe("middel"); // byggestart er ikke indflytning: tidspunktet er ukendt
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.senere.map((e) => [e.navn, e.forventet])).toEqual([["Det Faglige Hus - A-kasse", "4. kvartal 2027"], ["DLA Piper Denmark Advokatpartnerselskab", "november 2027"], ["NRGi", "4. kvartal 2027"]]);
    expect(styrke("dla")).toBe("senere"); // november 2027 er mere end 9 måneder ude: Hold øje, også med CVR-nummeret fundet
    expect(liste.b.map((e) => e.navn)).toEqual(["LÅN & SPAR BANK A/S", "Team Danmark"]); // Hold øje: tidspunkt ukendt / ældre kilde
    expect(liste.a.map((e) => e.navn)).toEqual(["Bruun & Hjejle Advokatpartnerselskab"]);
    // To uafhængige firmaer med samme navn i hver sin landsdel er fortsat uklare – også når det ene er langt størst.
    // Efter 3 nætter uden held på hjemmesiden går fundet til administrator med det, botten har prøvet.
    const n = mock([NOVA()]);
    expect((await loesAlle(n))["Nova Byg"]).toBe("venter");
    for (const dag of ["2026-12-29", "2026-12-30", "2026-12-31"]) await loesAlle(n, async () => null, dag);
    let nova = n.lager.get("nova") as Signal;
    expect(loesStatus(nova.data).naetter).toBe(3);
    // "Behandl kendte fund igen" prøver med det samme, også et fund der er prøvet i dag – og et ekstra forsøg samme dag
    // tæller ikke som en ny nat.
    const proevet = { ...nova, data: { ...nova.data, loes: { naetter: 1, sidst: "2026-12-29", proevet: [] } } };
    expect([kanIdentificeres(proevet, "2026-12-29"), kanIdentificeres(proevet, "2026-12-29", true)]).toEqual([false, true]);
    const igen = mock([proevet]);
    await loesAlle(igen, async () => null, "2026-12-29");
    expect(loesStatus(igen.lager.get("nova")?.data).naetter).toBe(1);
    nova = n.lager.get("nova") as Signal;
    expect(kunneIkkeLoeses(nova.data)).toBe(true);
    expect((nova.data?.["loes"] as { proevet: string[] }).proevet.at(-1)).toMatch(/fandt ikke et CVR-nummer på virksomhedens egen hjemmeside/);
    expect([kanIdentificeres(nova, "2027-01-05"), kanIdentificeres(nova, "2027-01-05", true)]).toEqual([false, false]);
  });

  it("CVR-nummeret fra hjemmesiden godtages kun, når det står i den hentede tekst, er gyldigt og har et navn, der passer", async () => {
    expect(gyldigtCvr("13538530")).toBe(true);
    expect(gyldigtCvr("13538531")).toBe(false);
    expect(cvrITekst("13538530", "CVR-nr. 13 53 85 30")).toBe(true);
    expect(cvrITekst("13538530", "Tlf. 913538530")).toBe(false);
    const side = (tekst: string) => [
      { type: "server_tool_use", id: "t1", name: "web_fetch", input: { url: "https://www.lsb.dk/om" } },
      { type: "web_fetch_tool_result", tool_use_id: "t1", content: { type: "web_fetch_result", url: "https://www.lsb.dk/om", content: { title: "Om os", source: { type: "text", data: tekst } } } },
    ];
    expect(laesCvrSvar({ cvr: "13538530" }, side("Lån & Spar Bank A/S · CVR 13538530"))).toBe("13538530");
    expect(laesCvrSvar({ cvr: "13538530" }, side("Ingen numre her"))).toBeNull(); // modellens ord er ikke nok
    expect(laesCvrSvar({ cvr: "13538530" }, [])).toBeNull(); // siden blev ikke hentet
    expect(navnPasser("Lån & Spar", "LÅN & SPAR BANK A/S")).toBe(true);
    expect(navnPasser("Lån & Spar", "EG A/S")).toBe(false);
    const m = mock([NOVA()]);
    expect((await loesAlle(m, async () => "11111111"))["Nova Byg"]).toBe("frafald"); // fundet, men uden adresse i mock: ikke fundet
    expect(m.lager.get("nova")).toMatchObject({ cvr: "11111111", data: { valgt: "CVR-nummeret står på virksomhedens egen hjemmeside" } });
    // Et nummer, der tilhører en anden virksomhed, afvises – og forsøget skrives ned.
    const f = mock([NOVA()]);
    await loesAlle(f, async () => "40406093");
    expect(f.lager.get("nova")).toMatchObject({ cvr: null });
    expect((f.lager.get("nova")?.data?.["loes"] as { proevet: string[] }).proevet[0]).toMatch(/tilhører EG A\/S, som ikke passer med navnet/);
  });

  it("dubletterne fra 29/12 samles: samme sted med andre ord er én hændelse, forskellige gader eller kommuner er to", () => {
    const g = GEMTE();
    const dubletter = [
      { ...(g[3] as Signal), id: "bh2", oprettet_at: "2026-12-29T19:00:17Z", kilde_url: "https://dansk-byudvikling.dk/bh", data: { by: null, ny_by: "Nordhavn, København", periode: "2027-H1" } },
      { ...(g[4] as Signal), id: "dla2", oprettet_at: "2026-12-29T19:00:18Z", kilde_url: "https://denmark.dlapiper.com/nyt", kilde_dato: "2025-01-23", data: { by: "Aarhus", periode: "2027-11" } },
      { ...(g[5] as Signal), id: "td2", oprettet_at: "2026-12-29T19:00:19Z", kilde_url: "https://via.ritzau.dk/td", kilde_dato: "2024-09-06", data: { by: "Brøndby", ny_by: "Brøndby", periode: "2027" } },
    ];
    expect(findSamlinger([...g, ...dubletter]).map((p) => [p.behold.id, p.slet.id])).toEqual([["bh", "bh2"], ["dla", "dla2"], ["td", "td2"]]);
    // Uenige kilder: virksomhedens eget domæne vinder over "bygningen står færdig" – uanset rækkefølge og alder.
    const samlet = samlKilder(g[4] as Signal, dubletter[1] as Signal);
    expect(samlet).toMatchObject({ kilde_dato: "2026-04-24", data: { periode: "2027-11" } });
    expect(samlKilder(dubletter[1] as Signal, g[4] as Signal).data["periode"]).toBe("2027-11");
    expect([kildeNiveau(dubletter[1] as Signal, "DLA Piper"), kildeNiveau(g[4] as Signal, "DLA Piper"), kildeNiveau(g[3] as Signal, "Bruun & Hjejle")]).toEqual([1, 3, 2]);
    expect(kildeNiveau({ kilde_url: "https://via.ritzau.dk/pressemeddelelse/1/x", tekst: "Bygningen står færdig i 2027" }, "Bruun & Hjejle")).toBe(1);
    // Medarbejdernes indflytning vinder over bygningens færdiggørelse; inden for samme niveau gælder den nyeste kilde.
    const k = (o: Partial<Signal>): Signal => ({ ...(g[6] as Signal), navn: "Firma", ...o });
    expect(samlKilder(k({ kilde_url: "https://a.dk/1", kilde_dato: "2026-11-01", tekst: "Bygningen står færdig i maj 2027", data: { periode: "2027-05" } }), k({ kilde_url: "https://b.dk/1", kilde_dato: "2026-03-01", tekst: "Medarbejderne flytter ind i oktober 2027", data: { periode: "2027-10" } })).data["periode"]).toBe("2027-10");
    expect(samlKilder(k({ kilde_url: "https://a.dk/1", kilde_dato: "2026-11-01", tekst: "Flytter ind i maj 2027", data: { periode: "2027-05" } }), k({ kilde_url: "https://b.dk/1", kilde_dato: "2026-03-01", tekst: "Flytter ind i oktober 2027", data: { periode: "2027-10" } })).data["periode"]).toBe("2027-05");
    expect((samlet.data["kilder"] as { url: string }[]).map((k) => k.url)).toEqual(["https://denmark.dlapiper.com/nyt"]);
    // Enige kilder: det mest præcise tidspunkt.
    expect(samlKilder({ ...(g[0] as Signal), data: { periode: "2027" } }, { ...(g[0] as Signal), kilde_url: "https://x.dk/1", data: { periode: "2027-02" } }).data["periode"]).toBe("2027-02");
    expect(forskelligNyAdresse({ ny_by: "Brøndby" }, { ny_by: "Brøndby Sportsby" })).toBe(false);
    expect(forskelligNyAdresse({ ny_by: "Nordhavn, København" }, { ny_by: "Københavns Nordhavn" })).toBe(false);
    expect(forskelligNyAdresse({ ny_by: "Kolding" }, { ny_by: "Vejle" })).toBe(true);
    expect(forskelligNyAdresse({ ny_adresse: "Marmorvej 1, Nordhavn" }, { ny_adresse: "Orientkaj 4, Nordhavn" })).toBe(true);
    expect(forskelligNyAdresse({ ny_adresse: "Marmorvej 1, Nordhavn" }, { ny_by: "Nordhavn" })).toBe(false);
    expect(periodeGraenser("2027-MEDIO")).toEqual({ start: "2027-04-01", slut: "2027-09-30" });
  });

  it("en gammel plan, der nu er tæt på, bekræftes med én søgning – og svaret bruges kun med et link fra søgeresultaterne", () => {
    const s: Signal = { ...(GEMTE()[6] as Signal), oprettet_at: "2026-06-01T04:00:00Z", kilde_dato: "2026-05-21" };
    expect(skalBekraeftes([s], "2026-12-29", 9)).toEqual([]); // stadig mere end 9 måneder til
    expect(skalBekraeftes([s], "2027-02-01", 9).map((x) => x.id)).toEqual(["nrgi"]);
    expect(skalBekraeftes([{ ...s, data: { ...s.data, plan_tjekket: "2027-01-15" } }], "2027-02-01", 9)).toEqual([]);
    const resultat = [{ type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://nrgi.dk/nyt", page_age: "January 20, 2027" }] }];
    expect(laesBekraeftSvar({ status: "holder", kilde_url: "https://nrgi.dk/nyt" }, resultat, "2027-02-01")).toMatchObject({ status: "holder", kilde_dato: "2027-01-20" });
    expect(laesBekraeftSvar({ status: "holder", kilde_url: "https://opdigtet.dk/x" }, resultat, "2027-02-01").status).toBe("ukendt");
    expect(arbejdsdagFrem("2026-12-29", 3)).toBe("2027-01-04"); // hen over nytårsdag og weekend
  });
});
