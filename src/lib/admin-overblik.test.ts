import { describe, expect, it } from "vitest";
import { Constants } from "@/integrations/supabase/types";
import {
  AKTIVITET_KOLONNE, aktivitetKolonne, aktivitetSaelgere, driftLinjer, erMoedeUdenDato, erMoedeUdenUdfald, erTilbudUdenOpfoelgning,
  koebenhavnMidnat, kraeverHandling, periodeFor, saelgerEtiket, taelAktiviteter, type AabenSag, type SaelgerBrug,
} from "./admin-overblik";

const NU = new Date("2026-12-28T19:00:00Z"); // mandag 28/12 kl. 20 dansk tid
const profiler = new Map([
  ["anders", { full_name: "Anders Mohr", is_active: true }],
  ["ole", { full_name: "Ole Reher", is_active: true }],
  ["malene", { full_name: "Malene Tønnesen", is_active: false }],
]);
let nr = 0;
const sag = (o: Partial<AabenSag>): AabenSag => ({
  id: `s${++nr}`, companyId: `c${nr}`, virksomhed: `Kunde ${nr}`, saelgerId: "anders", status: "moede_booket",
  moedeAt: null, moedeUdfald: null, opfoelgning: null, oprettet: "2026-11-01T09:00:00Z", ...o,
});

describe("aktivitetstyper", () => {
  it("de faktiske typer lægges i de rigtige kolonner", () => {
    expect(["besøg", "møde", "teams_møde"].map(aktivitetKolonne)).toEqual(["besoeg", "besoeg", "besoeg"]);
    expect(["opkald", "telefonopkald", "ikke_truffet"].map(aktivitetKolonne)).toEqual(["opkald", "opkald", "opkald"]);
    expect(aktivitetKolonne("email")).toBe("mail");
    expect(aktivitetKolonne("tilbud_sendt")).toBe("tilbud");
  });
  it("interne noter, andet og aftalte opfølgninger tæller ikke – og de gamle, ikke-eksisterende typer heller ikke", () => {
    for (const t of ["intern_note", "andet", "opfølgning_aftalt", "opfølgning", "linkedin", "talt_med", "møde_booket"]) expect(aktivitetKolonne(t)).toBeNull();
  });
  it("alle værdier i databasens activity_type er taget stilling til", () => {
    expect(Object.keys(AKTIVITET_KOLONNE).sort()).toEqual([...Constants.public.Enums.activity_type].sort());
  });
  it("tæller pr. sælger og kolonne", () => {
    const tal = taelAktiviteter([
      { created_by: "a", activity_type: "besøg" }, { created_by: "a", activity_type: "møde" }, { created_by: "a", activity_type: "ikke_truffet" },
      { created_by: "a", activity_type: "intern_note" }, { created_by: "b", activity_type: "email" }, { created_by: null, activity_type: "opkald" },
    ]);
    expect(tal.get("a")).toEqual({ besoeg: 2, opkald: 1, mail: 0, tilbud: 0 });
    expect(tal.get("b")).toEqual({ besoeg: 0, opkald: 0, mail: 1, tilbud: 0 });
    expect(tal.size).toBe(2);
  });
});

describe("møde uden udfald", () => {
  it("kun booket møde i fortiden uden udfald", () => {
    expect(erMoedeUdenUdfald({ status: "moede_booket", moedeAt: "2026-12-28T18:59:00Z", moedeUdfald: null }, NU)).toBe(true);
    expect(erMoedeUdenUdfald({ status: "moede_booket", moedeAt: "2026-12-28T19:01:00Z", moedeUdfald: null }, NU)).toBe(false); // fremtid
    expect(erMoedeUdenUdfald({ status: "moede_booket", moedeAt: "2026-12-01T10:00:00Z", moedeUdfald: "afholdt" }, NU)).toBe(false);
    expect(erMoedeUdenUdfald({ status: "moede_booket", moedeAt: null, moedeUdfald: null }, NU)).toBe(false);
    expect(erMoedeUdenUdfald({ status: "tilbud_sendt", moedeAt: "2026-12-01T10:00:00Z", moedeUdfald: null }, NU)).toBe(false);
  });
  it("møde uden dato er sin egen liste og vises kun, når der er nogen", () => {
    expect(erMoedeUdenDato({ status: "moede_booket", moedeAt: null })).toBe(true);
    expect(erMoedeUdenDato({ status: "tilbud_sendt", moedeAt: null })).toBe(false);
    const uden = kraeverHandling([sag({ moedeAt: "2026-12-01T10:00:00Z" })], profiler, NU);
    expect(uden.map((g) => g.noegle)).toEqual(["moede_uden_udfald", "tilbud_uden_opfoelgning"]);
    const med = kraeverHandling([sag({})], profiler, NU);
    expect(med.map((g) => [g.noegle, g.antal])).toEqual([["moede_uden_udfald", 0], ["moede_uden_dato", 1], ["tilbud_uden_opfoelgning", 0]]);
  });
  it("ældste først, med antal dage siden mødet", () => {
    const [g] = kraeverHandling([
      sag({ virksomhed: "Ny", moedeAt: "2026-12-27T23:30:00Z" }), // 28/12 kl. 00:30 dansk tid, i dag
      sag({ virksomhed: "Gammel", moedeAt: "2026-12-18T09:00:00Z", saelgerId: "ole" }),
    ], profiler, NU);
    expect(g!.sager.map((s) => [s.virksomhed, s.dato, s.dage, s.saelger])).toEqual([["Gammel", "2026-12-18", 10, "Ole Reher"], ["Ny", "2026-12-28", 0, "Anders Mohr"]]);
    expect(g!.aeldste).toBe("2026-12-18");
  });
});

describe("tilbud uden opfølgning", () => {
  it("uden dato eller med dato før i dag – ikke i dag eller senere", () => {
    expect(erTilbudUdenOpfoelgning({ status: "tilbud_sendt", opfoelgning: null }, "2026-12-28")).toBe(true);
    expect(erTilbudUdenOpfoelgning({ status: "tilbud_sendt", opfoelgning: "2026-12-27" }, "2026-12-28")).toBe(true);
    expect(erTilbudUdenOpfoelgning({ status: "tilbud_sendt", opfoelgning: "2026-12-28" }, "2026-12-28")).toBe(false);
    expect(erTilbudUdenOpfoelgning({ status: "tilbud_sendt", opfoelgning: "2027-01-05" }, "2026-12-28")).toBe(false);
    expect(erTilbudUdenOpfoelgning({ status: "moede_booket", opfoelgning: null }, "2026-12-28")).toBe(false);
    expect(erTilbudUdenOpfoelgning({ status: "vundet", opfoelgning: "2026-01-01" }, "2026-12-28")).toBe(false);
  });
  it("datoen er opfølgningsdatoen, ellers oprettelsesdatoen", () => {
    const g = kraeverHandling([
      sag({ status: "tilbud_sendt", opfoelgning: "2026-12-08" }),
      sag({ status: "tilbud_sendt", oprettet: "2026-11-28T10:00:00Z" }),
    ], profiler, NU).find((x) => x.noegle === "tilbud_uden_opfoelgning")!;
    expect(g.sager.map((s) => [s.dato, s.datoType, s.dage])).toEqual([["2026-11-28", "oprettet", 30], ["2026-12-08", "opfølgning", 20]]);
  });
});

describe("deaktiveret eller manglende sælger", () => {
  it("navnet på en deaktiveret sælger bevares i etiketten", () => {
    expect(saelgerEtiket("anders", profiler)).toBe("Anders Mohr");
    expect(saelgerEtiket("malene", profiler)).toBe("Uden aktiv sælger (Malene Tønnesen)");
    expect(saelgerEtiket(null, profiler)).toBe("Uden aktiv sælger (ingen sælger)");
    expect(saelgerEtiket("slettet", profiler)).toBe("Uden aktiv sælger (ingen sælger)");
  });
  it("sagerne forsvinder ikke, tæller med og står sidst i fordelingen – resten alfabetisk", () => {
    const [g] = kraeverHandling([
      sag({ moedeAt: "2026-12-01T10:00:00Z", saelgerId: "malene" }),
      sag({ moedeAt: "2026-12-02T10:00:00Z", saelgerId: "malene" }),
      sag({ moedeAt: "2026-12-03T10:00:00Z", saelgerId: "ole" }),
      sag({ moedeAt: "2026-12-04T10:00:00Z", saelgerId: "ole" }),
      sag({ moedeAt: "2026-12-04T10:00:00Z", saelgerId: "ole" }),
      sag({ moedeAt: "2026-12-05T10:00:00Z", saelgerId: "anders" }),
      sag({ moedeAt: "2026-12-06T10:00:00Z", saelgerId: null }),
    ], profiler, NU);
    expect(g!.antal).toBe(7);
    expect(g!.fordeling).toEqual([
      { saelger: "Anders Mohr", antal: 1 },
      { saelger: "Ole Reher", antal: 3 },
      { saelger: "Uden aktiv sælger (ingen sælger)", antal: 1 },
      { saelger: "Uden aktiv sælger (Malene Tønnesen)", antal: 2 },
    ]);
  });
});

describe("sælgere i aktivitetstabellen", () => {
  const p = (id: string, o: Partial<{ is_active: boolean; salesperson_no: string | null }> = {}) => ({ id, full_name: id, is_active: true, salesperson_no: "100", ...o });
  const intet: SaelgerBrug = { harLoggetInd: false, harAktivitet: false, harEmner: false, harSager: false };
  const brug: Record<string, SaelgerBrug> = {
    Øjvind: { ...intet, harLoggetInd: true },
    Bo: { ...intet, harAktivitet: true },
    Carl: { ...intet, harEmner: true },
    Dan: { ...intet, harSager: true },
    Ny: intet,
    Inaktiv: { ...intet, harLoggetInd: true },
    Intern: { ...intet, harLoggetInd: true, harAktivitet: true },
  };
  const alle = [p("Øjvind"), p("Ny"), p("Dan"), p("Inaktiv", { is_active: false }), p("Intern", { salesperson_no: "199" }), p("Carl"), p("Bo")];
  it("aktive uden den interne konto, kun dem der er i brug – alfabetisk", () => {
    expect(aktivitetSaelgere(alle, (id) => brug[id] ?? intet).map((x) => x.id)).toEqual(["Bo", "Carl", "Dan", "Øjvind"]);
  });
  it("kan login ikke læses, afgør de øvrige kriterier", () => {
    expect(aktivitetSaelgere(alle, (id) => ({ ...(brug[id] ?? intet), harLoggetInd: null })).map((x) => x.id)).toEqual(["Bo", "Carl", "Dan"]);
  });
});

describe("drift og periode", () => {
  it("ingen linjer, når alt er i orden eller en kontrol er udeladt", () => {
    expect(driftLinjer({ penhedFejl: 0, cvrFejl: null, fakturaFejlet: null, salesbotFejl: 0 })).toEqual([]);
  });
  it("én linje pr. problem", () => {
    expect(driftLinjer({ penhedFejl: 2, cvrFejl: 1, fakturaFejlet: "2026-12-10", salesbotFejl: 3 }).map((l) => l.noegle)).toEqual(["penhed", "cvr", "faktura", "salesbot"]);
  });
  it("perioder i dansk tid", () => {
    expect(periodeFor("uge", "2026-12-30")).toEqual({ fra: "2026-12-28", til: "2026-12-31" });
    expect(periodeFor("maaned", "2026-12-30")).toEqual({ fra: "2026-12-01", til: "2026-12-31" });
    expect(periodeFor("30d", "2026-12-30")).toEqual({ fra: "2026-11-30", til: "2026-12-31" });
    expect(periodeFor("custom", "2026-12-30", "2026-06-01", "2026-06-30")).toEqual({ fra: "2026-06-01", til: "2026-07-01" });
    expect(koebenhavnMidnat("2026-12-28")).toBe("2026-12-27T23:00:00.000Z");
    expect(koebenhavnMidnat("2026-06-29")).toBe("2026-06-28T22:00:00.000Z");
  });
});
