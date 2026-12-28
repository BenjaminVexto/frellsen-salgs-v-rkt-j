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

/* ───────── Dynamisk modelliste (mocks – ingen rigtige kald) ───────── */

import { afterEach, beforeEach, vi } from "vitest";
import { MODEL_STATUS_TEKST, agentModelStatus, hentAlleModelSider, laesTal, maaFaaPris, modelGrupper, modelOverskriftFra, prisFejl, type ApiModel } from "./salesbot-modeller";
import { hentClaudeModeller, modeloversigt, nulstilModelPause, type ModelDb } from "./salesbot/modeller.server";

const api = (id: string, navn: string): ApiModel => ({ id, display_name: navn, max_input_tokens: 1_000_000, max_tokens: 128_000 });
const API = [api("claude-sonnet-5-6", "Claude Sonnet 5.6"), api("claude-opus-5-6", "Claude Opus 5.6"), api("claude-haiku-5-5", "Claude Haiku 5.5")];
const raa = (m: ApiModel) => ({ type: "model", id: m.id, display_name: m.display_name, max_input_tokens: m.max_input_tokens, max_tokens: m.max_tokens, capabilities: {} });
const svar = (status: number, json: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
const NU = new Date("2026-12-28T20:00:00Z");

function mockDb(o: { admin?: boolean; tm?: boolean; cache?: { modeller: ApiModel[] | null; hentet: string | null }; priser?: typeof PRISER } = {}) {
  const db = {
    erAdmin: vi.fn(async () => o.admin ?? true),
    erTelemarketing: vi.fn(async () => o.tm ?? false),
    laesCache: vi.fn(async () => o.cache ?? { modeller: null, hentet: null }),
    gemCache: vi.fn(async () => {}),
    laesPriser: vi.fn(async () => o.priser ?? PRISER),
  } satisfies ModelDb;
  return db;
}

describe("Models API: sideopdeling", () => {
  it("følger has_more og last_id, sender nøgle og version, og samler alle sider uden dubletter", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (!url.includes("after_id")) return svar(200, { data: [raa(API[0]!), raa(API[1]!)], has_more: true, last_id: "claude-opus-5-6" });
      return svar(200, { data: [raa(API[1]!), raa(API[2]!)], has_more: false, last_id: "claude-haiku-5-5" });
    });
    const m = await hentClaudeModeller({ fetch, apiKey: "test-noegle" });
    expect(m.map((x) => x.id)).toEqual(["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"]);
    expect(m[0]).toEqual(API[0]); // kun id, display_name, max_input_tokens og max_tokens
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "https://api.anthropic.com/v1/models?limit=100",
      "https://api.anthropic.com/v1/models?limit=100&after_id=claude-opus-5-6",
    ]);
    const init = (fetch.mock.calls[0] as unknown as [string, { method: string; headers: Record<string, string> }])[1];
    expect(init).toEqual({ method: "GET", headers: { "x-api-key": "test-noegle", "anthropic-version": "2023-06-01" } });
    expect(fetch.mock.calls.every((c) => !String(c[0]).includes("/v1/messages"))).toBe(true);
  });
  it("stopper, selv om API'et bliver ved med at sige has_more", async () => {
    let n = 0;
    const m = await hentAlleModelSider(async () => ({ data: [{ id: `m${++n}`, display_name: `M ${n}` }], has_more: true, last_id: `m${n}` }));
    expect(m).toHaveLength(20);
  });
});

describe("modelgrupper", () => {
  it("klar til brug har pris og findes i API'et; resten af API'et mangler pris – uden gættet eller lånt pris", () => {
    const g = modelGrupper(PRISER, API);
    expect(g.klar.map((v) => v.tekst)).toEqual([
      "Claude Haiku 5.5 – billigst · 0,10 / 0,50 USD pr. mio. tokens",
      "Claude Sonnet 5.6 – grundigst · 2 / 10 USD pr. mio. tokens",
    ]);
    expect(g.manglerPris).toEqual([{ id: "claude-opus-5-6", navn: "Claude Opus 5.6", max_input_tokens: 1_000_000, max_tokens: 128_000 }]);
    expect(JSON.stringify(g.manglerPris)).not.toMatch(/usd|pris/i);
    expect(agentModelStatus(g, "claude-opus-5-6")).toBe("mangler_pris");
    expect(agentModelStatus(g, "claude-sonnet-5-6")).toBe("ok");
  });
  it("en udgået model: gemt på agenten, men ikke længere i API'et", () => {
    const g = modelGrupper(PRISER, [API[1]!, API[2]!]);
    expect(g.klar.map((v) => v.id)).toEqual(["claude-haiku-5-5"]);
    expect(g.udgaaede.map((v) => v.id)).toEqual(["claude-sonnet-5-6"]);
    expect(agentModelStatus(g, "claude-sonnet-5-6")).toBe("udgaaet");
    expect(MODEL_STATUS_TEKST[agentModelStatus(g, "claude-sonnet-5-6") as "udgaaet"]).toBe("Modellen findes ikke længere. Vælg en ny.");
    expect(agentModelStatus(g, "helt-ukendt")).toBe("udgaaet");
    expect(modelOverskriftFra(g, "claude-sonnet-5-6")).toBe("Sonnet 5.6");
    expect(modelOverskriftFra(g, "helt-ukendt")).toBe("Ukendt model");
  });
  it("uden API-liste vises modellerne med pris som før, og intet er udgået", () => {
    const g = modelGrupper(PRISER, null);
    expect(g).toMatchObject({ kendt: false, manglerPris: [], udgaaede: [] });
    expect(g.klar.map((v) => v.id)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-6"]);
    expect(agentModelStatus(g, "claude-sonnet-5-6")).toBe("ok");
    expect(agentModelStatus(g, "claude-opus-5-6")).toBe("ukendt");
  });
  it("pris kan kun gemmes på en model fra API'et eller en, der allerede har pris", () => {
    const g = modelGrupper(PRISER, [API[1]!, API[2]!]);
    expect(["claude-opus-5-6", "claude-haiku-5-5", "claude-sonnet-5-6"].map((m) => maaFaaPris(g, m))).toEqual([true, true, true]);
    expect(maaFaaPris(g, "opfundet-model")).toBe(false);
  });
  it("alle priser kræves og skal være over 0; tokengrænsen er valgfri", () => {
    const ok = { input_usd: 5, output_usd: 25, cache_read_usd: 0.5, cache_write_usd: 6.25, soegning_usd: 0.01, max_prompt_tokens: null };
    expect(prisFejl(ok)).toBeNull();
    expect(prisFejl({ ...ok, max_prompt_tokens: 200000 })).toBeNull();
    for (const k of ["input_usd", "output_usd", "cache_read_usd", "cache_write_usd", "soegning_usd"] as const) {
      expect(prisFejl({ ...ok, [k]: 0 })).toMatch(/over 0/);
      expect(prisFejl({ ...ok, [k]: null })).toMatch(/over 0/);
      expect(prisFejl({ ...ok, [k]: -1 })).toMatch(/over 0/);
    }
    expect(prisFejl({ ...ok, max_prompt_tokens: 0 })).toMatch(/Tokengrænsen/);
    expect(prisFejl({ ...ok, max_prompt_tokens: 1.5 })).toMatch(/Tokengrænsen/);
    expect([laesTal("0,01"), laesTal("2"), laesTal(" 6.25 "), laesTal(""), laesTal("abc"), laesTal("-1")]).toEqual([0.01, 2, 6.25, null, null, null]);
  });
});

describe("modeloversigt på serveren", () => {
  beforeEach(() => nulstilModelPause());
  afterEach(() => vi.restoreAllMocks());
  const okFetch = () => vi.fn(async () => svar(200, { data: API.map(raa), has_more: false, last_id: "claude-haiku-5-5" }));

  it("sælger og telemarketing afvises, før noget læses eller hentes", async () => {
    for (const hvem of [{ admin: false }, { admin: false, tm: true }, { admin: true, tm: true }]) {
      const db = mockDb(hvem);
      const fetch = okFetch();
      for (const hent of ["auto", "tving", "aldrig"] as const) {
        await expect(modeloversigt({ db, fetch, apiKey: "test-noegle", nu: NU }, hent)).rejects.toThrow("Ingen adgang");
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(db.laesPriser).not.toHaveBeenCalled();
      expect(db.laesCache).not.toHaveBeenCalled();
      expect(db.gemCache).not.toHaveBeenCalled();
    }
  });
  it("henter og gemmer listen, når der ikke er en gemt", async () => {
    const db = mockDb();
    const fetch = okFetch();
    const o = await modeloversigt({ db, fetch, apiKey: "test-noegle", nu: NU }, "auto");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.gemCache).toHaveBeenCalledWith(API, NU.toISOString());
    expect(o).toMatchObject({ kendt: true, besked: null, hentet: NU.toISOString() });
    expect(o.manglerPris.map((m) => m.id)).toEqual(["claude-opus-5-6"]);
  });
  it("den gemte liste bruges i højst 24 timer; knappen henter altid en ny", async () => {
    const frisk = mockDb({ cache: { modeller: [API[0]!], hentet: "2026-12-27T20:00:01Z" } });
    const fetch = okFetch();
    const o = await modeloversigt({ db: frisk, fetch, apiKey: "test-noegle", nu: NU }, "auto");
    expect(fetch).not.toHaveBeenCalled();
    expect(o.klar.map((v) => v.id)).toEqual(["claude-sonnet-5-6"]);
    await modeloversigt({ db: frisk, fetch, apiKey: "test-noegle", nu: NU }, "tving");
    expect(fetch).toHaveBeenCalledTimes(1);

    const gammel = mockDb({ cache: { modeller: [API[0]!], hentet: "2026-12-27T20:00:00Z" } });
    const fetch2 = okFetch();
    await modeloversigt({ db: gammel, fetch: fetch2, apiKey: "test-noegle", nu: NU }, "auto");
    expect(fetch2).toHaveBeenCalledTimes(1);
    // Ved gem bruges kun det gemte: en for gammel liste giver "ikke kendt", ikke et kald.
    const o3 = await modeloversigt({ db: gammel, fetch: fetch2, apiKey: "test-noegle", nu: NU }, "aldrig");
    expect(fetch2).toHaveBeenCalledTimes(1);
    expect(o3.kendt).toBe(false);
  });
  it("API-fejl: afvist nøgle, nedbrud og manglende nøgle giver modellerne med pris og en kort besked – uden nøglen i teksten", async () => {
    const tilfaelde: [ReturnType<typeof vi.fn>, string | undefined, RegExp][] = [
      [vi.fn(async () => svar(401, { error: { message: "invalid x-api-key hemmelig-noegle" } })), "hemmelig-noegle", /API-nøglen blev afvist/],
      [vi.fn(async () => svar(500)), "hemmelig-noegle", /kunne ikke nås/],
      [vi.fn(async () => { throw new Error("netværk nede hemmelig-noegle"); }), "hemmelig-noegle", /kunne ikke nås/],
      [vi.fn(async () => svar(200, { uventet: true })), "hemmelig-noegle", /kunne ikke nås/],
      [vi.fn(async () => svar(200, {})), undefined, /ingen API-nøgle/],
    ];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const log2 = vi.spyOn(console, "log").mockImplementation(() => {});
    for (const [fetch, apiKey, forventet] of tilfaelde) {
      nulstilModelPause();
      const db = mockDb();
      const o = await modeloversigt({ db, fetch: fetch as never, apiKey, nu: NU }, "tving");
      expect(o.besked).toMatch(forventet);
      expect(o.besked).not.toContain("hemmelig-noegle");
      expect(o).toMatchObject({ kendt: false, manglerPris: [], udgaaede: [] });
      expect(o.klar.map((v) => v.id)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-6"]);
      expect(db.gemCache).not.toHaveBeenCalled();
      expect(JSON.stringify(o)).not.toContain("hemmelig-noegle");
    }
    expect(log).not.toHaveBeenCalled();
    expect(log2).not.toHaveBeenCalled();
  });
  it("efter en fejl prøves der ikke igen ved hver sidevisning, men knappen virker", async () => {
    const db = mockDb();
    const fetch = vi.fn(async () => svar(500));
    await modeloversigt({ db, fetch, apiKey: "k", nu: NU }, "auto");
    const o = await modeloversigt({ db, fetch, apiKey: "k", nu: new Date(NU.getTime() + 60_000) }, "auto");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(o.besked).toMatch(/kunne ikke opdateres/);
    await modeloversigt({ db, fetch, apiKey: "k", nu: new Date(NU.getTime() + 61_000) }, "tving");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("en frisk gemt liste beholdes, når knappen fejler", async () => {
    const db = mockDb({ cache: { modeller: API, hentet: "2026-12-28T10:00:00Z" } });
    const o = await modeloversigt({ db, fetch: vi.fn(async () => svar(503)), apiKey: "k", nu: NU }, "tving");
    expect(o.kendt).toBe(true);
    expect(o.besked).toMatch(/kunne ikke nås/);
  });
});
