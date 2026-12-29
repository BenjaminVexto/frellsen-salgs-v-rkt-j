import { describe, expect, it } from "vitest";
import { indekserKonto, lokationHit, matchKonto, tolkSoegning } from "./company-search";
import { KONTO_FELTER, brugerMaskinfilter, pakUdSoegegrundlag, pakUdUdstyr, type SoegegrundlagUdtraek } from "./soegegrundlag";

/** Et lille udtræk i samme form som SQL-funktionen virksomhed_soegegrundlag leverer. */
function udtraek(): SoegegrundlagUdtraek {
  const tom = Object.fromEntries(KONTO_FELTER.map((f) => [f, [null, null]])) as SoegegrundlagUdtraek["k"];
  return {
    k: {
      ...tom,
      id: ["a", "b"],
      name: ["Alfa A/S", "Beta ApS"],
      cvr: ["11111111", null],
      address: ["Havnevej 1", "Skovvej 2"],
      city: ["Odense", "Vejle"],
      zip: ["5000", "7100"],
      customer_type: ["aktiv_kunde", "nyt_emne"],
      sources: [["visma"], null],
      assigned_to: ["s1", null],
      visma_id: ["1001", "2002"],
      // true = samme som kundenummeret
      visma_delivery_id: [true, "2999"],
    },
    l: {
      ix: [0, 0, 1],
      city: [true, "Svendborg", true],
      address: [true, "Møllevej 7", "Engvej 9"],
      zip: [true, "5700", true],
      nr: [true, "1005", null],
      saelger: [true, "s2", null],
      pn: [[1, ["1012345678"], ["Alfa Lager Svendborg"]]],
    },
  };
}

describe("søgegrundlag: udpakning af det samlede udtræk", () => {
  const g = pakUdSoegegrundlag("v1", udtraek());

  it("giver de samme kontofelter som de gamle enkeltkald, i samme rækkefølge", () => {
    expect(g.version).toBe("v1");
    expect(g.rows.map((r) => r.name)).toEqual(["Alfa A/S", "Beta ApS"]);
    expect(Object.keys(g.rows[0] ?? {}).sort()).toEqual([...KONTO_FELTER].sort());
    expect(g.rows[0]).toMatchObject({ id: "a", cvr: "11111111", sources: ["visma"], assigned_to: "s1", visma_id: "1001" });
    expect(g.rows[1]).toMatchObject({ id: "b", cvr: null, sources: null, assigned_to: null });
  });

  it("leveringsnummer, der er magen til kundenummeret, sendes kun én gang, men pakkes ud igen", () => {
    expect(g.rows[0]?.visma_delivery_id).toBe("1001");
    expect(g.rows[1]?.visma_delivery_id).toBe("2999");
  });

  it("afdelingens felter, der er magen til virksomhedens, arves; de øvrige er afdelingens egne", () => {
    expect(g.locationMap.get("a")).toEqual([
      { city: "Odense", address: "Havnevej 1", zip: "5000", visma_delivery_no: "1001", saelger_user_id: "s1" },
      { city: "Svendborg", address: "Møllevej 7", zip: "5700", visma_delivery_no: "1005", saelger_user_id: "s2", p_numre: ["1012345678"], penhed_navne: ["Alfa Lager Svendborg"] },
    ]);
    // null er ikke det samme som "magen til": afdelingen har ingen sælger og intet leveringsnr.
    expect(g.locationMap.get("b")).toEqual([{ city: "Vejle", address: "Engvej 9", zip: "7100", visma_delivery_no: null, saelger_user_id: null }]);
  });

  it("afdelingens adresse, leveringsnr. og P-enhedsnavn kan søges frem, så snart udtrækket er pakket ud", () => {
    const [alfa] = g.rows;
    if (!alfa) throw new Error("mangler række");
    const lok = g.locationMap.get(alfa.id) ?? [];
    const ix = indekserKonto(alfa, lok, null);
    expect(matchKonto(ix, tolkSoegning("møllevej"))).toBe(5);
    expect(matchKonto(ix, tolkSoegning("1005"))).toBe(1);
    expect(matchKonto(ix, tolkSoegning("lager svendborg"))).not.toBeNull();
    expect(matchKonto(ix, tolkSoegning("engvej"))).toBeNull();
    expect(lokationHit(lok, "møllevej")?.lokation.address).toBe("Møllevej 7");
  });

  it("tåler et tomt udtræk (fx en bruger uden virksomheder i sine afdelinger)", () => {
    const tom = Object.fromEntries(KONTO_FELTER.map((f) => [f, null])) as SoegegrundlagUdtraek["k"];
    const t = pakUdSoegegrundlag("v0", { k: tom, l: { ix: null, city: null, address: null, zip: null, nr: null, saelger: null, pn: [] } });
    expect(t.rows).toEqual([]);
    expect(t.locationMap.size).toBe(0);
  });
});

describe("maskinoversigten hentes kun, når et maskinfilter bruges", () => {
  it("er slået fra uden maskinfilter og til med et af de to", () => {
    expect(brugerMaskinfilter({ machines: [], machineTypeQuery: "  " })).toBe(false);
    expect(brugerMaskinfilter({ machines: ["leased"], machineTypeQuery: "" })).toBe(true);
    expect(brugerMaskinfilter({ machines: [], machineTypeQuery: "Bonamat" })).toBe(true);
  });

  it("pakkes ud til samme oversigt pr. virksomhed som før", () => {
    const m = pakUdUdstyr([["a", true, false, false, ["Bonamat"]], ["b", false, true, true, null]]);
    expect(m.get("a")).toEqual({ hasAny: true, hasFreeLoan: true, hasService: false, hasLeased: false, machineTypes: ["Bonamat"] });
    expect(m.get("b")).toEqual({ hasAny: true, hasFreeLoan: false, hasService: true, hasLeased: true, machineTypes: [] });
    expect(m.get("c")).toBeUndefined();
  });
});
