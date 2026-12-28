import { describe, expect, it } from "vitest";
import {
  afgoerendeAftale,
  aftaleLinjeSynlig,
  aftaleLinjeVises,
  isMachineWarningSuppressed,
  masterAgreementTooltip,
  undertrykkelseForKunde,
  type AftaleRegel,
} from "./master-agreement";

const aftale = (o: Partial<AftaleRegel> & { id: string }): AftaleRegel => ({
  name: `Aftale ${o.id}`,
  kp1_code: null,
  kp2_code: null,
  valid_to: null,
  maskiner_folger_hovedaftale: true,
  ...o,
});

const I_DAG = "2026-12-28";

describe("maskiner under hovedaftale er altid undertrykt", () => {
  const tilfaelde: [string, string | null][] = [
    ["tom slutdato", null],
    ["slutdato i fremtiden", "2029-06-30"],
    ["slutdato inden for 90 dage", "2027-02-01"],
    ["overskredet slutdato", "2026-01-31"],
  ];
  for (const [navn, validTo] of tilfaelde) {
    it(navn, () => {
      const sup = undertrykkelseForKunde(
        [aftale({ id: "a", kp1_code: "70", valid_to: validTo })],
        "70 [FUS (16 kommuner)]",
        null,
      );
      expect(sup?.validTo ?? null).toBe(validTo);
      expect(isMachineWarningSuppressed(sup)).toBe(true);
    });
  }

  it("ingen aftale: ikke undertrykt", () => {
    const sup = undertrykkelseForKunde(
      [aftale({ id: "a", kp1_code: "70" })],
      "400 [Personale salg]",
      "0",
    );
    expect(sup).toBeNull();
    expect(isMachineWarningSuppressed(sup)).toBe(false);
  });

  it("aftale uden hak: ikke undertrykt", () => {
    const sup = undertrykkelseForKunde(
      [aftale({ id: "a", kp1_code: "70", maskiner_folger_hovedaftale: false })],
      "70 [FUS]",
      null,
    );
    expect(isMachineWarningSuppressed(sup)).toBe(false);
  });
});

describe("match på kundeprisgrupper", () => {
  it("KP1-match på den indledende talkode, eksakt", () => {
    const a = [aftale({ id: "a", kp1_code: "70" })];
    expect(undertrykkelseForKunde(a, "70 [FUS (16 kommuner)]", "71 [Guldborgsund]")?.agreementId).toBe("a");
    expect(undertrykkelseForKunde(a, "700 [Andet]", null)).toBeNull();
    expect(undertrykkelseForKunde(a, "7 [Andet]", null)).toBeNull();
  });

  it("KP2-match på den indledende talkode, eksakt", () => {
    const a = [aftale({ id: "b", kp2_code: "197" })];
    expect(undertrykkelseForKunde(a, "45 [SUS]", "197 [Kommune]")?.agreementId).toBe("b");
    expect(undertrykkelseForKunde(a, "45 [SUS]", "1970 [Andet]")).toBeNull();
    expect(undertrykkelseForKunde(a, "197 [Andet]", "12 [Andet]")).toBeNull();
  });

  it("KP2 uden hak slår KP1 med hak", () => {
    const a = [
      aftale({ id: "kp1", kp1_code: "70" }),
      aftale({ id: "kp2", kp2_code: "71", maskiner_folger_hovedaftale: false }),
    ];
    expect(afgoerendeAftale(a, "70 [FUS]", "71 [Guldborgsund]")?.id).toBe("kp2");
    expect(undertrykkelseForKunde(a, "70 [FUS]", "71 [Guldborgsund]")).toBeNull();
    // Andre kunder på KP1 70 følger stadig KP1-aftalen.
    expect(undertrykkelseForKunde(a, "70 [FUS]", "72 [Holbæk]")?.agreementId).toBe("kp1");
  });

  it("KP2 med hak slår KP1 uden hak", () => {
    const a = [
      aftale({ id: "kp1", kp1_code: "70", maskiner_folger_hovedaftale: false }),
      aftale({ id: "kp2", kp2_code: "71" }),
    ];
    expect(undertrykkelseForKunde(a, "70 [FUS]", "71 [Guldborgsund]")?.agreementId).toBe("kp2");
  });

  it("aftale med både KP1 og KP2 kræver begge", () => {
    const a = [aftale({ id: "ab", kp1_code: "70", kp2_code: "71" })];
    expect(undertrykkelseForKunde(a, "70 [FUS]", "71 [G]")?.agreementId).toBe("ab");
    expect(undertrykkelseForKunde(a, "80 [Jysk]", "71 [G]")).toBeNull();
    expect(undertrykkelseForKunde(a, "70 [FUS]", "72 [H]")).toBeNull();
  });
});

describe("tekst", () => {
  it("skriver aldrig ukendt dato", () => {
    const t = masterAgreementTooltip({ agreementId: "a", agreementName: "FUS", validTo: null });
    expect(t).toContain("Kører videre under FUS");
    expect(t).not.toContain("ukendt");
  });
});

describe("aftalelinjen på forsiden", () => {
  const a = (valid_to: string | null, hak = true) => ({
    valid_to,
    maskiner_folger_hovedaftale: hak,
  });
  it("vises ved overskredet slutdato og inden for 180 dage", () => {
    expect(aftaleLinjeVises(a("2026-01-31"), I_DAG)).toBe(true);
    expect(aftaleLinjeVises(a("2027-06-26"), I_DAG)).toBe(true);
  });
  it("vises ikke uden slutdato, efter 180 dage eller uden hak", () => {
    expect(aftaleLinjeVises(a(null), I_DAG)).toBe(false);
    expect(aftaleLinjeVises(a("2027-06-27"), I_DAG)).toBe(false);
    expect(aftaleLinjeVises(a("2027-01-31", false), I_DAG)).toBe(false);
  });
  it("ses af den ansvarlige og admin; uden ansvarlig kun admin", () => {
    expect(aftaleLinjeSynlig("u1", "u1", false)).toBe(true);
    expect(aftaleLinjeSynlig("u1", "u2", false)).toBe(false);
    expect(aftaleLinjeSynlig("u1", "u2", true)).toBe(true);
    expect(aftaleLinjeSynlig(null, "u2", false)).toBe(false);
    expect(aftaleLinjeSynlig(null, "u2", true)).toBe(true);
  });
});
