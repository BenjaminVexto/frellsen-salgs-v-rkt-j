import { describe, expect, it } from "vitest";
import { ansatteTekst, erDaekketStatus, fordelSted, forslagGrund, husnummer, omfatterTekst, type StedPenhed } from "./penhed-sted";

const p = (o: Partial<StedPenhed> & { p_number: string }): StedPenhed => ({
  address: null,
  ansatte: null,
  ansatte_interval: null,
  location_id: null,
  company_id: null,
  ...o,
});

describe("samme afdeling – visning", () => {
  it("finder husnummer med bogstav og ignorerer etage efter komma", () => {
    expect(husnummer("Industrivej Vest 39")).toBe("39");
    expect(husnummer("Park Allé 350A")).toBe("350A");
    expect(husnummer("Midtermolen 5, 7.")).toBe("5");
    expect(husnummer("Gyldendalsvej 2-4")).toBe("2");
    expect(husnummer("Postboks")).toBeNull();
    expect(husnummer(null)).toBeNull();
  });

  it("skriver linjen som i eksemplet med Solar, størst først", () => {
    expect(
      omfatterTekst([
        p({ p_number: "2", address: "Industrivej Vest 46", ansatte: 0 }),
        p({ p_number: "1", address: "Industrivej Vest 39", ansatte: 226 }),
      ]),
    ).toBe("Omfatter også nr. 39 (226 ansatte) og nr. 46 (0 ansatte)");
  });

  it("gør aldrig et interval eller et manglende tal til et præcist tal", () => {
    expect(ansatteTekst(null, "10-19")).toBe("10–19 ansatte");
    expect(ansatteTekst(null, null)).toBe("ukendt antal ansatte");
    expect(omfatterTekst([p({ p_number: "1", address: "Park Allé 350A", ansatte_interval: "5-9" })])).toBe(
      "Omfatter også nr. 350A (5–9 ansatte)",
    );
  });

  it("samler lange lister, så linjen forbliver diskret", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => p({ p_number: String(n), address: `Vej ${n}`, ansatte: 10 - n }));
    expect(omfatterTekst(rows)).toBe("Omfatter også nr. 1 (9 ansatte), nr. 2 (8 ansatte), nr. 3 (7 ansatte) og 2 andre");
    expect(omfatterTekst([])).toBeNull();
  });

  it("lægger P-enheden under rækken med lokationen, ellers kontoen, og taber ingen", () => {
    const raekker = [
      { key: "g:a", locIds: ["l1", "l2"], kontoId: "k1" },
      { key: "p:9", locIds: ["l9"], kontoId: "k2" },
      { key: "k:k3", locIds: [], kontoId: "k3" },
    ];
    const rows = [
      p({ p_number: "1", location_id: "l2", company_id: "k1" }),
      p({ p_number: "2", location_id: "l9", company_id: "k2" }),
      p({ p_number: "3", location_id: "ukendt", company_id: "k3" }),
      p({ p_number: "4", location_id: "ukendt", company_id: "ukendt" }),
    ];
    const { pr, rest } = fordelSted(rows, raekker);
    expect(pr.get("g:a")?.map((x) => x.p_number)).toEqual(["1"]);
    expect(pr.get("p:9")?.map((x) => x.p_number)).toEqual(["2"]);
    expect(pr.get("k:k3")?.map((x) => x.p_number)).toEqual(["3"]);
    expect(rest.map((x) => x.p_number)).toEqual(["4"]);
    expect([...pr.values()].flat().length + rest.length).toBe(rows.length);
  });

  it("tæller samme afdeling som dækket, men ikke udækkede", () => {
    expect(erDaekketStatus("samme_sted")).toBe(true);
    expect(erDaekketStatus("direkte")).toBe(true);
    expect(erDaekketStatus("indirekte")).toBe(true);
    expect(erDaekketStatus("ikke")).toBe(false);
  });

  it("forklarer hvorfor et forslag ikke samles automatisk", () => {
    expect(forslagGrund("postnr", "4623")).toBe("andet postnummer (4623)");
    expect(forslagGrund("afstand")).toContain("over 30");
    expect(forslagGrund("offentlig")).toContain("offentlig");
    expect(forslagGrund("uden_cvr")).toBeNull();
  });
});
