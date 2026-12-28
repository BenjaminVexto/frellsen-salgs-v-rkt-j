import { describe, expect, it } from "vitest";
import { bygRingelisteMap, udledRingelisteMaerke } from "./ringeliste-maerke";

const base = { dato: "2026-10-20T10:00:00Z", listeNavn: "Efterår 2026", ringere: ["Anna Holm"] };

describe("udledRingelisteMaerke", () => {
  it("ikke ringet → aktivt mærkat", () => {
    const m = udledRingelisteMaerke({ ...base, status: "ny" })!;
    expect(m.tekst).toBe("Ringeliste · Ikke ringet");
    expect(m.aktiv).toBe(true);
    expect(m.graa).toBe(false);
  });

  it("skal_kontaktes behandles som ikke ringet", () => {
    expect(udledRingelisteMaerke({ ...base, status: "skal_kontaktes" })!.tekst).toBe("Ringeliste · Ikke ringet");
  });

  it("ring igen → aktivt mærkat med dato", () => {
    const m = udledRingelisteMaerke({ ...base, status: "ring_igen" })!;
    expect(m.tekst).toBe("Ringeliste · Ring igen 20. okt.");
    expect(m.aktiv).toBe(true);
  });

  it("ikke interesseret → gråt, inaktivt mærkat med dato", () => {
    const m = udledRingelisteMaerke({ ...base, status: "ikke_interesseret" })!;
    expect(m.tekst).toBe("Ringeliste · Ikke interesseret 20. okt.");
    expect(m.graa).toBe(true);
    expect(m.aktiv).toBe(false);
  });

  it("møde booket → Booket via ringeliste", () => {
    const m = udledRingelisteMaerke({ ...base, status: "moede_booket" })!;
    expect(m.tekst).toBe("Booket via ringeliste");
    expect(m.booket).toBe(true);
  });

  it("databasens status møde_booket → Booket via ringeliste", () => {
    const m = udledRingelisteMaerke({ ...base, status: "møde_booket" })!;
    expect(m.tekst).toBe("Booket via ringeliste");
    expect(m.booket).toBe(true);
    expect(m.aktiv).toBe(false);
  });

  it("andre statusser giver intet mærkat", () => {
    expect(udledRingelisteMaerke({ ...base, status: "kontaktet" })).toBeNull();
    expect(udledRingelisteMaerke({ ...base, status: "vundet" })).toBeNull();
  });

  it("tooltip er listenavn + ringere", () => {
    expect(udledRingelisteMaerke({ ...base, status: "ny" })!.tooltip).toBe("Efterår 2026 · Anna Holm");
  });
});

describe("udledRingelisteMaerke – egne (interne) lister", () => {
  const intern = { ...base, listeNavn: "SalesBot-emner", ringere: [], listeType: "intern" as const };

  it("ikke kontaktet", () => {
    expect(udledRingelisteMaerke({ ...intern, status: "ny" })!.tekst).toBe("Eget emne · Ikke kontaktet");
    expect(udledRingelisteMaerke({ ...intern, status: "skal_kontaktes" })!.tekst).toBe("Eget emne · Ikke kontaktet");
  });

  it("kontakt igen og ikke interesseret med dato", () => {
    expect(udledRingelisteMaerke({ ...intern, status: "ring_igen" })!.tekst).toBe("Eget emne · Kontakt igen 20. okt.");
    const m = udledRingelisteMaerke({ ...intern, status: "ikke_interesseret" })!;
    expect(m.tekst).toBe("Eget emne · Ikke interesseret 20. okt.");
    expect(m.graa).toBe(true);
  });

  it("møde booket sætter ikke booket", () => {
    for (const status of ["møde_booket", "moede_booket"]) {
      const m = udledRingelisteMaerke({ ...intern, status })!;
      expect(m.tekst).toBe("Eget emne · Møde booket");
      expect(m.booket).toBe(false);
    }
  });

  it("tæller aldrig i filteret På ringeliste, og tooltip er listenavnet", () => {
    for (const status of ["ny", "skal_kontaktes", "ring_igen", "ikke_interesseret", "møde_booket"]) {
      const m = udledRingelisteMaerke({ ...intern, status })!;
      expect(m.aktiv).toBe(false);
      expect(m.tooltip).toBe("SalesBot-emner");
    }
  });

  it("andre statusser giver intet mærkat", () => {
    expect(udledRingelisteMaerke({ ...intern, status: "kontaktet" })).toBeNull();
  });
});

describe("bygRingelisteMap", () => {
  const navne = new Map([["l1", "Liste A"], ["l2", "Liste B"]]);
  const ringere = new Map([["l1", ["Anna Holm"]], ["l2", ["Bo Ibsen", "Cecilie Dalsgaard"]]]);

  it("vælger nyeste tildeling pr. virksomhed", () => {
    const map = bygRingelisteMap(
      [
        { company_id: "c1", status: "ikke_interesseret", updated_at: "2026-09-01T00:00:00Z", contact_list_id: "l1" },
        { company_id: "c1", status: "ring_igen", updated_at: "2026-10-01T00:00:00Z", contact_list_id: "l2" },
      ],
      navne,
      ringere,
    );
    const info = map.get("c1")!;
    expect(info.status).toBe("ring_igen");
    expect(info.listeNavn).toBe("Liste B");
    expect(info.ringere).toEqual(["Bo Ibsen", "Cecilie Dalsgaard"]);
    expect(info.listeType).toBe("ringeliste");
  });

  const typer = new Map<string, "ringeliste" | "intern">([["l1", "ringeliste"], ["l2", "ringeliste"], ["i1", "intern"], ["i2", "intern"]]);
  const navneMedInterne = new Map([...navne, ["i1", "SalesBot-emner"], ["i2", "Leads fra LinkedIn"]]);

  it("ringelisten vinder over en nyere egen liste – uanset rækkefølge", () => {
    const ring = { company_id: "c1", status: "ny", updated_at: "2026-09-01T00:00:00Z", contact_list_id: "l1" };
    const egen = { company_id: "c1", status: "ring_igen", updated_at: "2026-11-01T00:00:00Z", contact_list_id: "i1" };
    for (const raekker of [[ring, egen], [egen, ring]]) {
      const info = bygRingelisteMap(raekker, navneMedInterne, ringere, typer).get("c1")!;
      expect(info.listeType).toBe("ringeliste");
      expect(info.listeNavn).toBe("Liste A");
      expect(udledRingelisteMaerke(info)!.tekst).toBe("Ringeliste · Ikke ringet");
    }
  });

  it("ringeliste-række på pause ignoreres, så det interne mærkat vises", () => {
    const info = bygRingelisteMap(
      [
        { company_id: "c3", status: "ring_igen", updated_at: "2026-11-01T00:00:00Z", contact_list_id: "l1", overtaget_at: "2026-12-28T16:00:00Z" },
        { company_id: "c3", status: "ny", updated_at: "2026-10-01T00:00:00Z", contact_list_id: "i1" },
      ],
      navneMedInterne,
      ringere,
      typer,
    ).get("c3")!;
    expect(info.listeType).toBe("intern");
    const m = udledRingelisteMaerke(info)!;
    expect(m.tekst).toBe("Eget emne · Ikke kontaktet");
    expect(m.aktiv).toBe(false);
  });

  it("kun en række på pause giver intet mærkat", () => {
    const map = bygRingelisteMap(
      [{ company_id: "c4", status: "ny", updated_at: "2026-11-01T00:00:00Z", contact_list_id: "l1", overtaget_at: "2026-12-28T16:00:00Z" }],
      navneMedInterne,
      ringere,
      typer,
    );
    expect(map.has("c4")).toBe(false);
  });

  it("kun egne lister: nyeste tildeling vinder og giver Eget emne-mærkat", () => {
    const info = bygRingelisteMap(
      [
        { company_id: "c2", status: "ny", updated_at: "2026-09-01T00:00:00Z", contact_list_id: "i1" },
        { company_id: "c2", status: "møde_booket", updated_at: "2026-10-01T00:00:00Z", contact_list_id: "i2" },
      ],
      navneMedInterne,
      ringere,
      typer,
    ).get("c2")!;
    expect(info.listeType).toBe("intern");
    const m = udledRingelisteMaerke(info)!;
    expect(m.tekst).toBe("Eget emne · Møde booket");
    expect(m.booket).toBe(false);
    expect(m.tooltip).toBe("Leads fra LinkedIn");
  });
});
