import { describe, expect, it } from "vitest";
import { afleverTekst, arbejdsdagFrem, lavAfleverPlan } from "./aflevering";
import type { Kandidat } from "./emner";
import { bygKunderPaaVej, type KundeKonto } from "./kunder";
import { findSamlinger, kanIdentificeres, loesSignal, skalBekraeftes, type LoesDb, type SignalRettelse } from "./loes.server";
import { bygOplagte } from "./oplagte";
import { forskelligNyAdresse, periodeGraenser, signalStyrke, tidspunktTekst, type Signal } from "./signaler";
import { cvrITekst, gyldigtCvr, kunneIkkeLoeses, laesBekraeftSvar, laesCvrSvar, navnPasser, samlKilder, type MatchKandidat } from "./soegning";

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
  "Bruun & Hjejle": [{ cvr: "31808006", navn: "Bruun & Hjejle I/S", by: "København K", kilde: "cvr" }],
  "Lån & Spar": [{ cvr: "14045589", navn: "LÅN & SPAR FOND", by: "København K", kilde: "cvr" }, { cvr: "13538530", navn: "LÅN & SPAR BANK A/S", by: "København K", kilde: "cvr" }],
  "Det Faglige Hus": [{ cvr: "26820146", navn: "Det Faglige Hus - A-kasse", by: "Esbjerg Ø", kilde: "cvr" }, { cvr: "34723001", navn: "Det Faglige Hus Forsikringsagentur A/S", by: "Esbjerg", kilde: "cvr" }],
  "DLA Piper": [{ cvr: "35209352", navn: "DLA Piper Denmark Advokatpartnerselskab", by: "Aarhus C", kilde: "cvr" }],
};
const adr = (o: Partial<Kandidat>): Kandidat => ({
  p: "1", cvr: "1", navn: "x", adresse: "Vej 1", postnr: "1000", by: "København K", ansatte: 60, praecis: true, interval: null, branche: "691000", vbranche: "691000", reklame_p: false, reklame_v: false,
  distrikt_id: "d-kbh", distrikt_navn: "Storkøbenhavn", saelger: "s-kbh", saelger_navn: "Sælger København", saelger_aktiv: true, ringeliste: null, deler_adresse: null, parent_kunde: null, frafald: null, ...o,
});
const ADRESSER: Record<string, Kandidat[]> = {
  // CVR tæller ikke partnerne: adressen står med under 25 ansatte.
  "31808006": [adr({ p: "1014000001", cvr: "31808006", navn: "Bruun & Hjejle I/S", ansatte: 12 })],
  "79162728": [adr({ p: "1003199456", cvr: "79162728", navn: "Team Danmark", by: "Brøndby", distrikt_id: "d-sj", distrikt_navn: "Syd- og Midtsjælland" })],
  "41989912": [adr({ p: "1003067348", cvr: "41989912", navn: "NRGi", by: "Aarhus", distrikt_id: "d-mj", distrikt_navn: "Midtjylland" })],
};
const KONTO_EG: KundeKonto = { id: "konto-eg", cvr: "84667811", navn: "EG Danmark A/S", by: "Ballerup", postnr: "2750", kundetype: "aktiv_kunde", segment1: null, segment2: null, segment3: null, seneste_koeb: "2026-12-01", saelger_id: "ole", saelger_navn: "Ole Reher", saelger_aktiv: true, ikke_kontakt: false };

function mock(signaler: Signal[]) {
  const lager = new Map(signaler.map((s) => [s.id, s]));
  const db = {
    kandidater: async (kerne: string) => Object.entries(KANDIDATER).find(([n]) => n.toLowerCase().replace(/[^a-zæøå]+/g, " ").trim() === kerne)?.[1] ?? [],
    cvrOpslag: async () => [],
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
    cvrNavn: async (cvr: string) => (cvr === "13538530" ? "LÅN & SPAR BANK A/S" : cvr === "40406093" ? "EG A/S" : null),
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
    expect(m.lager.get("bh")).toMatchObject({ cvr: "31808006", p_nummer: "1014000001" });
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.a.map((e) => [e.navn, e.distrikt_navn, e.forventet])).toEqual([["Bruun & Hjejle I/S", "Storkøbenhavn", "1. halvår 2027"]]);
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
    // Navnet er ikke entydigt: botten skal selv finde CVR-nummeret. Indtil da vises intet for administrator.
    expect([r["DLA Piper"], r["Det Faglige Hus"], r["Lån & Spar"]]).toEqual(["venter", "venter", "venter"]);
    expect([...m.lager.values()].filter((s) => kunneIkkeLoeses(s.data))).toEqual([]);
    const styrke = (id: string) => signalStyrke(m.lager.get(id) as Signal, IDAG);
    expect(styrke("dfh")).toBe("senere"); // udgangen af 2027 = 4. kvartal
    expect(tidspunktTekst(m.lager.get("dfh") as Signal)).toBe("4. kvartal 2027");
    expect(styrke("ls")).toBe("middel"); // byggestart er ikke indflytning: tidspunktet er ukendt
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.senere.map((e) => [e.navn, e.forventet])).toEqual([["NRGi", "4. kvartal 2027"]]);
    expect(liste.b.map((e) => e.navn)).toEqual(["Team Danmark"]); // ældre kilde: tjek status
    expect(liste.a.map((e) => e.navn)).toEqual(["Bruun & Hjejle I/S"]);
    // Efter 3 nætter uden held på hjemmesiden går fundet til administrator med det, botten har prøvet.
    for (const dag of ["2026-12-30", "2026-12-31", "2027-01-04"]) await loesAlle(m, async () => null, dag);
    const dla = m.lager.get("dla") as Signal;
    expect(kunneIkkeLoeses(dla.data)).toBe(true);
    expect((dla.data?.["loes"] as { proevet: string[] }).proevet.at(-1)).toMatch(/fandt ikke et CVR-nummer på virksomhedens egen hjemmeside/);
    expect(kanIdentificeres(dla, "2027-01-05")).toBe(false);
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
    const m = mock(GEMTE());
    expect((await loesAlle(m, async (s) => (s.id === "ls" ? "13538530" : s.id === "dla" ? "40406093" : null)))["Lån & Spar"]).toBe("frafald"); // fundet, men uden adresse i mock: ikke fundet
    // Et nummer, der tilhører en anden virksomhed, afvises – og forsøget skrives ned.
    expect(m.lager.get("dla")).toMatchObject({ cvr: null });
    expect((m.lager.get("dla")?.data?.["loes"] as { proevet: string[] }).proevet[0]).toMatch(/tilhører EG A\/S, som ikke passer med navnet/);
  });

  it("dubletterne fra 29/12 samles: samme sted med andre ord er én hændelse, forskellige gader eller kommuner er to", () => {
    const g = GEMTE();
    const dubletter = [
      { ...(g[3] as Signal), id: "bh2", oprettet_at: "2026-12-29T19:00:17Z", kilde_url: "https://dansk-byudvikling.dk/bh", data: { by: null, ny_by: "Nordhavn, København", periode: "2027-H1" } },
      { ...(g[4] as Signal), id: "dla2", oprettet_at: "2026-12-29T19:00:18Z", kilde_url: "https://denmark.dlapiper.com/nyt", kilde_dato: "2025-01-23", data: { by: "Aarhus", periode: "2027-11" } },
      { ...(g[5] as Signal), id: "td2", oprettet_at: "2026-12-29T19:00:19Z", kilde_url: "https://via.ritzau.dk/td", kilde_dato: "2024-09-06", data: { by: "Brøndby", ny_by: "Brøndby", periode: "2027" } },
    ];
    expect(findSamlinger([...g, ...dubletter]).map((p) => [p.behold.id, p.slet.id])).toEqual([["bh", "bh2"], ["dla", "dla2"], ["td", "td2"]]);
    // Uenige kilder: den nyeste kildes tidspunkt gælder, og den anden kilde gemmes.
    const samlet = samlKilder(g[4] as Signal, dubletter[1] as Signal);
    expect(samlet).toMatchObject({ kilde_dato: "2026-04-24", data: { periode: "2027-05" } });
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
