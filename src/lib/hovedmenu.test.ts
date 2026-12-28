import { describe, expect, it } from "vitest";
import {
  AFTALER_FANER, FLYTTEDE_SIDER, SALGSMULIGHEDER_FANER, hovedmenu, maskinerSaelger, menuAktiv,
  soegningMedFane, statistikFaner, valgtFane,
} from "./hovedmenu";
import { startPerioder } from "./aftale-forlaengelse";

const stier = (role: string, ekstra = { visPotentiale: false, visTe: false }) => hovedmenu({ role, ...ekstra }).map((p) => p.to);

describe("sælgernes hovedmenu", () => {
  it("har syv punkter i den aftalte rækkefølge", () => {
    expect(stier("saelger")).toEqual([
      "/dashboard", "/virksomheder", "/aftaler", "/salgsmuligheder", "/tilbud", "/kontaktlister", "/min-portefoelje",
    ]);
    expect(stier("admin")).toEqual(stier("saelger"));
  });
  it("viser ikke Kontaktlister for salgssupport", () => {
    expect(stier("salgssupport")).toEqual([
      "/dashboard", "/virksomheder", "/aftaler", "/salgsmuligheder", "/tilbud", "/min-portefoelje",
    ]);
  });
  it("har ikke længere Maskiner & Service, Konkurrenter eller forlængelser som egne punkter", () => {
    for (const role of ["admin", "saelger", "salgssupport"]) {
      for (const gammel of Object.keys(FLYTTEDE_SIDER)) expect(stier(role)).not.toContain(gammel);
    }
  });
  it("lægger Afdelingspotentiale og Te-sortiment efter punkt 7, kun for dem der ser dem", () => {
    expect(stier("saelger", { visPotentiale: true, visTe: true }).slice(7)).toEqual(["/afdelingspotentiale", "/te-sortiment"]);
    expect(stier("saelger", { visPotentiale: false, visTe: true }).slice(7)).toEqual(["/te-sortiment"]);
    expect(stier("saelger")).toHaveLength(7);
  });
});

describe("markering af menupunkt", () => {
  const aktive = (sti: string) => stier("admin", { visPotentiale: true, visTe: true }).filter((to) => menuAktiv(sti, to));
  it.each([
    ["/dashboard", "/dashboard"],
    ["/virksomheder/abc", "/virksomheder"],
    ["/aftaler", "/aftaler"],
    ["/aftaler/123", "/aftaler"],
    ["/aftaler/kp2/45", "/aftaler"],
    ["/forlaengelser", "/aftaler"],
    ["/salgsmuligheder", "/salgsmuligheder"],
    ["/konkurrenter", "/salgsmuligheder"],
    ["/tilbud/ny", "/tilbud"],
    ["/kontaktlister/abc", "/kontaktlister"],
    ["/min-portefoelje", "/min-portefoelje"],
    ["/maskiner-service", "/min-portefoelje"],
    ["/te-sortiment", "/te-sortiment"],
  ])("%s markerer kun %s", (sti, punkt) => {
    expect(aktive(sti)).toEqual([punkt]);
  });
  it("markerer ikke et punkt, hvis adresse blot begynder ens", () => {
    expect(menuAktiv("/tilbudskatalog", "/tilbud")).toBe(false);
    expect(aktive("/admin/import")).toEqual([]);
  });
});

describe("viderestilling fra gamle adresser", () => {
  it("peger på den rigtige side og fane", () => {
    expect(FLYTTEDE_SIDER["/maskiner-service"]).toEqual({ to: "/min-portefoelje", fane: "maskiner" });
    expect(FLYTTEDE_SIDER["/konkurrenter"]).toEqual({ to: "/salgsmuligheder", fane: "konkurrenter" });
    expect(FLYTTEDE_SIDER["/forlaengelser"]).toEqual({ to: "/aftaler", fane: "forlaenges" });
  });
  it("bevarer søgeparametre og sætter fanen", () => {
    expect(soegningMedFane({ perioder: "0-90,91-180" }, "forlaenges")).toEqual({ perioder: "0-90,91-180", fane: "forlaenges" });
    expect(soegningMedFane({}, "maskiner")).toEqual({ fane: "maskiner" });
    expect(soegningMedFane({ fane: "andet", q: "kaffe", side: 2 }, "konkurrenter")).toEqual({ q: "kaffe", side: "2", fane: "konkurrenter" });
  });
});

describe("faner pr. rolle", () => {
  const v = (o: Parameters<typeof statistikFaner>[0]) => statistikFaner(o).map((f) => f.value);
  it("sælger: Maskiner & Service ligger lige efter Kunder i fald", () => {
    expect(v({ role: "saelger", seSom: false, visMaalepunkter: true, visAnalyse: false })).toEqual([
      "maalepunkter", "portefoelje", "fald", "maskiner", "bonus",
    ]);
  });
  it("admin ser alle faner; under Se som forsvinder Salgskort og Afregning", () => {
    expect(v({ role: "admin", seSom: false, visMaalepunkter: true, visAnalyse: true })).toEqual([
      "maalepunkter", "portefoelje", "fald", "maskiner", "analyse", "bonus", "salgskort", "afregning",
    ]);
    expect(v({ role: "admin", seSom: true, visMaalepunkter: true, visAnalyse: false })).toEqual([
      "maalepunkter", "portefoelje", "fald", "maskiner", "bonus",
    ]);
  });
  it("salgssupport ser hverken Maskiner & Service eller Bonus", () => {
    expect(v({ role: "salgssupport", seSom: false, visMaalepunkter: true, visAnalyse: true })).toEqual([
      "maalepunkter", "portefoelje", "fald",
    ]);
  });
  it("Maskiner & Service følger sidens sælgervalg for admin og den viste bruger for andre", () => {
    expect(maskinerSaelger({ admin: true, sideSaelger: "all", egenId: "mig" })).toEqual({ saelgerId: null, alle: true });
    expect(maskinerSaelger({ admin: true, sideSaelger: "jes", egenId: "mig" })).toEqual({ saelgerId: "jes", alle: false });
    expect(maskinerSaelger({ admin: false, sideSaelger: "all", egenId: "jes" })).toEqual({ saelgerId: "jes", alle: false });
    expect(maskinerSaelger({ admin: false, sideSaelger: "en-anden", egenId: "jes" })).toEqual({ saelgerId: "jes", alle: false });
  });
  it("Salgsmuligheder og Aftaler åbner standardfanen ved manglende eller ukendt fane", () => {
    expect(valgtFane(SALGSMULIGHEDER_FANER, undefined)).toBe("muligheder");
    expect(valgtFane(SALGSMULIGHEDER_FANER, "konkurrenter")).toBe("konkurrenter");
    expect(valgtFane(SALGSMULIGHEDER_FANER, "ukendt")).toBe("muligheder");
    expect(valgtFane(AFTALER_FANER, undefined)).toBe("aftaler");
    expect(valgtFane(AFTALER_FANER, "forlaenges")).toBe("forlaenges");
  });
});

describe("startfiltre på Skal forlænges", () => {
  it("læser forsidens link og ignorerer ukendte perioder", () => {
    expect(startPerioder("0-90,91-180")).toEqual(["0-90", "91-180"]);
    expect(startPerioder("udloebet,xyz")).toEqual(["udloebet"]);
    expect(startPerioder(undefined)).toEqual([]);
  });
});
