import { describe, expect, it } from "vitest";
import { afleverStatus, arbejdsdagFrem, erLagtTilSide, lavAfleverPlan, lokalBesked } from "./aflevering";
import type { Kandidat } from "./emner";
import { anvendKontrol, erKontrolleret, htmlTilTekst, kontrolRaekkefoelge, kontrolSvarSchema, kontrolTilstand, REKLAME_SAELGER_TEKST, type KontrolSvar } from "./kontrol";
import { kontrollerSignal } from "./kontrol.server";
import { bygKunderPaaVej, type KundeKonto, type LokalSaelger } from "./kunder";
import { findSamlinger, kanIdentificeres, loesSignal, skalBekraeftes, type LoesDb, type SignalRettelse } from "./loes.server";
import { tidspunktStart } from "./godkend-visning";
import { bygOplagte } from "./oplagte";
import { aeldreKilde, emneKlasse, forfinPeriode, forskelligNyAdresse, periodeGraenser, samlEmner, signalStyrke, tidspunktTekst, tolkTidspunkt, udenKildedato, type Signal } from "./signaler";
import { findMatch } from "./soeg-motor.server";
import { cvrITekst, erDelAfNavn, gyldigtCvr, kildeNiveau, kunneIkkeLoeses, laesBekraeftSvar, laesCvrSvar, loesStatus, navnPasser, navneStamme, samlKilder, type MatchKandidat } from "./soegning";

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
  // Søgningen 30/12 afleverede det afkortede navn "Brand Group"; kunden hedder Alm. Brand Forsikring A/S.
  "Brand Group": [{ cvr: "45028275", navn: "Brand Institute Group A/S", by: "Aarhus C", postnr: "8000", kilde: "cvr" }],
  "Alm Brand": [
    { cvr: "77333517", navn: "ALM. BRAND A/S", by: "København Ø", postnr: "2100", kilde: "crm", kunde: false, id: "emne-ab" },
    { cvr: "10526949", navn: "Alm. Brand Forsikring A/S", by: "København Ø", postnr: "2100", kilde: "crm", kunde: true, id: "konto-ab" },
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
  "12655681": [adr({ p: "1002928671", cvr: "12655681", navn: "BEUMER Group A/S", by: "Aarhus N", postnr: "8200", ansatte: 400, distrikt_id: "d-mj", distrikt_navn: "Midtjylland", saelger: "s-mj", saelger_navn: "Sælger Aarhus" })],
  "41989912": [adr({ p: "1003067348", cvr: "41989912", navn: "NRGi", by: "Aarhus", distrikt_id: "d-mj", distrikt_navn: "Midtjylland" })],
};
const KONTO_AB: KundeKonto = { id: "konto-ab", cvr: "10526949", navn: "Alm. Brand Forsikring A/S", by: "København Ø", postnr: "2100", kundetype: "aktiv_kunde", segment1: null, segment2: null, segment3: "30 [Koncern og Kædeaftaler]", seneste_koeb: "2026-12-10", saelger_id: "mads", saelger_navn: "Mads Lund", saelger_aktiv: true, ikke_kontakt: false };
const KONTO_EG: KundeKonto = { id: "konto-eg", cvr: "84667811", navn: "EG Danmark A/S", by: "Ballerup", postnr: "2750", kundetype: "aktiv_kunde", segment1: null, segment2: null, segment3: null, seneste_koeb: "2026-12-01", saelger_id: "ole", saelger_navn: "Ole Reher", saelger_aktiv: true, ikke_kontakt: false };

function mock(signaler: Signal[]) {
  const lager = new Map(signaler.map((s) => [s.id, s]));
  const db = {
    kandidater: async (kerne: string) => Object.entries(KANDIDATER).find(([n]) => n.toLowerCase().replace(/[^a-zæøå]+/g, " ").trim() === kerne)?.[1] ?? [],
    cvrOpslag: async () => [],
    cvrAnsatte: async (cvr: string[]) => new Map(cvr.filter((c) => ANSATTE[c] != null).map((c) => [c, ANSATTE[c] as number])),
    kundeCvr: async (cvr: string[]) => new Set(cvr.filter((c) => c === "84667811" || c === "10526949")),
    kundekonti: async (cvr: string) => (cvr === "84667811" ? [KONTO_EG] : cvr === "10526949" ? [KONTO_AB] : []),
    distrikt: async (_postnr: string | null, by: string | null) => (by === "Aarhus" ? { distrikt_id: "d-mj", distrikt_navn: "Midtjylland" } : by === "København" ? { distrikt_id: "d-kbh", distrikt_navn: "Storkøbenhavn" } : null),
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
/** Fundet er kontrolleret mod kilden (ellers må det ikke afleveres). */
const tjekket = (s: Signal): Signal => ({ ...s, data: { ...s.data, kontrol: { at: IDAG, sikker: true, begrundelse: null } } });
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
    // Et fund, der ikke er kontrolleret, afleveres aldrig.
    const ukontrolleret = bygKunderPaaVej({ signaler: [...m.lager.values()], konti: [KONTO_EG], idag: IDAG, kam: () => null });
    expect(ukontrolleret[0]?.kontrol).toBe("mangler");
    expect(lavAfleverPlan({ a: [], kunder: ukontrolleret, idag: IDAG })).toEqual([]);
    const kunder = bygKunderPaaVej({ signaler: [...m.lager.values()].map(tjekket), konti: [KONTO_EG], idag: IDAG, kam: () => null });
    expect(kunder.map((k) => [k.navn, k.tidspunkt, k.konti[0]?.ansvarlig?.navn])).toEqual([["EG", "februar 2027", "Ole Reher"]]);
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect([...liste.a, ...liste.b, ...liste.senere].some((e) => e.cvr === "84667811")).toBe(false);
    const plan = lavAfleverPlan({ a: liste.a, kunder, idag: IDAG });
    const post = plan.find((p) => p.slags === "kunde");
    expect(post).toMatchObject({ navn: "EG", modtager: "ole", modtager_navn: "Ole Reher", company_id: "konto-eg", venter: null, dato: "2027-01-04" });
    expect(post?.emne).toBeUndefined();
    expect(afleverStatus({ tilstand: "ville", modtager_navn: "Ole Reher", forklaring: null, opdateret_at: "2026-12-29T06:00:00Z" })).toBe("Ville være sendt til Ole Reher");
    expect(afleverStatus({ tilstand: "afleveret", modtager_navn: "Ole Reher", forklaring: null, opdateret_at: "2027-01-04T06:00:00Z" })).toBe("Afleveret til Ole Reher 4. januar");
  });

  it("Bruun & Hjejle er ét emne, handl nu, i Storkøbenhavn – under 25 ansatte i CVR kasserer ikke et stærkt signal", async () => {
    const m = mock(GEMTE());
    expect((await loesAlle(m))["Bruun & Hjejle"]).toBe("loest");
    // Selskabet med medarbejderne: Advokatpartnerselskabet (331 ansatte), ikke I/S'et (0) eller Komplementar-selskabet.
    expect(m.lager.get("bh")).toMatchObject({ cvr: "37975192", p_nummer: "1014000001" });
    expect(m.lager.get("bh")?.data?.["valgt"]).toBe("flest ansatte ifølge CVR (331 mod 0) blandt 2 selskaber med navnet");
    expect(lavAfleverPlan({ a: bygOplagte({ signaler: [...m.lager.values()].filter((s) => s.id === "bh"), penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG }).a, kunder: [], idag: IDAG })).toEqual([]);
    const liste = bygOplagte({ signaler: [...m.lager.values()].filter((s) => s.id === "bh").map(tjekket), penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.a.map((e) => [e.navn, e.distrikt_navn, e.forventet])).toEqual([["Bruun & Hjejle Advokatpartnerselskab", "Storkøbenhavn", "1. halvår 2027"]]);
    const plan = lavAfleverPlan({ a: liste.a, kunder: [], idag: IDAG });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ slags: "emne", modtager: "s-kbh", venter: null, emne: { p: "1014000001", klasse: "A", distrikt_id: "d-kbh" } });
    // Oplyser kilden selv under 25 medarbejdere, kasseres fundet.
    const lille = mock([{ ...(GEMTE()[3] as Signal), data: { ...(GEMTE()[3] as Signal).data, medarbejdere: 12 } }]);
    expect((await loesAlle(lille))["Bruun & Hjejle"]).toBe("frafald");
    expect(lille.lager.get("bh")).toMatchObject({ behandling: "fjernet", data: { frafald: "under_25" } });
    // Uden aktiv sælger i distriktet lægges emnet til side med en kort årsag og prøves igen hver nat.
    const uden = lavAfleverPlan({ a: liste.a.map((e) => ({ ...e, saelger_aktiv: false })), kunder: [], idag: IDAG });
    expect(uden[0]).toMatchObject({ modtager: null, venter: "Distriktet Storkøbenhavn har ingen aktiv sælger" });
    expect(erLagtTilSide({ tilstand: "ville", forklaring: uden[0]?.venter ?? null })).toBe(true);
    expect(afleverStatus({ tilstand: "venter", modtager_navn: null, forklaring: uden[0]?.venter ?? null, opdateret_at: "2026-12-29T06:00:00Z" })).toBe("Lagt til side: Distriktet Storkøbenhavn har ingen aktiv sælger. Prøves igen hver nat.");
    // Reklamebeskyttede emner afleveres også til sælgeren – med teksten på emnet (og dermed i oplægget).
    const rek = lavAfleverPlan({ a: liste.a.map((e) => ({ ...e, reklame: "ja" as const })), kunder: [], idag: IDAG })[0];
    expect(rek).toMatchObject({ modtager: "s-kbh", venter: null });
    expect(rek?.grund).toBe("Får nyt kontordomicil i Københavns Nordhavn; indflytning forventes i første halvår af 2027. Reklamebeskyttet: brug netværket, ikke kold opringning.");
    expect((rek?.emne as { grund: string }).grund).toContain(REKLAME_SAELGER_TEKST);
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
    expect(styrke("dfh")).toBe("senere"); // udgangen af 2027 = slutningen af året (december)
    expect(tidspunktTekst(m.lager.get("dfh") as Signal)).toBe("slutningen af 2027");
    expect(styrke("ls")).toBe("middel"); // byggestart er ikke indflytning: tidspunktet er ukendt
    const liste = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: IDAG });
    expect(liste.senere.map((e) => [e.navn, e.forventet])).toEqual([["Det Faglige Hus - A-kasse", "slutningen af 2027"], ["DLA Piper Denmark Advokatpartnerselskab", "november 2027"], ["NRGi", "slutningen af 2027"]]);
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
    expect(skalBekraeftes([s], "2027-02-01", 9)).toEqual([]); // udgangen af 2027 er december: stadig over 9 måneder til
    expect(skalBekraeftes([s], "2027-03-01", 9).map((x) => x.id)).toEqual(["nrgi"]);
    expect(skalBekraeftes([{ ...s, data: { ...s.data, plan_tjekket: "2027-01-15" } }], "2027-03-01", 9)).toEqual([]);
    const resultat = [{ type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://nrgi.dk/nyt", page_age: "January 20, 2027" }] }];
    expect(laesBekraeftSvar({ status: "holder", kilde_url: "https://nrgi.dk/nyt" }, resultat, "2027-02-01")).toMatchObject({ status: "holder", kilde_dato: "2027-01-20" });
    expect(laesBekraeftSvar({ status: "holder", kilde_url: "https://opdigtet.dk/x" }, resultat, "2027-02-01").status).toBe("ukendt");
    expect(arbejdsdagFrem("2026-12-29", 3)).toBe("2027-01-04"); // hen over nytårsdag og weekend
  });
});

/**
 * Facit for fundene fra 29.-30. december med kunstige svar fra kontrollanten (dags dato 30/12-2026). Fundene er dem, der
 * ligger i databasen; svarene er det, kontrollanten ville læse i kilderne. Ingen kald til Claude.
 */
describe("Facit: fundene fra 29.-30. december med kontrollantens svar", () => {
  const I2 = "2026-12-30";
  const svar = (o: Record<string, unknown>): KontrolSvar => kontrolSvarSchema.parse({ sikker: true, allerede_sket: "nej", arbejdsplads: "ja", ...o });
  const side = (dato: string) => `Udgivet: ${dato}\n${"Artiklens tekst om virksomhedens nye lokaler. ".repeat(20)}`;
  /** Kører kontrollen af ét fund med et kunstigt svar: serveren "henter" siden, og modellen svarer med skemaet. */
  const kontroller = async (m: ReturnType<typeof mock>, id: string, k: Record<string, unknown>, tekst: string | null) =>
    kontrollerSignal(m.lager.get(id) as Signal, m.db, {
      idag: I2, soegninger: 1, hentSide: async () => tekst,
      spoerg: async () => ({ input: { sikker: true, allerede_sket: "nej", arbejdsplads: "ja", ...k }, indhold: [], overGraense: false }),
    });
  const BRAND = (): Signal => sig({ id: "brand", navn: "Brand Group", type: "sammenlaegning", kilde_dato: "2026-12-19", oprettet_at: "2026-12-30T04:20:00Z", tekst: "Samler op mod 300 medarbejdere fra flere adresser i nyt kontorhus i Aarhus; byggeriet ventes færdigt omkring jul 2027", data: { by: "Aarhus", ny_by: "Byporten ved Viborgvej, Aarhus", medarbejdere: 300, forslag: [{ cvr: "45028275", navn: "Brand Institute Group A/S", by: "Aarhus C" }] } });
  const BEUMER = (): Signal => sig({ id: "beumer", navn: "BEUMER Group A/S", cvr: "12655681", p_nummer: "1002928671", type: "ombygning", kilde_dato: null, oprettet_at: "2026-12-30T04:21:00Z", tekst: "Ny kontorbygning med op til 265 pladser i Skejby, koblet til det eksisterende domicil; aflevering planlagt tidlig sommer 2027", data: { by: "Aarhus", ny_by: "Skejby, Aarhus" } });
  const GF = (): Signal => sig({ id: "gf", navn: "GF Forsikring", cvr: "26231418", p_nummer: "1003020230", planlagt: null, kilde_dato: "2024-06-14", oprettet_at: "2026-12-30T04:22:00Z", tekst: "Har indgået lejekontrakt på nyt kontor i Cortex Park i Odense, med indflytning forventet i 2026", data: { by: "Odense", periode: "2026" } });
  const EG = (): Signal => sig({ id: "eg", navn: "EG", cvr: "84667811", company_id: "konto-eg", type: "flytning", kilde_dato: "2026-12-18", tekst: "Flytter hovedkontor fra Ballerup til Marmorvej 1 i Nordhavn i februar 2027, med cirka 250 medarbejdere", data: { by: "Ballerup", kunde: true, periode: "2027-02", ny_adresse: "Marmorvej 1 (Marmormolen), Nordhavn, København", medarbejdere: 250 } });
  const NORCONSULT = (): Signal => sig({ id: "nor", navn: "Norconsult", cvr: "77355413", company_id: "konto-nor", type: "flytning", kilde_dato: "2026-12-23", oprettet_at: "2026-12-30T04:23:00Z", tekst: "Har lejet sjette etage i nyt kontorhus i Esbjerg og forventer at flytte ind i januar 2028", data: { kunde: true, periode: "2028-01", ny_by: "Esbjerg" } });
  const kam = (navn: string) => () => ({ id: navn.toLowerCase().split(" ")[0] ?? "", navn, aktiv: true });
  const lokal = (id: string, navn: string, distrikt: string): LokalSaelger => ({ id, navn, aktiv: true, distrikt_navn: distrikt });

  it("tidspunkter oversættes i koden: årstider, højtider og løse udtryk – regnet fra artiklens dato", () => {
    const p = (t: string, basis = "2026-12-19") => { const r = tolkTidspunkt(t, basis); return r && ("periode" in r ? r.periode : r.dato); };
    expect([p("tidlig sommer 2027"), p("begyndelsen af sommeren 2027"), p("sommeren 2027"), p("omkring jul 2027"), p("ultimo 2027")]).toEqual(["2027-06", "2027-06", "2027-SOMMER", "2027-12", "2027-ULTIMO"]);
    expect([p("til jul næste år"), p("sidst på året", "2026-06-01"), p("årsskiftet 2027/28"), p("primo 2027"), p("medio 2027")]).toEqual(["2027-12", "2026-ULTIMO", "2027-12", "2027-K1", "2027-MEDIO"]);
    expect([p("foråret 2027"), p("efteråret 2027"), p("tidligt forår 2027"), p("vinteren 2027/28"), p("ultimo marts 2027"), p("primo maj 2027")]).toEqual(["2027-K2", "2027-K4", "2027-03", "2027-VINTER", "2027-03", "2027-05"]);
    expect([p("januar 2028"), p("første halvår af 2027"), p("3. kvartal 2027"), p("i løbet af 2027"), p("1. marts 2027"), p("til maj", "2026-12-19"), p("snart")]).toEqual(["2028-01", "2027-H1", "2027-K3", "2027", "2027-03-01", "2027-05", null]);
    expect([periodeGraenser("2027-SOMMER"), periodeGraenser("2027-VINTER")]).toEqual([{ start: "2027-06-01", slut: "2027-08-31" }, { start: "2027-12-01", slut: "2028-02-29" }]);
    expect(tidspunktTekst({ haendelse_dato: null, data: { periode: "2027-SOMMER" } })).toBe("sommeren 2027");
  });

  it("'Brand Group' er Alm. Brand Forsikring A/S: 300 medarbejdere, december 2027, KAM Claus Wolsing og besked til sælgeren i Aarhus – tidligst marts 2027", async () => {
    const m = mock([BRAND()]);
    // Det afkortede navn holdes op mod navnene, men en delvis kobling må ikke bruges, før kontrollanten har bekræftet navnet.
    expect([erDelAfNavn("brand group", "alm brand group"), navneStamme("alm brand group"), navneStamme("novo group")]).toEqual([true, "alm brand", null]);
    expect((await findMatch({ virksomhed: "Brand Group", by: "Aarhus" }, m.db)).slags).toBe("uklar");
    expect((await findMatch({ virksomhed: "Alm. Brand Group", by: "Aarhus" }, m.db)).slags).toBe("uklar");
    expect((await loesAlle(m, null, I2))["Brand Group"]).toBe("venter");
    const log = await kontroller(m, "brand", { navn: "Alm. Brand Group", haendelse: "Samler op mod 300 medarbejdere fra flere adresser i et nyt kontorhus i Aarhus", til_by: "Aarhus", til_adresse: "Byporten ved Viborgvej", medarbejdere: 300, tidspunkt_tekst: "omkring jul 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja", artikel_dato: "2026-12-19" }, side("2026-12-19"));
    expect(log).toMatchObject({ udfald: "kontrolleret", note: "fuldt navn: Alm. Brand Group" });
    expect(m.lager.get("brand")).toMatchObject({ navn: "Alm. Brand Group", data: { periode: "2027-12", medarbejdere: 300, ny_by: "Aarhus", distrikt_navn: "Midtjylland", kontrol: { sikker: true, navn_foer: "Brand Group" } } });
    // Nu er navnet bekræftet: den eneste nuværende kunde i koncernen vælges, ikke emnet ALM. BRAND A/S.
    expect((await loesAlle(m, null, I2))["Alm. Brand Group"]).toBe("loest");
    const s = m.lager.get("brand") as Signal;
    expect(s).toMatchObject({ cvr: "10526949", company_id: "konto-ab", data: { kunde: true, valgt: "eneste nuværende kunde i koncernen – det fulde navn er bekræftet i kilden" } });
    expect(tidspunktTekst(s)).toBe("december 2027");
    // Mere end 9 måneder til: fundet ligger i hukommelsen og giver hverken opgave eller besked.
    const byg = (idag: string) => bygKunderPaaVej({ signaler: [s], konti: [KONTO_AB], idag, kam: kam("Claus Wolsing"), lokal: () => lokal("s-mj", "Sælger Aarhus", "Midtjylland") });
    expect([signalStyrke(s, I2), signalStyrke(s, "2027-02-28"), signalStyrke(s, "2027-03-01")]).toEqual(["senere", "senere", "staerk"]);
    expect(lavAfleverPlan({ a: [], kunder: byg("2027-02-28"), idag: "2027-02-28" })).toEqual([]);
    const plan = lavAfleverPlan({ a: [], kunder: byg("2027-03-01"), idag: "2027-03-01" });
    expect(plan.map((x) => [x.slags, x.modtager_navn, x.company_id])).toEqual([["kunde", "Claus Wolsing", "konto-ab"], ["besked", "Sælger Aarhus", "konto-ab"]]);
    expect(plan[1]?.tekst).toBe("Alm. Brand Group: samler op mod 300 medarbejdere fra flere adresser i et nyt kontorhus i Aarhus (december 2027). Claus Wolsing har opgaven. Tal sammen.");
    expect(plan[1]).toMatchObject({ noegle: "besked|brand|s-mj", note: "Claus Wolsing har opgaven. Tal sammen.", distrikt_navn: "Midtjylland", venter: null });
    // Samme hændelse giver aldrig to beskeder til samme person: nøglen er den samme næste nat.
    expect(lavAfleverPlan({ a: [], kunder: byg("2027-03-02"), idag: "2027-03-02" }).map((x) => x.noegle)).toEqual(plan.map((x) => x.noegle));
    // Er KAM og den lokale sælger samme person, sendes kun opgaven; uden en aktiv lokal sælger ligeså.
    const samme = bygKunderPaaVej({ signaler: [s], konti: [KONTO_AB], idag: "2027-03-01", kam: kam("Claus Wolsing"), lokal: () => lokal("claus", "Claus Wolsing", "Syd- og Midtsjælland") });
    expect(lavAfleverPlan({ a: [], kunder: samme, idag: "2027-03-01" }).map((x) => x.slags)).toEqual(["kunde"]);
    const ingen = bygKunderPaaVej({ signaler: [s], konti: [KONTO_AB], idag: "2027-03-01", kam: kam("Claus Wolsing"), lokal: () => ({ ...lokal("s-mj", "Sælger Aarhus", "Midtjylland"), aktiv: false }) });
    expect(lavAfleverPlan({ a: [], kunder: ingen, idag: "2027-03-01" }).map((x) => x.slags)).toEqual(["kunde"]);
    // Kunde uden KAM: kontoens sælger får opgaven, og ingen får en besked ved siden af.
    const udenKam = bygKunderPaaVej({ signaler: [s], konti: [KONTO_AB], idag: "2027-03-01", kam: () => null, lokal: () => lokal("s-mj", "Sælger Aarhus", "Midtjylland") });
    expect(lavAfleverPlan({ a: [], kunder: udenKam, idag: "2027-03-01" }).map((x) => [x.slags, x.modtager_navn])).toEqual([["kunde", "Mads Lund"]]);
  });

  it("BEUMER Group er et oplagt emne nu i distriktet for Aarhus: 'tidlig sommer 2027' er juni 2027, og færdigt byggeri tæller, når virksomheden selv bruger bygningen", async () => {
    const m = mock([BEUMER()]);
    const foer = bygOplagte({ signaler: [...m.lager.values()], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: I2 });
    expect([...foer.a, ...foer.senere].map((e) => e.navn)).toEqual([]); // uden dato på kilden og uden tidspunkt: ikke oplagt
    await kontroller(m, "beumer", { navn: "BEUMER Group A/S", haendelse: "Bygger ny kontorbygning med op til 265 pladser i Skejby ved det nuværende domicil", til_by: "Aarhus", til_adresse: "Skejby", tidspunkt_tekst: "tidlig sommer 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja", artikel_dato: "2026-11-12" }, side("2026-11-12"));
    const s = m.lager.get("beumer") as Signal;
    expect(s).toMatchObject({ kilde_dato: "2026-11-12", planlagt: true, data: { periode: "2027-06" } });
    expect([tidspunktTekst(s), signalStyrke(s, I2)]).toEqual(["juni 2027", "staerk"]);
    const liste = bygOplagte({ signaler: [s], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: I2 });
    expect(liste.a.map((e) => [e.navn, e.distrikt_navn, e.forventet, e.kontrol])).toEqual([["BEUMER Group A/S", "Midtjylland", "juni 2027", "ok"]]);
    expect(lavAfleverPlan({ a: liste.a, kunder: [], idag: I2 })[0]).toMatchObject({ slags: "emne", modtager: "s-mj", modtager_navn: "Sælger Aarhus", venter: null });
    // Artiklens dato bruges kun, når den står i den hentede tekst – og byggestart er aldrig indflytning.
    const u = anvendKontrol(BEUMER(), svar({ tidspunkt_tekst: "tidlig sommer 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja", artikel_dato: "2026-11-12" }), { idag: I2, kildetekst: "Ingen dato her" });
    expect(u.rettelse).toMatchObject({ kilde_dato: null, data: { dato_ubekraeftet: "2026-11-12" } });
    const start = anvendKontrol(BEUMER(), svar({ tidspunkt_tekst: "foråret 2027", tidspunkt_gaelder: "byggestart" }), { idag: I2, kildetekst: null });
    expect(start.rettelse.data).toMatchObject({ byggestart: "2027-K2" });
    expect(start.rettelse.data["periode"]).toBeUndefined();
    const udlejes = anvendKontrol(BEUMER(), svar({ tidspunkt_tekst: "juni 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "nej" }), { idag: I2, kildetekst: null });
    expect(udlejes.rettelse.data["periode"]).toBeUndefined();
  });

  it("GF Forsikring frafalder som allerede sket (oktober 2026) – også når kun perioden viser det", async () => {
    const m = mock([GF()]);
    expect(await kontroller(m, "gf", { navn: "GF Forsikring", tidspunkt_tekst: "oktober 2026", tidspunkt_gaelder: "indflytning", allerede_sket: "ja" }, side("2024-06-14"))).toMatchObject({ udfald: "allerede_sket" });
    expect(m.lager.get("gf")).toMatchObject({ behandling: "fjernet", planlagt: false, data: { frafald: "allerede_sket", periode: "2026-10" } });
    expect(anvendKontrol(GF(), svar({ tidspunkt_tekst: "oktober 2026", allerede_sket: "ukendt" }), { idag: I2, kildetekst: null }).frafald).toBe("allerede_sket");
    expect(anvendKontrol(GF(), svar({ arbejdsplads: "nej" }), { idag: I2, kildetekst: null }).frafald).toBe("ikke_arbejdsplads");
  });

  it("DLA Piper beholder november fra egen kilde og 150 medarbejdere, når kontrollen kun nævner færdigt byggeri i maj", () => {
    const egen = { url: "https://denmark.dlapiper.com/nyt-domicil", dato: "2025-01-23", tidspunkt: "november 2027", tekst: "Flytter ind i Aarhus i november 2027 med ca. 150 medarbejdere" };
    const s = sig({ id: "dla", navn: "DLA Piper", cvr: "35209352", p_nummer: "1018466496", tekst: "Bygningen står færdig i maj 2027", data: { periode: "2027-05", kilder: [
      { url: "https://anden.dk/dla", dato: "2026-12-01", tidspunkt: "september 2027", tekst: "Flytter ind i september 2027" }, egen,
    ] } });
    const k = svar({ haendelse: "Får kontorer i bygningen, der står færdig i maj 2027", tidspunkt_tekst: "maj 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja" });
    const r = anvendKontrol(s, k, { idag: I2, kildetekst: null });
    const efter = { ...s, ...r.rettelse };
    expect(r.frafald).toBeNull();
    expect(r.rettelse.data).toMatchObject({ periode: "2027-11", faerdigt: "2027-05", medarbejdere: 150 });
    expect(r.rettelse.tekst).toContain("november 2027");
    expect(r.rettelse.tekst).toContain("150 medarbejdere");
    expect(r.rettelse.tekst).not.toContain("maj 2027");
    expect([tidspunktTekst(efter), signalStyrke(efter, I2)]).toEqual(["november 2027", "senere"]);
    const liste = bygOplagte({ signaler: [efter], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: I2 });
    expect([liste.a.length, liste.senere[0]?.forventet]).toEqual([0, "november 2027"]);
    // Også kendt indflytning direkte på fundet og præcis dato i kilderne bevares.
    const kendt = { ...s, tekst: egen.tekst, data: { periode: "2027-11", medarbejdere: 150 } };
    expect(anvendKontrol(kendt, k, { idag: I2, kildetekst: null }).rettelse.data["periode"]).toBe("2027-11");
    const dato = { ...s, data: { kilder: [{ ...egen, tidspunkt: "15. november 2027" }] } };
    expect(anvendKontrol(dato, k, { idag: I2, kildetekst: null }).rettelse.haendelse_dato).toBe("2027-11-15");
    // En kontrol, der selv oplyser indflytning, vinder stadig; uden anden tid bruges færdigt byggeri.
    expect(anvendKontrol(kendt, { ...k, tidspunkt_gaelder: "indflytning" }, { idag: I2, kildetekst: null }).rettelse.data["periode"]).toBe("2027-05");
    expect(anvendKontrol({ ...s, data: {} }, k, { idag: I2, kildetekst: null }).rettelse.data["periode"]).toBe("2027-05");
    // Kendt antal skal også følge med, når kontrolteksten ikke nævner det og tiden ikke ændres.
    expect(anvendKontrol(kendt, { ...k, tidspunkt_gaelder: "indflytning" }, { idag: I2, kildetekst: null }).rettelse.tekst).toContain("150 medarbejdere");
  });

  it("et fund, der er fjernet som allerede sket, afleveres aldrig – et andet gyldigt fund bærer emnet alene", () => {
    // Sikkert kontrolleret med en periode i fremtiden, men fjernet af kontrollen (som STS Biler 31/12).
    const r = anvendKontrol(BEUMER(), svar({ tidspunkt_tekst: "tidlig sommer 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja" }), { idag: I2, kildetekst: null });
    const god = { ...BEUMER(), ...r.rettelse };
    const penheder = ADRESSER["12655681"] ?? [];
    const plan = (signaler: Signal[]) => lavAfleverPlan({ a: bygOplagte({ signaler, penheder, regler: [], beslutninger: [], idag: I2 }).a, kunder: [], idag: I2 });
    expect(plan([god])).toHaveLength(1);
    const fjernet: Signal = { ...god, behandling: "fjernet", data: { ...god.data, frafald: "allerede_sket" } };
    expect(signalStyrke(fjernet, I2)).toBe("staerk"); // styrken alene stopper det ikke – reglen gør
    expect(plan([fjernet])).toEqual([]);
    expect(plan([{ ...god, behandling: "fjernet" }])).toEqual([]);
    expect(plan([{ ...god, data: { ...god.data, frafald: "dublet" } }])).toEqual([]);
    expect(samlEmner([fjernet], I2)).toEqual([]);
    // Samme virksomhed har også et gyldigt fund: emnet står på det alene.
    const andet = { ...god, id: "beumer2" };
    const p = plan([fjernet, andet]);
    expect(p).toHaveLength(1);
    expect(p[0]?.signal_ids).toEqual(["beumer2"]);
  });

  it("slutningen af året er december, ikke 1. oktober: afleveres fra 1. marts – 4. kvartal er uændret", () => {
    expect(periodeGraenser("2027-ULTIMO")).toEqual({ start: "2027-12-01", slut: "2027-12-31" });
    const p = (t: string, basis = "2026-12-19") => { const x = tolkTidspunkt(t, basis); return x && ("periode" in x ? x.periode : x.dato); };
    expect([p("slutningen af 2027"), p("ultimo 2027"), p("udgangen af 2027"), p("inden udgangen af 2027"), p("sidst på året", "2027-02-01")]).toEqual(["2027-ULTIMO", "2027-ULTIMO", "2027-ULTIMO", "2027-ULTIMO", "2027-ULTIMO"]);
    expect([p("4. kvartal 2027"), p("efteråret 2027"), p("årsskiftet 2027/28"), p("sent i 2027")]).toEqual(["2027-K4", "2027-K4", "2027-12", "2027-K4"]);
    // Gemte fund med 4. kvartal, hvor sætningen selv siger slutningen/ultimo/udgangen af netop det år, regnes som december.
    expect([forfinPeriode("2027-K4", "Forventet indflytning i slutningen af 2027"), forfinPeriode("2027-K4", "Færdig ved udgangen af 2027"), forfinPeriode("2027-K4", "Flytter ind ultimo 2027")]).toEqual(["2027-ULTIMO", "2027-ULTIMO", "2027-ULTIMO"]);
    expect([forfinPeriode("2027-K4", "Flytter ind i 4. kvartal 2027"), forfinPeriode("2027-K4", "Aftalen blev indgået i slutningen af 2026; indflytning i efteråret 2027"), forfinPeriode("2027-K3", "i slutningen af 2027")]).toEqual(["2027-K4", "2027-K4", "2027-K3"]);
    const s = (tekst: string, periode: string) => sig({ id: "p", navn: "Persolit", cvr: "55708118", type: "flytning", tekst, data: { periode } });
    const slut = s("Flytter hovedkontoret fra Munkebo til Langeskov med forventet indflytning i slutningen af 2027", "2027-K4");
    expect([tidspunktTekst(slut), tidspunktStart(tidspunktTekst(slut))]).toEqual(["slutningen af 2027", "2027-12-01"]);
    expect([signalStyrke(slut, "2026-12-31"), signalStyrke(slut, "2027-02-28"), signalStyrke(slut, "2027-03-01")]).toEqual(["senere", "senere", "staerk"]);
    const k4 = s("Flytter hovedkontoret til Langeskov i 4. kvartal 2027", "2027-K4");
    expect([tidspunktTekst(k4), signalStyrke(k4, "2026-12-30"), signalStyrke(k4, "2027-01-01")]).toEqual(["4. kvartal 2027", "senere", "staerk"]);
    // Et emne, der allerede er afleveret, kommer ikke igen, når grænsen nås i marts.
    const penheder = [{ ...(ADRESSER["37975192"]?.[0] as Kandidat), p: "1000000055", cvr: "55708118", navn: "Persolit Entreprenørfirma", ansatte: 60 }];
    const liste = (beslutninger: Parameters<typeof bygOplagte>[0]["beslutninger"]) => bygOplagte({ signaler: [slut], penheder, regler: [], beslutninger, idag: "2027-03-01" });
    expect(liste([]).a).toHaveLength(1);
    expect(liste([{ p: "1000000055", cvr: "55708118", status: "godkendt", aarsag: null, at: "2026-12-31T06:02:00Z" }]).a).toEqual([]);
  });

  it.each([null, "2025-11-12"])("BEUMER er oplagt med sikker kontrol og juni 2027 trods kildedato %s; uden aktiv sælger lægges det til side", (kilde_dato) => {
    const r = anvendKontrol({ ...BEUMER(), kilde_dato }, svar({ tidspunkt_tekst: "tidlig sommer 2027", tidspunkt_gaelder: "faerdigt_byggeri", bruger_selv: "ja" }), { idag: I2, kildetekst: null });
    const s = { ...BEUMER(), ...r.rettelse };
    expect([tidspunktTekst(s), signalStyrke(s, I2), aeldreKilde(s, I2), udenKildedato(s)]).toEqual(["juni 2027", "staerk", true, kilde_dato === null]);
    expect(emneKlasse([s], I2)).toMatchObject({ klasse: "A", staerk: true });
    const liste = bygOplagte({ signaler: [s], penheder: ADRESSER["12655681"]?.map((a) => ({ ...a, saelger_aktiv: false })) ?? [], regler: [], beslutninger: [], idag: I2 });
    expect(liste.a[0]).toMatchObject({ cvr: "12655681", forventet: "juni 2027", grund: expect.stringContaining("Ældre kilde, tjek status") });
    expect(lavAfleverPlan({ a: liste.a, kunder: [], idag: I2 })[0]).toMatchObject({ modtager: null, venter: "Distriktet Midtjylland har ingen aktiv sælger" });
  });

  it("aldersundtagelsen gælder kun sikre kontrollerede stedsfund med kendt fremtidig tid, højst 24 måneder og det valgte handlevindue", () => {
    const s = tjekket({ ...BEUMER(), kilde_dato: "2024-12-30", data: { periode: "2027-06" } });
    expect([signalStyrke(s, I2), signalStyrke(s, I2, 3), aeldreKilde(s, I2)]).toEqual(["staerk", "senere", true]);
    expect(signalStyrke({ ...s, kilde_dato: "2024-12-29" }, I2)).toBe("middel");
    expect(signalStyrke({ ...s, type: "flytning", kilde_dato: "2024-12-29" }, I2)).toBe("intet");
    expect(signalStyrke({ ...s, data: { periode: "2027-06" }, kilde_dato: null }, I2)).toBe("middel");
    expect(signalStyrke({ ...s, data: { ...s.data, kontrol: { at: I2, sikker: false } }, kilde_dato: null }, I2)).toBe("middel");
    expect(signalStyrke({ ...s, data: { kontrol: { at: I2, sikker: true } } }, I2)).toBe("intet");
    expect(signalStyrke({ ...s, data: { ...s.data, periode: "2026-10" } }, I2)).toBe("intet");
    expect(signalStyrke({ ...s, vurdering: "stoej" }, I2)).toBe("intet");
    expect(aeldreKilde({ ...s, kilde_dato: "2025-12-30" }, I2)).toBe(false);
    expect(signalStyrke({ ...s, type: "flytning", kilde_dato: null }, I2)).toBe("staerk");
  });

  it("EG: februar 2027, opgave til KAM Anders Mohr og besked til sælgeren i Nordhavns distrikt", async () => {
    const m = mock([EG()]);
    await kontroller(m, "eg", { navn: "EG", fra_by: "Ballerup", til_by: "København", til_adresse: "Marmorvej 1", medarbejdere: 250, tidspunkt_tekst: "februar 2027", tidspunkt_gaelder: "indflytning", artikel_dato: "2026-12-18" }, side("2026-12-18"));
    const s = m.lager.get("eg") as Signal;
    expect(s).toMatchObject({ data: { periode: "2027-02", ny_by: "København", distrikt_navn: "Storkøbenhavn", kunde: true } });
    const kunder = bygKunderPaaVej({ signaler: [s], konti: [KONTO_EG], idag: I2, kam: kam("Anders Mohr"), lokal: () => lokal("mads", "Mads Lund", "Storkøbenhavn") });
    const plan = lavAfleverPlan({ a: [], kunder, idag: I2 });
    expect(plan.map((x) => [x.slags, x.modtager_navn, x.tidspunkt])).toEqual([["kunde", "Anders Mohr", "februar 2027"], ["besked", "Mads Lund", "februar 2027"]]);
    expect(plan[0]).toMatchObject({ company_id: "konto-eg", dato: "2027-01-05" });
    expect(plan[1]?.tekst).toBe("EG: flytter hovedkontor fra Ballerup til Marmorvej 1 i Nordhavn i februar 2027, med cirka 250 medarbejdere. Anders Mohr har opgaven. Tal sammen.");
    expect(lokalBesked("EG Danmark A/S", { tekst: "Åbner nyt kontor i Aalborg.", tidspunkt: "maj 2027" }, "Anders Mohr").tekst).toBe("EG Danmark: åbner nyt kontor i Aalborg (maj 2027). Anders Mohr har opgaven. Tal sammen.");
  });

  it("Norconsult (januar 2028) og DLA Piper (november 2027) kommer senere, og et usikkert eller ukontrolleret fund afleveres aldrig", async () => {
    const m = mock([NORCONSULT()]);
    await kontroller(m, "nor", { navn: "Norconsult", til_by: "Esbjerg", tidspunkt_tekst: "januar 2028", tidspunkt_gaelder: "indflytning", artikel_dato: "2026-12-23" }, side("2026-12-23"));
    const nor = m.lager.get("nor") as Signal;
    expect([tidspunktTekst(nor), signalStyrke(nor, I2)]).toEqual(["januar 2028", "senere"]);
    expect(bygKunderPaaVej({ signaler: [nor], konti: [{ ...KONTO_EG, id: "konto-nor", cvr: "77355413" }], idag: I2, kam: () => null })).toEqual([]);
    const dla = tjekket(sig({ id: "dla", navn: "DLA Piper", cvr: "35209352", p_nummer: "1018466496", kilde_dato: "2026-04-24", tekst: "Flytter til nyt domicil i Aarhus i november 2027 med ca. 150 medarbejdere", data: { by: "Aarhus", periode: "2027-11" } }));
    const liste = bygOplagte({ signaler: [dla], penheder: Object.values(ADRESSER).flat(), regler: [], beslutninger: [], idag: I2 });
    expect([liste.a.length, liste.senere.map((e) => [e.navn, e.forventet])]).toEqual([0, [["DLA Piper Denmark Advokatpartnerselskab", "november 2027"]]]);
    // Kontrollens tilstand: mangler, usikker og ok – kun "ok" kan afleveres. Signaler beregnet af CVR har ingen kilde at kontrollere.
    const usikker: Signal = { ...BEUMER(), data: { kontrol: { at: I2, sikker: false, begrundelse: "Artiklen handler om en anden virksomhed" } } };
    expect([kontrolTilstand([BEUMER()]), kontrolTilstand([usikker]), kontrolTilstand([tjekket(BEUMER())]), kontrolTilstand([{ kilde: "cvr", data: {} }])]).toEqual(["mangler", "usikker", "ok", "ok"]);
    expect([erKontrolleret(BEUMER()), erKontrolleret(usikker)]).toEqual([false, true]);
    // Nattens rækkefølge: de mest lovende først, højst 12, og hverken kontrollerede, frafaldne eller støj.
    const koe = kontrolRaekkefoelge([NORCONSULT(), EG(), usikker, { ...GF(), behandling: "fjernet" }, { ...BRAND(), vurdering: "stoej" }, BEUMER()], I2);
    expect(koe.map((x) => x.id)).toEqual(["eg", "nor", "beumer"]);
    expect(kontrolRaekkefoelge(Array.from({ length: 20 }, (_, n) => ({ ...EG(), id: `eg${n}` })), I2)).toHaveLength(12);
  });

  it("kildens side bliver til læsbar tekst med udgivelsesdatoen, og en side uden tekst kan ikke kontrolleres", () => {
    const html = `<html><head><title>Forsikringsselskab samler 300 medarbejdere</title><meta property="article:published_time" content="2026-12-19T07:00:00+01:00"><script>var x = "skjult";</script></head><body><nav>Menu</nav><article><h1>Nyt h&oslash;jhus i Aarhus</h1><p>${"Selskabet samler medarbejderne &amp; flytter ind omkring jul 2027. ".repeat(30)}</p></article><footer>Bund</footer></body></html>`;
    const tekst = htmlTilTekst(html) ?? "";
    expect(tekst.split("\n").slice(0, 3)).toEqual(["Forsikringsselskab samler 300 medarbejdere", "Udgivet: 2026-12-19", "Nyt højhus i Aarhus"]);
    expect(tekst).toContain("medarbejderne & flytter ind omkring jul 2027");
    expect(tekst).not.toMatch(/skjult|Menu|Bund|<p>/);
    expect(tekst.length).toBeLessThanOrEqual(8000);
    expect(htmlTilTekst("<html><body><p>Log ind for at læse artiklen.</p></body></html>")).toBeNull();
  });
});
