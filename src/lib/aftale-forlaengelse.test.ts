import { describe, expect, it } from "vitest";
import {
  antalPrPeriode,
  bygForlaengelse,
  gaeldendeStatus,
  maaSeMaskine,
  periodeFor,
  saelgerForLokation,
  samletStatus,
  udloebTekst,
  type ForlaengelseValg,
  type RaaMaskine,
} from "./aftale-forlaengelse";
import type { AftaleRegel } from "./master-agreement";

const I_DAG = "2026-12-28";

let nr = 0;
const maskine = (o: Partial<RaaMaskine> = {}): RaaMaskine => ({
  serienr: `S${++nr}`,
  binding_ophor: "2026-06-30",
  machine_type: "Brygger",
  agreement_type: "Leje",
  location_id: "lok1",
  lok_adresse: "Vej 1",
  lok_zip: "4000",
  lok_by: "Roskilde",
  lok_saelger: "mads",
  afdeling_nr: 11,
  company_id: "k1",
  company_navn: "Kunde 1",
  company_by: "Roskilde",
  company_saelger: "mads",
  segment_1: "400 [Privat]",
  segment_2: null,
  status: null,
  status_binding: null,
  ...o,
});

const valg = (o: Partial<ForlaengelseValg> = {}): ForlaengelseValg => ({
  today: I_DAG,
  aftaler: [],
  saelgerId: null,
  afdelingNr: null,
  tilladteAfdelinger: null,
  ...o,
});

describe("periodeinddeling", () => {
  it("udløbet er før i dag", () => {
    expect(periodeFor("2026-12-27", I_DAG)).toBe("udloebet");
    expect(periodeFor("2020-01-01", I_DAG)).toBe("udloebet");
  });
  it("0-90 dage går fra i dag til og med dag 90", () => {
    expect(periodeFor("2026-12-28", I_DAG)).toBe("0-90");
    expect(periodeFor("2027-03-28", I_DAG)).toBe("0-90");
  });
  it("3-6 måneder er dag 91 til 180", () => {
    expect(periodeFor("2027-03-29", I_DAG)).toBe("91-180");
    expect(periodeFor("2027-06-26", I_DAG)).toBe("91-180");
  });
  it("efter 180 dage er uden for listen", () => {
    expect(periodeFor("2027-06-27", I_DAG)).toBeNull();
  });
  it("tekster", () => {
    expect(udloebTekst("2027-02-11", I_DAG)).toBe("Om 45 dage");
    expect(udloebTekst("2026-08-25", I_DAG)).toBe("Udløbet 4 mdr.");
    expect(udloebTekst("2026-12-16", I_DAG)).toBe("Udløbet 12 dage");
    expect(udloebTekst("2026-12-28", I_DAG)).toBe("Udløber i dag");
  });
});

describe("tidligste udløb pr. kunde", () => {
  it("kunden tælles i den tidligste periode og vises én gang", () => {
    const r = bygForlaengelse(
      [
        maskine({ binding_ophor: "2027-05-01" }),
        maskine({ binding_ophor: "2026-03-01" }),
        maskine({ binding_ophor: "2027-01-15" }),
        maskine({ company_id: "k2", company_navn: "Kunde 2", binding_ophor: "2027-04-15" }),
      ],
      valg(),
    );
    expect(r.kunder).toHaveLength(2);
    const k1 = r.kunder.find((k) => k.companyId === "k1")!;
    expect(k1.tidligste).toBe("2026-03-01");
    expect(k1.periode).toBe("udloebet");
    expect(k1.maskiner.map((m) => m.binding)).toEqual(["2026-03-01", "2027-01-15", "2027-05-01"]);
    expect(antalPrPeriode(r.kunder)).toEqual({ udloebet: 1, "0-90": 0, "91-180": 1 });
  });
  it("maskiner mere end 180 dage ude er ikke med", () => {
    expect(bygForlaengelse([maskine({ binding_ophor: "2027-12-01" })], valg()).kunder).toHaveLength(0);
  });
});

describe("sælger pr. lokation", () => {
  it("lokationens sælger afgør; kontoens sælger bruges kun, når lokationen er tom", () => {
    expect(saelgerForLokation("ole", "mads")).toBe("ole");
    expect(saelgerForLokation(null, "mads")).toBe("mads");
    expect(saelgerForLokation(null, null)).toBeNull();
  });
  it("en sælger ser kun maskiner på egne lokationer", () => {
    const raa = [
      maskine({ serienr: "egen", lok_saelger: "mads", company_saelger: "ole" }),
      maskine({ serienr: "andens", lok_saelger: "ole", company_saelger: "mads" }),
      maskine({ serienr: "fald-tilbage", lok_saelger: null, company_saelger: "mads" }),
      maskine({ serienr: "ingen", lok_saelger: null, company_saelger: null }),
    ];
    const mads = bygForlaengelse(raa, valg({ saelgerId: "mads" }));
    expect(mads.kunder.flatMap((k) => k.maskiner.map((m) => m.serienr)).sort()).toEqual([
      "egen",
      "fald-tilbage",
    ]);
    const alle = bygForlaengelse(raa, valg());
    expect(alle.kunder.flatMap((k) => k.maskiner)).toHaveLength(4);
  });
  it("afdelingsfilter og afdelingsadgang", () => {
    const r = { lok_saelger: "mads", company_saelger: null, afdeling_nr: 21 };
    expect(maaSeMaskine(r, { saelgerId: null, afdelingNr: 11, tilladteAfdelinger: null })).toBe(false);
    expect(maaSeMaskine(r, { saelgerId: null, afdelingNr: 21, tilladteAfdelinger: [21] })).toBe(true);
    expect(maaSeMaskine(r, { saelgerId: null, afdelingNr: null, tilladteAfdelinger: [11] })).toBe(false);
  });
});

describe("status knyttet til bindingsdato", () => {
  it("gælder kun den dato, den blev sat på", () => {
    expect(gaeldendeStatus("fornyet", "2026-06-30", "2026-06-30")).toBe("fornyet");
    expect(gaeldendeStatus("fornyet", "2026-06-30", "2029-06-30")).toBeNull();
    expect(gaeldendeStatus("tabt", "2026-06-30", "2027-01-01")).toBeNull();
  });
  it("uden gemt dato gælder statussen den nuværende dato", () => {
    expect(gaeldendeStatus("kontaktet", null, "2026-06-30")).toBe("kontaktet");
  });
  it("fornyet flyttes ud af listen, tabt skjules, og ny dato bringer maskinen tilbage", () => {
    const r = bygForlaengelse(
      [
        maskine({ serienr: "f", status: "fornyet", status_binding: "2026-06-30" }),
        maskine({ serienr: "t", status: "tabt", status_binding: "2026-06-30" }),
        maskine({ serienr: "k", status: "kontaktet", status_binding: "2026-06-30" }),
        maskine({
          serienr: "igen",
          company_id: "k2",
          binding_ophor: "2027-02-01",
          status: "fornyet",
          status_binding: "2024-02-01",
        }),
      ],
      valg(),
    );
    expect(r.afventer.map((m) => m.serienr)).toEqual(["f"]);
    expect(r.tabte.map((m) => m.serienr)).toEqual(["t"]);
    const k1 = r.kunder.find((k) => k.companyId === "k1")!;
    expect(k1.maskiner.map((m) => m.serienr)).toEqual(["k"]);
    expect(k1.status).toBe("kontaktet");
    const k2 = r.kunder.find((k) => k.companyId === "k2")!;
    expect(k2.maskiner[0]?.status).toBeNull();
  });
  it("forskellige statusser vises som blandet", () => {
    expect(samletStatus(["kontaktet", "kontaktet"])).toBe("kontaktet");
    expect(samletStatus(["kontaktet", null])).toBe("blandet");
    expect(samletStatus(["kontaktet", "i_gang"])).toBe("blandet");
    expect(samletStatus([null, null])).toBeNull();
  });
});

describe("hovedaftale", () => {
  const aftale = (o: Partial<AftaleRegel> & { id: string }): AftaleRegel => ({
    name: "Aftale",
    kp1_code: null,
    kp2_code: null,
    valid_to: null,
    maskiner_folger_hovedaftale: true,
    ...o,
  });
  it("undertrykte maskiner vises aldrig – heller ikke i afsnittene for fornyet og tabt", () => {
    const r = bygForlaengelse(
      [
        maskine({ serienr: "u1", segment_1: "70 [FUS]" }),
        maskine({ serienr: "u2", segment_1: "70 [FUS]", status: "fornyet" }),
        maskine({ serienr: "u3", segment_1: "70 [FUS]", status: "tabt" }),
        maskine({ serienr: "vises", company_id: "k2", segment_1: "400 [Privat]" }),
      ],
      valg({ aftaler: [aftale({ id: "a", kp1_code: "70", valid_to: "2026-01-01" })] }),
    );
    expect(r.kunder.flatMap((k) => k.maskiner.map((m) => m.serienr))).toEqual(["vises"]);
    expect(r.afventer).toHaveLength(0);
    expect(r.tabte).toHaveLength(0);
  });
  it("KP2-aftale uden hak slår KP1-aftale med hak, så maskinen vises", () => {
    const r = bygForlaengelse(
      [maskine({ segment_1: "70 [FUS]", segment_2: "71 [Guldborgsund]" })],
      valg({
        aftaler: [
          aftale({ id: "a", kp1_code: "70" }),
          aftale({ id: "b", kp2_code: "71", maskiner_folger_hovedaftale: false }),
        ],
      }),
    );
    expect(r.kunder).toHaveLength(1);
  });
});
