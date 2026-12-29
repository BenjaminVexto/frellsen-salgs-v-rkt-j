import { describe, expect, it } from "vitest";
import { cvrNorm, erOffentligSegment, afvigendeCvrNavn, filtrerKamKunder, findKam, gruppeFaellesKam, kamKundeAntal, kamKundeLinjer, kamOpslag, virksomhedKam, virksomhedUdenKam, type KamKundeRaa, gruppeKam, kamGemMaal, kamMaerke, unikkeKandidater, virksomhedNoegle, type AftaleKam, type KamKonto, type KamRaekke } from "./kam";
import { aftaleAntal, aftaleMaerke, aftaleVismaNavn, erGenerelKode, gruppeNavn, kodeTekst, vismaIndeks, type GruppePar } from "./aftale-visma";
import { undertrykkelseForKunde, type AftaleRegel } from "./master-agreement";

const CLAUS = "claus";
const JES = "jes";
const MADS = "mads";
const konto = (o: Partial<KamKonto> = {}): KamKonto => ({ id: "k1", cvr: null, segment1: null, segment2: null, ...o });
const aftale = (o: Partial<AftaleKam> & { id: string }): AftaleKam => ({ kp1_code: null, kp2_code: null, ansvarlig_id: null, ...o });
const raekke = (niveau: KamRaekke["niveau"], noegle: string, kam_user_id: string): KamRaekke => ({ niveau, noegle, kam_user_id });

describe("KAM direkte på virksomheden", () => {
  const fuji = konto({ id: "fuji-1", cvr: "26060702", segment1: "60 [FKS kunder]", segment2: "111 [Standardaftale - FKS Kunde]" });
  it("FUJIFILM: KAM på CVR-nummeret gælder alle konti med samme CVR – uden nogen aftale", () => {
    const rows = [raekke("cvr", "26060702", CLAUS)];
    expect(findKam(fuji, [], rows)).toEqual({ userId: CLAUS, kilde: "virksomhed" });
    expect(findKam({ ...fuji, id: "fuji-2", cvr: "DK 26 06 07 02" }, [], rows)).toEqual({ userId: CLAUS, kilde: "virksomhed" });
    expect(findKam(konto({ id: "anden", cvr: "15908416" }), [], rows)).toBeNull();
  });
  it("uden CVR gælder valget kun kontoen", () => {
    expect(virksomhedNoegle({ id: "k9", cvr: null })).toEqual({ niveau: "konto", noegle: "k9" });
    expect(virksomhedNoegle({ id: "k9", cvr: "26060702" })).toEqual({ niveau: "cvr", noegle: "26060702" });
    const rows = [raekke("konto", "k9", JES)];
    expect(findKam(konto({ id: "k9" }), [], rows)?.userId).toBe(JES);
    expect(findKam(konto({ id: "k10" }), [], rows)).toBeNull();
    expect(cvrNorm("1234")).toBeNull();
  });
  it("uden en række på virksomheden og uden aftale-KAM for kontoens prisgrupper findes ingen KAM", () => {
    expect(findKam(fuji, [aftale({ id: "a", kp1_code: "112", ansvarlig_id: CLAUS })], [])).toBeNull();
  });
});

describe("KAM fra aftalen", () => {
  const techno = konto({ id: "andersen", cvr: "17694707", segment1: "112 [Techno]", segment2: "67 [Techno]" });
  it("en Techno-forhandler får aftalens KAM – både fra en aftalerække og fra en prisgruppe uden række", () => {
    expect(findKam(techno, [aftale({ id: "a", kp1_code: "112", ansvarlig_id: CLAUS })], [])).toEqual({ userId: CLAUS, kilde: "kp1" });
    expect(findKam(techno, [], [raekke("kp2", "67", JES)])).toEqual({ userId: JES, kilde: "kp2" });
  });
  it("tildelt sælger røres aldrig: KAM gemmes kun på aftalen eller i den særskilte tabel", () => {
    const maal = [kamGemMaal("kp1", "112", [aftale({ id: "a", kp1_code: "112" })]), kamGemMaal("kp2", "67", [])];
    expect(maal).toEqual([{ tabel: "agreements", id: "a" }, { tabel: "kam_tildeling", niveau: "kp2", noegle: "67" }]);
  });
  it("prioritet: virksomheden, dernæst KP2-aftalen, dernæst KP1-aftalen", () => {
    const aftaler = [aftale({ id: "a1", kp1_code: "112", ansvarlig_id: CLAUS }), aftale({ id: "a2", kp2_code: "67", ansvarlig_id: JES })];
    expect(findKam(techno, aftaler, [raekke("cvr", "17694707", MADS)])).toEqual({ userId: MADS, kilde: "virksomhed" });
    expect(findKam(techno, aftaler, [])).toEqual({ userId: JES, kilde: "kp2" });
    expect(findKam(techno, [aftaler[0]!], [])).toEqual({ userId: CLAUS, kilde: "kp1" });
    // KP2-aftale uden KAM: KP1-aftalens KAM gælder.
    expect(findKam(techno, [aftaler[0]!, aftale({ id: "a2", kp2_code: "67" })], [])).toEqual({ userId: CLAUS, kilde: "kp1" });
  });
  it("samme nummer er to forskellige aftaler: KP1 43 (Coor) og KP2 43 (Meyers)", () => {
    const aftaler = [aftale({ id: "meyers", kp2_code: "43", ansvarlig_id: MADS })];
    expect(findKam(konto({ segment1: "43 [Coor Service Management A/S]", segment2: "0" }), aftaler, [])).toBeNull();
    expect(findKam(konto({ segment1: "25 [Meyers Contract Catering A/S]", segment2: "43 [Meyer Kantiner 25]" }), aftaler, [])?.userId).toBe(MADS);
    expect(gruppeKam("kp1", "43", aftaler, [])).toBeNull();
  });
  it("en aftale med begge koder kræver, at begge passer", () => {
    const aftaler = [aftale({ id: "b", kp1_code: "70", kp2_code: "76", ansvarlig_id: JES })];
    expect(findKam(konto({ segment1: "70 [FUS (16 kommuner)]", segment2: "76 [Roskilde Kommune 70]" }), aftaler, [])?.userId).toBe(JES);
    expect(findKam(konto({ segment1: "80 [Jysk Fællesindkøb]", segment2: "76 [Roskilde Kommune 70]" }), aftaler, [])).toBeNull();
  });
});

describe("valg af KAM ændrer aldrig reglen om maskinudløb", () => {
  const regel = (o: Partial<AftaleRegel> & { id: string }): AftaleRegel => ({ name: o.id, kp1_code: null, kp2_code: null, valid_to: null, maskiner_folger_hovedaftale: false, ...o });
  const kp1MedHak = regel({ id: "in", kp1_code: "130", maskiner_folger_hovedaftale: true });
  const seg1 = "130 [IN Nordsjælland]";
  const seg2 = "192 [IN - Gentofte Kommune 130]";
  it("KAM på en KP2-gruppe uden aftalerække gemmes særskilt, så KP1-aftalens undertrykkelse består", () => {
    const foer = undertrykkelseForKunde([kp1MedHak], seg1, seg2);
    expect(foer?.agreementId).toBe("in");
    const maal = kamGemMaal("kp2", "192", [{ id: "in", kp1_code: "130", kp2_code: null, ansvarlig_id: null }]);
    expect(maal.tabel).toBe("kam_tildeling");
    // Aftalerne er uændrede efter valget, og derfor også undertrykkelsen.
    expect(undertrykkelseForKunde([kp1MedHak], seg1, seg2)).toEqual(foer);
    // KAM vises alligevel på kunden.
    expect(findKam(konto({ segment1: seg1, segment2: seg2 }), [{ id: "in", kp1_code: "130", kp2_code: null, ansvarlig_id: null }], [raekke("kp2", "192", JES)])?.userId).toBe(JES);
  });
  it("derfor må der ikke oprettes en KP2-række for at gemme en KAM: den ville fjerne undertrykkelsen", () => {
    const medNyRaekke = [kp1MedHak, regel({ id: "ny", kp2_code: "192" })];
    expect(undertrykkelseForKunde(medNyRaekke, seg1, seg2)).toBeNull();
  });
});

describe("mærker på virksomhedskortet", () => {
  it("en udbudskunde viser 'Udbud: navn' og aldrig KAM – og kun ét mærke", () => {
    expect(kamMaerke("Jes Højgaard", "40 [Offentlige Udbudskunder]")).toBe("Udbud: Jes Højgaard");
    expect(kamMaerke(null, "40 [Offentlige Udbudskunder]")).toBe("Udbud");
    expect(kamMaerke("Jes Højgaard", "40 [Offentlige Udbudskunder]")).not.toContain("KAM");
  });
  it("andre kunder viser 'KAM: navn', og intet mærke uden KAM – offentlige aftalekunder (45) får aldrig KAM", () => {
    expect(kamMaerke("Claus Wolsing", "35 [Indkøbsforeninger]")).toBe("KAM: Claus Wolsing");
    expect(kamMaerke("Claus Wolsing", "45 [Offentlige aftale kunder]")).toBeNull();
    expect(kamMaerke(null, "25 [Firma Kunder (Almindelige)]")).toBeNull();
    expect(kamMaerke("  ", null)).toBeNull();
  });
  it("aftalens navn vises for rigtige aftaler, uden KP1-koden bagest", () => {
    expect(aftaleMaerke("112 [Techno]", "67 [Techno]")).toEqual({ navn: "Techno", niveau: "kp2", kode: "67" });
    expect(aftaleMaerke("49 [DFSI]", "149 [DFSI  49]")).toEqual({ navn: "DFSI", niveau: "kp2", kode: "149" });
    expect(aftaleMaerke("60 [FKS kunder]", "51 [Alm. Brand aftale (60)]")?.navn).toBe("Alm. Brand aftale");
    expect(aftaleMaerke("102 [Fællesindkøb Fyn]", "139 [Langeland Kommune102]")?.navn).toBe("Langeland Kommune");
    expect(aftaleMaerke("112 [Techno]", "0")).toEqual({ navn: "Techno", niveau: "kp1", kode: "112" });
  });
  it("generelle koder er ikke aftaler og vises ikke", () => {
    expect(aftaleMaerke("60 [FKS kunder]", "111 [Standardaftale - FKS Kunde]")).toBeNull();
    expect(aftaleMaerke("20 [Hotel, rest., cafeer, kro]", "97 [Kodet Rabat KAFFE - Har IKKE Maskine]")).toBeNull();
    expect(aftaleMaerke("12 [Foreninger/klubber]", "1 [Kvantumsrabat KAFFE - Har IKKE Maskine]")).toBeNull();
    expect(aftaleMaerke("60 [FKS kunder]", "98 [Kodet Rabat KAFFE - Har UDLÅN/LEJE Maskine]")).toBeNull();
    expect(erGenerelKode("kp1", "231", "LUKKET/Gribskov Kommune")).toBe(true);
    expect(erGenerelKode("kp2", "365", null)).toBe(true);
    expect(erGenerelKode("kp2", "198", "IN - Rudersdal Kommune 130")).toBe(false);
  });
});

describe("navn og antal kommer fra Visma", () => {
  const par = (k1: string | null, k2: string | null, navn1: string | null, navn2: string | null, konti: number, aktive: number): GruppePar => ({ k1, k2, navn1, navn2, konti, aktive });
  const idx = vismaIndeks([
    par("25", "43", "25 [Meyers Contract Catering A/S]", "43 [Meyer Kantiner 25]", 4, 2),
    par("43", "0", "43 [Coor Service Management A/S]", "0", 1, 1),
    par("130", "197", "130 [IN Nordsjælland]", "197 [IN - Hørsholm Kommune 130]", 94, 35),
    par("130", "198", "130 [IN Nordsjælland]", "198 [IN - Rudersdal Kommune 130]", 168, 94),
    par("70", "76", "70 [FUS (16 kommuner)]", "76 [Roskilde Kommune 70]", 284, 158),
    par("70", "72", "70 [FUS (16 kommuner)]", "72 [Holbæk Kommune 70]", 268, 121),
  ]);
  it("aftaler på prisgruppe 2 finder deres konti: KP2 43 = 4 (2 aktive), 197 = 94, 198 = 168", () => {
    expect(aftaleAntal({ kp1_code: null, kp2_code: "43" }, idx)).toEqual({ konti: 4, aktive: 2 });
    expect(aftaleAntal({ kp1_code: null, kp2_code: "197" }, idx).konti).toBe(94);
    expect(aftaleAntal({ kp1_code: null, kp2_code: "198" }, idx).konti).toBe(168);
  });
  it("KP1-aftaler tæller alle gruppens konti, og med begge koder skal begge passe", () => {
    expect(aftaleAntal({ kp1_code: "70", kp2_code: null }, idx)).toEqual({ konti: 552, aktive: 279 });
    expect(aftaleAntal({ kp1_code: "70", kp2_code: "76" }, idx)).toEqual({ konti: 284, aktive: 158 });
    expect(aftaleAntal({ kp1_code: "80", kp2_code: "76" }, idx)).toEqual({ konti: 0, aktive: 0 });
  });
  it("navnet udledes fra Visma – aldrig 'Kundeprisgruppe 43'", () => {
    expect(aftaleVismaNavn({ kp1_code: null, kp2_code: "43", name: "Kundeprisgruppe 43" }, idx)).toBe("Meyer Kantiner 25");
    expect(aftaleVismaNavn({ kp1_code: "70", kp2_code: null, name: "Kundeprisgruppe 1 — 70" }, idx)).toBe("FUS (16 kommuner)");
    expect(aftaleVismaNavn({ kp1_code: "43", kp2_code: null, name: "x" }, idx)).toBe("Coor Service Management A/S");
    expect(aftaleVismaNavn({ kp1_code: "999", kp2_code: null, name: "Gemt navn" }, idx)).toBe("Gemt navn");
    expect(kodeTekst({ kp1_code: null, kp2_code: "43" })).toBe("KP2 43");
    expect(kodeTekst({ kp1_code: "43", kp2_code: null })).toBe("KP1 43");
    expect(gruppeNavn("365")).toBeNull();
    expect(gruppeNavn("0")).toBeNull();
  });
});

describe("valglisten", () => {
  it("to profiler med samme navn vises én gang: den med seneste login bruges, og det gamle valg bevares som alias", () => {
    const ud = unikkeKandidater([
      { id: "gammel", full_name: "Benjamin Eriksson", sidste_login: "2026-06-15T10:00:00Z" },
      { id: "ny", full_name: "Benjamin Eriksson", sidste_login: "2026-12-28T10:00:00Z" },
      { id: "c", full_name: "Claus Wolsing" },
    ]);
    expect(ud.liste).toEqual([{ id: "ny", full_name: "Benjamin Eriksson" }, { id: "c", full_name: "Claus Wolsing" }]);
    expect(ud.alias).toEqual({ gammel: "ny" });
  });
});

describe("KAM-mærket på virksomhedslisten", () => {
  const navne = { u1: "Claus Wolsing", u2: "Benjamin Eriksson" };
  const rows: KamRaekke[] = [{ niveau: "cvr", noegle: "12345678", kam_user_id: "u1" }];
  const aftaler: AftaleKam[] = [{ id: "a1", kp1_code: null, kp2_code: "43", ansvarlig_id: "u2" }];
  const slaaOp = kamOpslag(aftaler, rows, navne);
  const konto = (o: Partial<{ id: string; cvr: string | null; segment1: string | null; segment2: string | null; segment3: string | null }>) => ({
    id: "k1", cvr: null, segment1: null, segment2: null, segment3: null, ...o,
  });

  it("kunde med KAM på CVR (som FUJIFILM) får KAM-navnet på alle konti med samme CVR", () => {
    expect(slaaOp(konto({ id: "k1", cvr: "12345678" }))).toBe("Claus Wolsing");
    expect(slaaOp(konto({ id: "k2", cvr: "DK 12 34 56 78" }))).toBe("Claus Wolsing");
  });

  it("kunde med KAM via aftalen (som Meyers, KP2 43)", () => {
    expect(slaaOp(konto({ cvr: "87654321", segment2: "43 [Meyers]" }))).toBe("Benjamin Eriksson");
  });

  it("KAM på virksomheden går forud for aftalens KAM, som på kortet", () => {
    expect(slaaOp(konto({ cvr: "12345678", segment2: "43 [Meyers]" }))).toBe("Claus Wolsing");
  });

  it("offentlige kunder (kundesegment 3 = 40 eller 45) får aldrig KAM-mærke, heller ikke med KAM på CVR", () => {
    expect(slaaOp(konto({ cvr: "12345678", segment3: "40 [Offentlige udbud]" }))).toBeNull();
    expect(slaaOp(konto({ cvr: "12345678", segment3: "45 [Offentlige aftale kunder]" }))).toBeNull();
  });

  it("kunde uden KAM får intet mærke", () => {
    expect(slaaOp(konto({ cvr: "11111111", segment2: "197 [X]" }))).toBeNull();
  });

  it("CVR-gruppe: samme KAM på alle konti vises én gang på gruppen", () => {
    expect(gruppeFaellesKam(["Claus Wolsing", "Claus Wolsing"])).toBe("Claus Wolsing");
  });

  it("CVR-gruppe: forskellige KAM, eller kun nogle med KAM, vises på de enkelte konti", () => {
    expect(gruppeFaellesKam(["Claus Wolsing", "Benjamin Eriksson"])).toBeNull();
    expect(gruppeFaellesKam(["Claus Wolsing", null])).toBeNull();
    expect(gruppeFaellesKam([null, null])).toBeNull();
    expect(gruppeFaellesKam([])).toBeNull();
  });
});

describe("Låst uden KAM og offentlige kunder", () => {
  const meyers = konto({ id: "m1", cvr: "26631521", segment1: "25 [Meyers Contract Catering A/S]", segment2: "43 [Meyer Kantiner 25]" });
  const aftaler = [aftale({ id: "a43", kp2_code: "43", ansvarlig_id: CLAUS }), aftale({ id: "a25", kp1_code: "25", ansvarlig_id: JES })];
  const laas: KamRaekke = { niveau: "cvr", noegle: "26631521", kam_user_id: null, ingen_kam: true };
  it("ingen_kam giver ingen KAM – der faldes ikke videre til KP2 eller KP1", () => {
    expect(findKam(meyers, aftaler, [])).toEqual({ userId: CLAUS, kilde: "kp2" });
    expect(findKam(meyers, aftaler, [laas])).toBeNull();
    expect(virksomhedKam(meyers, [laas])).toBeNull();
    expect(virksomhedUdenKam(meyers, [laas])).toBe(true);
    // Låsen gælder kun den ene kunde.
    expect(findKam({ ...meyers, id: "m2", cvr: "41810556" }, aftaler, [laas])?.userId).toBe(CLAUS);
    expect(kamOpslag(aftaler, [laas], { [CLAUS]: "Claus Wolsing" })({ ...meyers, segment3: "15 [Kantinefirmaer]" })).toBeNull();
  });
  it("uden CVR låses kun kontoen", () => {
    const rows: KamRaekke[] = [{ niveau: "konto", noegle: "byg", kam_user_id: null, ingen_kam: true }];
    expect(findKam(konto({ id: "byg", segment1: "33 [ISS A/S]" }), [aftale({ id: "a33", kp1_code: "33", ansvarlig_id: CLAUS })], rows)).toBeNull();
    expect(findKam(konto({ id: "anden", segment1: "33 [ISS A/S]" }), [aftale({ id: "a33", kp1_code: "33", ansvarlig_id: CLAUS })], rows)?.userId).toBe(CLAUS);
  });
  it("offentlige kunder (kundesegment 3 = 40 eller 45) får aldrig KAM; 40 vises fortsat som Udbud: navn", () => {
    expect(erOffentligSegment("40 [Offentlige Udbudskunder]")).toBe(true);
    expect(erOffentligSegment("45 [Offentlige aftale kunder]")).toBe(true);
    expect(erOffentligSegment("35 [Indkøbsforeninger]")).toBe(false);
    expect(erOffentligSegment(null)).toBe(false);
    expect(kamMaerke("Anders Mohr", "45 [Offentlige aftale kunder]")).toBeNull();
    expect(kamMaerke("Anders Mohr", "40 [Offentlige Udbudskunder]")).toBe("Udbud: Anders Mohr");
    expect(kamMaerke("Anders Mohr", "30 [Koncern og Kædeaftaler]")).toBe("KAM: Anders Mohr");
    const slaaOp = kamOpslag(aftaler, [], { [CLAUS]: "Claus Wolsing" });
    expect(slaaOp({ ...meyers, segment3: "45 [Offentlige aftale kunder]" })).toBeNull();
    expect(slaaOp({ ...meyers, segment3: "40 [Offentlige Udbudskunder]" })).toBeNull();
    expect(slaaOp({ ...meyers, segment3: "15 [Kantinefirmaer]" })).toBe("Claus Wolsing");
  });
});

describe("Siden KAM-kunder", () => {
  const ANDERS = "anders";
  const raa = (o: Partial<KamKundeRaa> & { noegle: string; navn: string }): KamKundeRaa => ({
    niveau: "cvr", konto_id: `k-${o.noegle}`, bynavn: null, aarsag: null, offentlig: false, oms: 0, saelgere: [], konti: [],
    har_raekke: false, kam_user_id: null, ingen_kam: false, sat_af_os: false, ...o,
  });
  const aftaler = [aftale({ id: "a43", kp2_code: "43", ansvarlig_id: CLAUS })];
  const data = [
    raa({ noegle: "84667811", navn: "EG Danmark A/S", bynavn: "Ballerup", har_raekke: true, kam_user_id: ANDERS, sat_af_os: true, oms: 900000, aarsag: "Over 500.000 kr." }),
    raa({ noegle: "11111111", navn: "Kæden A/S", bynavn: "Odense", har_raekke: true, kam_user_id: ANDERS, oms: 1200000, aarsag: "Kæde/koncern" }),
    raa({ noegle: "29554285", navn: "Skolen", har_raekke: true, ingen_kam: true, sat_af_os: true, oms: 50000, aarsag: "Indkøbsforening" }),
    raa({ noegle: "26631521", navn: "Meyers Contract Catering A/S", oms: 700000, konti: [{ s1: "25 [Meyers]", s2: "43 [Meyer Kantiner 25]", s3: "15" }] }),
    raa({ noegle: "22222222", navn: "Kommunen", offentlig: true, konti: [{ s1: null, s2: "43 [Meyer Kantiner 25]", s3: "40" }] }),
    raa({ noegle: "33333333", navn: "Blandet A/S", konti: [{ s1: null, s2: "43 [Meyer Kantiner 25]", s3: "45" }] }),
    raa({ noegle: "44444444", navn: "Uden noget", konti: [{ s1: "60 [FKS kunder]", s2: null, s3: "25" }] }),
  ];
  const linjer = kamKundeLinjer(data, aftaler, []);
  it("én linje pr. kunde, størst omsætning først; KAM fra en aftale vises med aftalens navn som årsag", () => {
    expect(linjer.map((l) => l.navn)).toEqual(["Kæden A/S", "EG Danmark A/S", "Meyers Contract Catering A/S", "Skolen"]);
    expect(linjer[2]).toMatchObject({ kam_id: CLAUS, kilde: "aftale", aarsag: "Meyer Kantiner 25", uden_kam: false });
    expect(linjer[0]).toMatchObject({ kilde: "auto", kam_id: ANDERS });
    expect(linjer[1]).toMatchObject({ kilde: "os" });
    expect(linjer[3]).toMatchObject({ uden_kam: true, kam_id: null, kilde: "os", aarsag: "Låst uden KAM" });
    expect(filtrerKamKunder(linjer, { aarsag: "Låst uden KAM" }).map((l) => l.navn)).toEqual(["Skolen"]);
    expect(filtrerKamKunder(linjer, { aarsag: "Indkøbsforening" })).toEqual([]);
  });
  it("CVR-registrets navn vises kun, når det reelt afviger, og kan søges frem", () => {
    expect(afvigendeCvrNavn("Danish Crown A/S", "Serwiz Plus A/S")).toBe("Serwiz Plus A/S");
    expect(afvigendeCvrNavn("Dansk Brand &", "Dansk Brand- og sikringsteknisk Institut")).toBe("Dansk Brand- og sikringsteknisk Institut");
    expect(afvigendeCvrNavn("EG DANMARK A/S", "Eg Danmark ApS.")).toBeNull();
    expect(afvigendeCvrNavn("Rambøll Danmark A/S", "RAMBØLL DANMARK, A/S")).toBeNull();
    expect(afvigendeCvrNavn("Solar", null)).toBeNull();
    const l = kamKundeLinjer([raa({ noegle: "12643047", navn: "Danish Crown A/S", cvr_navn: "Serwiz Plus A/S", har_raekke: true, kam_user_id: ANDERS, sat_af_os: true })], [], []);
    expect(l[0]?.cvr_navn).toBe("Serwiz Plus A/S");
    expect(filtrerKamKunder(l, { q: "serwiz" })).toHaveLength(1);
    expect(linjer.every((x) => x.cvr_navn === null)).toBe(true);
  });
  it("offentlige kunder og offentlige konti får ikke KAM fra en aftale", () => {
    expect(linjer.some((l) => l.navn === "Kommunen" || l.navn === "Blandet A/S")).toBe(false);
  });
  it("tallene øverst og filtrene", () => {
    expect(kamKundeAntal(linjer)).toEqual({ pr: { [ANDERS]: 2, [CLAUS]: 1 }, uden: 1 });
    expect(filtrerKamKunder(linjer, { kam: ANDERS }).map((l) => l.navn)).toEqual(["Kæden A/S", "EG Danmark A/S"]);
    expect(filtrerKamKunder(linjer, { kam: "uden" }).map((l) => l.navn)).toEqual(["Skolen"]);
    expect(filtrerKamKunder(linjer, { kilde: "os" }).map((l) => l.navn)).toEqual(["EG Danmark A/S", "Skolen"]);
    expect(filtrerKamKunder(linjer, { kilde: "auto" }).map((l) => l.navn)).toEqual(["Kæden A/S", "Meyers Contract Catering A/S"]);
    expect(filtrerKamKunder(linjer, { aarsag: "Kæde/koncern" }).map((l) => l.navn)).toEqual(["Kæden A/S"]);
    expect(filtrerKamKunder(linjer, { q: "8466" }).map((l) => l.navn)).toEqual(["EG Danmark A/S"]);
    expect(filtrerKamKunder(linjer, { q: "odense" }).map((l) => l.navn)).toEqual(["Kæden A/S"]);
    expect(filtrerKamKunder(linjer, { q: "meyers" }).map((l) => l.navn)).toEqual(["Meyers Contract Catering A/S"]);
  });
});
