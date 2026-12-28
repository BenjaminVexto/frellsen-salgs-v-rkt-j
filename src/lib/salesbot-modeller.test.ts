import { describe, expect, it } from "vitest";
import { findModel, gyldigModel, modelNavn, modelOverskrift, modelValg, prisTal } from "./salesbot-modeller";

const PRISER = [
  { model: "claude-sonnet-5-6", input_usd: 2, output_usd: 10, max_prompt_tokens: null },
  { model: "claude-haiku-5-5", input_usd: "0.10", output_usd: "0.50", max_prompt_tokens: 100000 },
];

describe("SalesBot: modelvalg", () => {
  it("læsbart navn ud fra model-id; ukendt opbygning giver intet navn", () => {
    expect(modelNavn("claude-haiku-5-5")).toBe("Haiku 5.5");
    expect(modelNavn("claude-sonnet-5-6")).toBe("Sonnet 5.6");
    expect(modelNavn("claude-opus-6")).toBe("Opus 6");
    expect(modelNavn("claude-sonnet-5-6-20270101")).toBe("Sonnet 5.6");
    expect(modelNavn("gpt-x")).toBeNull();
    expect(modelNavn("min-egen-model")).toBeNull();
  });
  it("priser: hele tal uden decimaler, ellers to", () => {
    expect([prisTal(2), prisTal(10), prisTal(0.1), prisTal(0.5), prisTal(1.25)]).toEqual(["2", "10", "0,10", "0,50", "1,25"]);
  });
  it("linjerne i dropdownen, billigste først", () => {
    expect(modelValg(PRISER).map((v) => v.tekst)).toEqual([
      "Haiku 5.5 – billigst · 0,10 / 0,50 USD pr. mio. tokens",
      "Sonnet 5.6 – grundigst · 2 / 10 USD pr. mio. tokens",
    ]);
  });
  it("kun modeller med pris er med", () => {
    const v = modelValg([...PRISER, { model: "claude-opus-6", input_usd: null, output_usd: null }, { model: "claude-test-1", input_usd: 0, output_usd: 0 }, { model: " ", input_usd: 1, output_usd: 1 }]);
    expect(v.map((x) => x.id)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-6"]);
  });
  it("ukendt model uden læsbart navn vises med sit id; den midterste har ingen beskrivelse", () => {
    const v = modelValg([...PRISER, { model: "min-egen-model", input_usd: 1, output_usd: 4 }]);
    expect(v.map((x) => x.tekst)).toEqual([
      "Haiku 5.5 – billigst · 0,10 / 0,50 USD pr. mio. tokens",
      "min-egen-model · 1 / 4 USD pr. mio. tokens",
      "Sonnet 5.6 – grundigst · 2 / 10 USD pr. mio. tokens",
    ]);
  });
  it("én model alene kaldes hverken billigst eller grundigst", () => {
    expect(modelValg([PRISER[0]!])[0]!.tekst).toBe("Sonnet 5.6 · 2 / 10 USD pr. mio. tokens");
  });
  it("hjælpeteksten findes kun på Haiku", () => {
    const v = modelValg(PRISER);
    expect(findModel(v, "claude-haiku-5-5")!.hjaelp).toBe("Højst 100.000 tokens pr. kald. Brug højst 2 søgninger.");
    expect(findModel(v, "claude-sonnet-5-6")!.hjaelp).toBeNull();
  });
  it("en gemt model, der ikke er på listen, er ukendt og kan ikke gemmes", () => {
    const v = modelValg(PRISER);
    expect(gyldigModel(v, "claude-sonnet-5-6")).toBe(true);
    expect(gyldigModel(v, " claude-haiku-5-5 ")).toBe(true);
    for (const m of ["claude-sonnet-4", "", null, undefined, "Claude-Sonnet-5-6"]) expect(gyldigModel(v, m)).toBe(false);
    expect(modelOverskrift(v, "claude-sonnet-4")).toBe("Ukendt model");
    expect(modelOverskrift(v, "claude-sonnet-5-6")).toBe("Sonnet 5.6");
    expect(gyldigModel([], "claude-sonnet-5-6")).toBe(false);
  });
});
