import { describe, expect, it } from "vitest";
import { erRenKp1Regel, erUdbudsaftale, faneFraUrl, prislisteKilde, uploadMaal } from "./aftale-side";
import { afgoerendeAftale, sikkertHak, undertrykkelseForKunde, type AftaleRegel } from "./master-agreement";

const aftale = (o: Partial<AftaleRegel> & { id: string }): AftaleRegel => ({ name: o.id, kp1_code: null, kp2_code: null, valid_to: null, maskiner_folger_hovedaftale: false, ...o });

describe("samme side for alle aftaler", () => {
  it("prislisten findes på alle aftaler: kun KP1 (Assens Kommune, KP1 101), kun KP2 (Meyer Kantiner, KP2 43) og begge", () => {
    expect(prislisteKilde({ kp1_code: "101", kp2_code: null })).toEqual({ niveau: "kp1", kode: "101" });
    expect(prislisteKilde({ kp1_code: null, kp2_code: "43" })).toEqual({ niveau: "kp2", kode: "43" });
    expect(prislisteKilde({ kp1_code: "70", kp2_code: "129" })).toEqual({ niveau: "kp2", kode: "129" });
    expect(prislisteKilde({ kp1_code: null, kp2_code: " " })).toBeNull();
  });

  it("fanen huskes i adressen; ukendt eller tom giver Aftaledokument", () => {
    expect(faneFraUrl("virksomheder")).toBe("virksomheder");
    expect(faneFraUrl("prisliste")).toBe("prisliste");
    expect(faneFraUrl(undefined)).toBe("dokument");
    expect(faneFraUrl("prismatrix")).toBe("dokument");
  });

  it("KP1-prislisten tæller kun rene KP1-regler, som tabellen", () => {
    expect(erRenKp1Regel({ fak_kundenr: null, kundeprisgruppe2: null })).toBe(true);
    expect(erRenKp1Regel({ fak_kundenr: "0", kundeprisgruppe2: "0" })).toBe(true);
    expect(erRenKp1Regel({ fak_kundenr: "12345", kundeprisgruppe2: null })).toBe(false);
    expect(erRenKp1Regel({ fak_kundenr: "", kundeprisgruppe2: "129 [FUS]" })).toBe(false);
  });

  it("udbudsaftale, når flertallet af virksomhederne har kundesegment 3 = 40 (feltet hedder så Udbud)", () => {
    expect(erUdbudsaftale(102, 102)).toBe(true);
    expect(erUdbudsaftale(2391, 2387)).toBe(true);
    expect(erUdbudsaftale(229, 1)).toBe(false);
    expect(erUdbudsaftale(4, 0)).toBe(false);
    expect(erUdbudsaftale(0, 0)).toBe(false);
  });

  it("upload uden gemte oplysninger sender prisgruppen; med gemte oplysninger sender den aftalens id", () => {
    expect(uploadMaal({ id: null, kp1_code: "101", kp2_code: null })).toEqual({ kp1_code: "101", kp2_code: null });
    expect(uploadMaal({ id: "abc", kp1_code: "101", kp2_code: null })).toEqual({ agreement_id: "abc" });
  });
});

describe("upload, KAM, gyldighed og noter ændrer aldrig sælgernes udløbslister", () => {
  const fus = aftale({ id: "fus", kp1_code: "70", maskiner_folger_hovedaftale: true });
  // En række oprettet automatisk ved upload: der er ikke taget stilling til hakket.
  const auto = (hak: boolean) => aftale({ id: "auto", kp2_code: "129", maskiner_folger_hovedaftale: hak, maskinudloeb_afgjort: false });

  it("en automatisk oprettet KP2-række overtager ikke pladsen fra KP1-aftalen med hakket", () => {
    for (const hak of [false, true]) {
      expect(afgoerendeAftale([fus, auto(hak)], "70 [FUS]", "129 [Underaftale]")?.id).toBe("fus");
      expect(undertrykkelseForKunde([fus, auto(hak)], "70 [FUS]", "129 [Underaftale]")?.agreementId).toBe("fus");
    }
  });

  it("den giver heller ikke undertrykkelse til kunder, der ikke havde den", () => {
    expect(undertrykkelseForKunde([fus, auto(true)], "25 [Privat]", "129 [Underaftale]")).toBeNull();
  });

  it("KP2-gruppe, hvor kun nogle af kunderne ligger under KP1-aftalen med hakket: ingen kunde skifter", () => {
    const foer = [fus];
    const efter = [fus, auto(false)];
    for (const [s1, s2] of [["70 [FUS]", "129 [X]"], ["25 [Privat]", "129 [X]"], [null, "129 [X]"]] as const) {
      expect(!!undertrykkelseForKunde(efter, s1, s2)).toBe(!!undertrykkelseForKunde(foer, s1, s2));
    }
  });

  it("når administratoren selv har taget stilling, gælder KP2-aftalen igen – også uden hak", () => {
    const afgjort = aftale({ id: "kp2", kp2_code: "129", maskiner_folger_hovedaftale: false, maskinudloeb_afgjort: true });
    expect(undertrykkelseForKunde([fus, afgjort], "70 [FUS]", "129 [X]")).toBeNull();
    // Rækker fra før feltet fandtes regnes som afgjorte.
    expect(afgoerendeAftale([fus, aftale({ id: "gl", kp2_code: "129" })], "70 [FUS]", "129 [X]")?.id).toBe("gl");
  });

  it("en ikke-afgjort række med begge koder falder tilbage til KP2-aftalen, derefter KP1", () => {
    const kp2 = aftale({ id: "kp2", kp2_code: "129", maskiner_folger_hovedaftale: true });
    const begge = aftale({ id: "begge", kp1_code: "70", kp2_code: "129", maskinudloeb_afgjort: false });
    expect(afgoerendeAftale([fus, kp2, begge], "70", "129")?.id).toBe("kp2");
    expect(afgoerendeAftale([fus, begge], "70", "129")?.id).toBe("fus");
  });

  it("det gemte hak vælges, så også ældre kode giver samme lister: alle kunder under hakket → hak", () => {
    const grupper = [{ k1: "70", k2: "129", konti: 420 }, { k1: "70", k2: null, konti: 900 }, { k1: "25", k2: "43", konti: 4 }];
    expect(sikkertHak({ kp1_code: null, kp2_code: "129" }, [fus], grupper)).toEqual({ hak: true, uaendret: true });
    expect(sikkertHak({ kp1_code: null, kp2_code: "43" }, [fus], grupper)).toEqual({ hak: false, uaendret: true });
    expect(sikkertHak({ kp1_code: "25", kp2_code: null }, [fus], grupper)).toEqual({ hak: false, uaendret: true });
  });

  it("blandet gruppe: ældre kode kan ikke holdes uændret, og det siges (ny kode springer rækken over)", () => {
    const grupper = [{ k1: "70", k2: "129", konti: 400 }, { k1: "25", k2: "129", konti: 20 }];
    expect(sikkertHak({ kp1_code: null, kp2_code: "129" }, [fus], grupper)).toEqual({ hak: false, uaendret: false });
  });
});
