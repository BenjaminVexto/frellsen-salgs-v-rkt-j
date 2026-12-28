import { describe, expect, it } from "vitest";
import { afstandTilOrdstart, antalMatchendeKonti, companyMatcher, indekserKonto, lokationHit, lokationMatcher, matchendeKonti, matchKonto, navnMatcherOrd, sorterEfterMatch, stavefejlsforslag, tekstMatcherOrd, tilladteFejl, tolkSoegning } from "./company-search";
import type { CompanyRow, LocationLite } from "./types";
import type { ListeItem } from "@/components/cvr-gruppe";

const account = { name: "DSV Road A/S", address: "Hovedgaden 630", city: "Hedehusene", zip: "2640", cvr: "12345678", visma_id: "987654", visma_delivery_id: "543210" };
const location: LocationLite = { address: "Hovedgaden 630", city: "Hedehusene", zip: "2640", visma_delivery_no: "789123", p_numre: ["1020304050"], penhed_navne: ["LUK/DSV Road"] };

describe("Virksomheders fritekstsøgning", () => {
  it("DSV matcher ordstart, også efter separator, men ikke midt i vejnavne", () => {
    for (const name of ["DSV Road A/S", "LUK/DSV Road", "LUK-DSV", "LUK.DSV", "LUK,DSV"]) expect(tekstMatcherOrd(name, "dsv")).toBe(true);
    for (const name of ["Sandemandsvej", "Løjtegårdsvej", "ADSV", "1DSV"]) expect(tekstMatcherOrd(name, "dsv")).toBe(false);
  });
  it("æ/ø/å er bogstaver, ikke ordseparatorer", () => {
    expect(tekstMatcherOrd("Øster Ågade Æblevej", "øster")).toBe(true);
    expect(tekstMatcherOrd("ÅDSV ØDSV ÆDSV", "dsv")).toBe(false);
    expect(tekstMatcherOrd("Æblevej", "ble")).toBe(false);
  });
  it("DSV hedehusene matcher forskellige felter og kræver alle ord", () => {
    expect(companyMatcher(account, [], null, "DSV hedehusene")).toBe(true);
    expect(companyMatcher({ ...account, city: "Roskilde" }, [], null, "DSV hedehusene")).toBe(false);
  });
  it("ord må ramme konto og forskellige lokationer", () => {
    const elsewhere = { ...account, city: "Roskilde", address: null, zip: null };
    expect(companyMatcher(elsewhere, [location, { ...location, city: "Aarhus" }], null, "DSV hedehusene aarhus")).toBe(true);
    expect(companyMatcher({ ...elsewhere, name: "Kaffe" }, [], "DSV Road", "DSV")).toBe(true);
  });
  it("hovedgaden 630 og 2640 virker både på konto og lokation", () => {
    expect(companyMatcher(account, [], null, "hovedgaden 630")).toBe(true);
    expect(companyMatcher(account, [], null, "2640")).toBe(true);
    expect(lokationMatcher(location, "hovedgaden 630")).toBe(true);
    expect(lokationMatcher(location, "2640")).toBe(true);
    expect(lokationMatcher(location, "hovedgaden ukendt")).toBe(false);
  });
  it("talfelter matcher delstrenge pr. ord", () => {
    for (const word of ["264", "3456", "8765", "4321"]) expect(companyMatcher(account, [], null, word)).toBe(true);
    for (const word of ["8912", "3040"]) expect(lokationMatcher(location, word)).toBe(true);
    expect(lokationMatcher(location, "dsv 3040")).toBe(true);
  });
  it("kundenr. 1423001 finder Danish Crown via afdelingens leveringsnummer", () => {
    const danishCrown = { ...account, name: "Danish Crown A/S", visma_id: "2325200", visma_delivery_id: "2325200" };
    expect(companyMatcher(danishCrown, [{ ...location, visma_delivery_no: "1423001" }], null, "1423001")).toBe(true);
    expect(companyMatcher(danishCrown, [], null, "1423001")).toBe(false);
  });
  it("telefon beholder hele søgningens cifre og kræver mindst fire", () => {
    const phoneAccount = { ...account, phone: "+45 40 86 91 01" };
    expect(companyMatcher(phoneAccount, [], null, "40 86 91 01")).toBe(true);
    expect(companyMatcher(phoneAccount, [], null, "+4540869101")).toBe(true);
    expect(companyMatcher(phoneAccount, [], null, "910")).toBe(false);
  });
});

describe("Matchende gruppekonti", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ ...account, id } as CompanyRow));
  const group: ListeItem = { kind: "gruppe", cvr: "12345678", konti: rows, hits: new Set(["a", "c"]), tvungen: true };
  it("fritekst udvælger kun hits og tæller ikke resten af gruppen", () => {
    expect(matchendeKonti(group).map((r) => r.id)).toEqual(["a", "c"]);
    expect(antalMatchendeKonti([group, { kind: "en", row: rows[0] as CompanyRow }])).toBe(3);
    expect(group.konti.length).toBe(4);
  });
  it("uden fritekst tælles hele den filtrerede gruppe", () => {
    expect(antalMatchendeKonti([{ ...group, tvungen: false }])).toBe(4);
  });
});

describe("Tilgivende søgning", () => {
  const tom = { address: null, city: null, zip: null, cvr: null, visma_id: null, visma_delivery_id: null };
  const konto = (name: string, ekstra: Partial<typeof account> & { phone?: string } = {}) => ({ ...tom, name, ...ekstra });
  const finder = (name: string, q: string, ekstra = {}) => companyMatcher(konto(name, ekstra), [], null, q);
  const rang = (name: string, q: string, ekstra = {}, locs: LocationLite[] = [], cvrNavn: string | null = null) =>
    matchKonto(indekserKonto(konto(name, ekstra), locs, cvrNavn), tolkSoegning(q));

  it("hospital finder Universitetshospital: midt i ord er tilladt i navnefelter for ord på mindst 3 tegn", () => {
    expect(finder("Aarhus Universitetshospital", "hospital")).toBe(true);
    expect(finder("Kaffe A/S", "hospital")).toBe(false);
    expect(companyMatcher(konto("Region Midt"), [], "Aarhus Universitetshospital", "hospital")).toBe(true); // CVR-navn
    expect(companyMatcher(konto("Region Midt"), [{ ...location, penhed_navne: ["Universitetshospitalet Skejby"] }], null, "hospital")).toBe(true); // P-enhedsnavn
    expect(finder("Universitetshospital", "it")).toBe(false); // under 3 tegn kræver ordstart
    expect(navnMatcherOrd("Universitetshospital", "hospital")).toBe(true);
  });

  it("dsv finder ikke Sandemandsvej: adresse og by kræver fortsat ordstart", () => {
    expect(finder("Kaffe A/S", "dsv", { address: "Sandemandsvej 12", city: "Rønne" })).toBe(false);
    expect(lokationMatcher({ ...location, address: "Sandemandsvej 12", penhed_navne: [] }, "dsv")).toBe(false);
    expect(finder("Kaffe A/S", "sande", { address: "Sandemandsvej 12" })).toBe(true);
    expect(finder("Kaffe A/S", "bjerg", { city: "Frederiksberg" })).toBe(false);
  });

  it("gsv finder G.S.V. Materieludlejning A/S – og omvendt", () => {
    expect(finder("G.S.V. Materieludlejning A/S", "gsv")).toBe(true);
    expect(finder("G.S.V. Materieludlejning A/S", "GSV materiel")).toBe(true);
    expect(finder("GSV Materieludlejning A/S", "g.s.v.")).toBe(true);
    expect(finder("G S V Materieludlejning", "gsv")).toBe(true);
    expect(finder("G.S.V. Materieludlejning A/S", "gsx")).toBe(false);
  });

  it("cf møller finder C.F. Møller Danmark A/S – og omvendt", () => {
    expect(finder("C.F. Møller Danmark A/S", "cf møller")).toBe(true);
    expect(finder("C.F. Møller Danmark A/S", "CF Moeller")).toBe(true);
    expect(finder("CF Møller Danmark A/S", "c.f. møller")).toBe(true);
    expect(finder("Høje-Taastrup Kommune", "høje taastrup")).toBe(true);
    expect(finder("Høje Taastrup Kommune", "høje-taastrup")).toBe(true);
    expect(finder("McDonald's Danmark", "mcdonalds")).toBe(true);
  });

  it("aarhus og århus er ens, begge veje, uanset store og små bogstaver", () => {
    expect(finder("Århus Stiftstidende", "aarhus")).toBe(true);
    expect(finder("Aarhus Stiftstidende", "ÅRHUS")).toBe(true);
    expect(finder("Kaffe A/S", "århus", { city: "AARHUS C" })).toBe(true);
    expect(finder("Sæby Fiskeindustri", "saeby")).toBe(true);
    expect(finder("Koege Bugt Rengoering", "køge rengøring")).toBe(true);
  });

  it("& og 'og' er ens og aldrig et krav; selskabsformer ignoreres, når der er andre ord", () => {
    expect(finder("Møller & Søn A/S", "møller og søn")).toBe(true);
    expect(finder("Møller og Søn", "møller & søn")).toBe(true);
    expect(finder("Møller Søn", "møller & søn")).toBe(true);
    expect(finder("Møller Søn", "møller og søn")).toBe(true);
    expect(finder("B&O Butik", "bo")).toBe(true);
    expect(finder("DSV Road", "dsv road a/s")).toBe(true);
    expect(finder("DSV Road", "dsv aps")).toBe(true);
    expect(tolkSoegning("dsv a/s").ord.map((o) => o.samlet)).toEqual(["dsv"]);
    expect(tolkSoegning("aps").ord.map((o) => o.samlet)).toEqual(["aps"]); // står den alene, er den selv søgeordet
  });

  it("rangering: præcist, starter med, ordstart, midt i ord, adresse/by/afdeling", () => {
    expect(rang("DSV A/S", "dsv")).toBe(1); // præcist navn (selskabsform tæller ikke)
    expect(rang("Kaffe", "987654", { visma_id: "987654" })).toBe(1); // præcist kundenr.
    expect(rang("Kaffe", "543210", { visma_delivery_id: "543210" })).toBe(1); // præcist leveringsnr.
    expect(rang("Kaffe", "12345678", { cvr: "12345678" })).toBe(1); // præcist CVR
    expect(rang("Kaffe", "789123", {}, [location])).toBe(1); // afdelingens leveringsnr.
    expect(rang("DSV Road A/S", "dsv")).toBe(2);
    expect(rang("G.S.V. Materieludlejning A/S", "gsv")).toBe(2);
    expect(rang("Nordisk DSV Transport", "dsv")).toBe(3);
    expect(rang("Road DSV", "dsv road")).toBe(3); // alle ord ved ordstart, men ikke i den rækkefølge
    expect(rang("Aarhus Universitetshospital", "hospital")).toBe(4);
    expect(rang("Kaffe", "hedehusene", { city: "Hedehusene" })).toBe(5);
    expect(rang("DSV Road", "dsv hedehusene", { city: "Hedehusene" })).toBe(5);
    expect(rang("Kaffe", "dsv", {}, [location])).toBe(5); // via afdelingens P-enhedsnavn
    expect(rang("Kaffe", "1234567", { cvr: "12345678" })).toBe(5); // del af et tal er ikke præcist
    expect(rang("Kaffe", "40869101", { phone: "+45 40 86 91 01" })).toBe(5);
    expect(rang("Kaffe", "dsv")).toBeNull();
  });

  it("sortering: bedste match først, ved lige match aktive, service, sovende, nye emner, tidligere – og så alfabetisk", () => {
    const r = (id: string, name: string, customer_type: string) => ({ ...account, id, name, customer_type } as CompanyRow);
    const en = (row: CompanyRow): ListeItem => ({ kind: "en", row });
    const rk = new Map([["midt", 4], ["tidl", 2], ["aktiv", 2], ["ny", 2], ["sov", 2], ["serv", 2], ["b", 2], ["praecis", 1], ["g1", 5], ["g2", 2]]);
    const gruppe: ListeItem = { kind: "gruppe", cvr: "1", konti: [r("g1", "Gruppe via adresse", "aktiv_kunde"), r("g2", "Gruppe bedste", "sovende_kunde"), r("g3", "Ikke hit", "aktiv_kunde")], hits: new Set(["g1", "g2"]), tvungen: true };
    const items = [en(r("midt", "A midt", "aktiv_kunde")), en(r("tidl", "A tidligere", "tidligere_kunde")), en(r("ny", "A nyt", "nyt_emne")), gruppe, en(r("sov", "A sovende", "sovende_kunde")),
      en(r("serv", "A service", "servicekunde")), en(r("b", "B aktiv", "aktiv_kunde")), en(r("aktiv", "A aktiv", "aktiv_kunde")), en(r("praecis", "Z præcis", "tidligere_kunde"))];
    const navn = (it: ListeItem) => (it.kind === "en" ? it.row.name : "Gruppen");
    expect(sorterEfterMatch(items, rk, navn).map((it) => (it.kind === "en" ? it.row.id : "gruppe"))).toEqual(
      ["praecis", "aktiv", "b", "serv", "sov", "gruppe", "ny", "tidl", "midt"],
    );
  });

  it("stavefejl: 1 fejl for 4–7 tegn, 2 fra 8 tegn, ingen for korte ord og rene tal", () => {
    expect([tilladteFejl("dsv"), tilladteFejl("kaff"), tilladteFejl("hospita"), tilladteFejl("hospital"), tilladteFejl("12345678")]).toEqual([0, 1, 1, 2, 0]);
    expect(afstandTilOrdstart("materil", "materieludlejning", 1)).toBe(1); // der søges mod ordets begyndelse
    expect(afstandTilOrdstart("hopsital", "hospital", 2)).toBe(1); // ombytning af nabotegn er én fejl
    expect(afstandTilOrdstart("kafe", "kaffe", 1)).toBe(1);
    expect(afstandTilOrdstart("kafe", "kiosk", 1)).toBe(Infinity);
    expect(afstandTilOrdstart("dsx", "dsv", 0)).toBe(Infinity);
  });

  it("Mente du: op til 5 nærmeste ud fra navn (og by ved flere ord), aldrig de rigtige hits", () => {
    const k = (id: string, navn: string, city: string | null = null, status = "aktiv_kunde") => ({ id, navn, status, ix: indekserKonto(konto(navn, { city: city ?? undefined }), [], null) });
    const alle = [k("1", "Aarhus Universitetshospital", "Aarhus N"), k("2", "Odense Universitetshospital", "Odense C"), k("3", "Kaffe A/S"), k("4", "G.S.V. Materieludlejning A/S"),
      k("5", "Universitetsboghandlen", null, "tidligere_kunde"), k("6", "Hospitalsvaskeriet"), k("7", "Universitetshospitalet Køge"), k("8", "Universitetshospital Nord"), k("9", "Universitetshospital Syd")];
    const ids = (q: string, udelad: string[] = []) => stavefejlsforslag(tolkSoegning(q), alle, new Set(udelad)).map((x) => x.id);
    expect(ids("univeristetshospital")).toEqual(["2", "8", "9", "7", "1"]); // højst 5; ved samme afstand alfabetisk på dansk (Aa = Å sidst)
    expect(ids("materiludlejning")).toEqual(["4"]);
    expect(ids("univeristetshospital odnse")).toEqual(["2"]); // navn + by
    expect(ids("univeristetshospital aarhus")).toEqual(["1"]); // byen står kun i byfeltet for nr. 1 og 2
    expect(ids("hopsital")).toEqual(["6"]); // kun ordstart i navnet, ikke midt i ord
    expect(ids("univeristetshospital", ["1", "2"])).toEqual(["8", "9", "7"]); // rigtige hits foreslås ikke igen
    expect(ids("odnse")).toEqual(["2"]);
    expect(ids("gsx")).toEqual([]); // korte ord: ingen tolerance
    expect(ids("12345679")).toEqual([]); // rene tal: ingen tolerance
    expect(ids("xyzzyqq")).toEqual([]);
    // Flere konti med samme navn foreslås kun én gang – den aktive først.
    const ens = [k("a", "Odense Universitetshospital", null, "tidligere_kunde"), k("b", "Odense Universitetshospital"), k("c", "ODENSE UNIVERSITETSHOSPITAL", null, "sovende_kunde")];
    expect(stavefejlsforslag(tolkSoegning("univeristetshospital"), ens, new Set()).map((x) => x.id)).toEqual(["b"]);
  });

  it("Afdeling-linjen bruger samme matchregler som søgningen", () => {
    const skejby: LocationLite = { address: "Palle Juul-Jensens Boulevard 99", city: "Århus N", zip: "8200", visma_delivery_no: "111222", penhed_navne: ["Universitetshospitalet Skejby"] };
    const andet: LocationLite = { address: "Sandemandsvej 1", city: "Rønne", zip: "3700", visma_delivery_no: "333444" };
    expect(lokationHit([andet, skejby], "hospital")).toEqual({ lokation: skejby, penhed: "Universitetshospitalet Skejby" });
    expect(lokationHit([andet, skejby], "aarhus")).toEqual({ lokation: skejby, penhed: null });
    expect(lokationHit([andet, skejby], "juul jensens")?.lokation).toBe(skejby);
    expect(lokationHit([andet], "dsv")).toBeNull();
    expect(lokationHit([andet, skejby], "")).toBeNull();
  });
});
