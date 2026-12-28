import { describe, expect, it } from "vitest";
import { gaeldendeStatus, matcherKundestatus, soegeValgEfterTekst, statusAntal } from "./status-oversigt";

const rows = [
  { customer_type: "aktiv_kunde" },
  { customer_type: "sovende_kunde" },
  { customer_type: "tidligere_kunde" },
  { customer_type: "sovende_kunde", koeber_paa_konto: "other-account" },
];
describe("statusoversigt", () => {
  it("aktive først skjuler sovende i listen, men bevarer antallet", () => {
    expect(rows.filter((r) => matcherKundestatus(r, ["aktiv_kunde"]))).toEqual([rows[0]]);
    expect(statusAntal(rows)).toEqual({ alle: 4, aktiv_kunde: 1, sovende_kunde: 1, tidligere_kunde: 1 });
  });
  it("Alle beholder alle søgeresultater", () => {
    expect(rows.filter((r) => matcherKundestatus(r, []))).toHaveLength(4);
  });
  it("sovende vises uden konti, der køber via søsterkonto", () => {
    expect(rows.filter((r) => matcherKundestatus(r, ["sovende_kunde"]))).toEqual([rows[1]]);
  });
});

describe("status under søgning på /virksomheder", () => {
  const gemt = ["aktiv_kunde"];
  it("med tekst i søgefeltet søges der i alle statusser; forvalget gælder kun et tomt felt", () => {
    expect(gaeldendeStatus("", gemt, null)).toEqual(["aktiv_kunde"]);
    expect(gaeldendeStatus("   ", gemt, null)).toEqual(["aktiv_kunde"]);
    expect(gaeldendeStatus("dsv", gemt, null)).toEqual([]); // "Alle"
  });
  it("et fanevalg under søgning gælder, til feltet ryddes – så vender listen tilbage til det tidligere valg", () => {
    let valg: string[] | null = null;
    valg = soegeValgEfterTekst("dsv", valg);
    expect(gaeldendeStatus("dsv", gemt, valg)).toEqual([]);
    valg = ["sovende_kunde"]; // brugeren klikker på en fane under søgningen
    valg = soegeValgEfterTekst("dsv road", valg);
    expect(gaeldendeStatus("dsv road", gemt, valg)).toEqual(["sovende_kunde"]);
    valg = soegeValgEfterTekst("", valg); // feltet ryddes
    expect(valg).toBeNull();
    expect(gaeldendeStatus("", gemt, valg)).toEqual(["aktiv_kunde"]);
    expect(gemt).toEqual(["aktiv_kunde"]); // det gemte filter er aldrig blevet ændret
    expect(gaeldendeStatus("ny søgning", gemt, soegeValgEfterTekst("ny søgning", valg))).toEqual([]); // næste søgning starter igen på "Alle"
  });
});
