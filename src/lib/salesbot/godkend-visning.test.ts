import { describe, expect, it } from "vitest";
import { filtrerKort, fornavn, holdKort, klarKort, laesGodkendSoeg, naesteSoegningTekst, slagsIListen, soegelinje, synligeMaerker, tidspunktOverskrift, tidspunktStart, type Uklar } from "./godkend-visning";
import { tidspunktTekst, TJEK_PLAN_TEKST } from "./signaler";
import type { OplagtEmne } from "./oplagte";
import type { KundePaaVej } from "./kunder";
import { bygOverblik, laesOverblikSoeg, type PlanLinje } from "./overblik";

const emne = (p: string, o: Partial<OplagtEmne> = {}): OplagtEmne => ({
  p, cvr: "12345678", navn: `Emne ${p}`, adresse: null, postnr: null, by: "Aarhus", distrikt_id: "d1", distrikt_navn: "Midt", saelger_id: "s1", saelger_navn: "Mads Lund", saelger_aktiv: true,
  ansatte_tekst: "50-99 ansatte", klasse: "A", forventet: null, grund: "Flytter", kilde_url: null, kilde_dato: "2026-12-01", nyeste: "2026-12-20", maerker: [], advarsler: [],
  reklame: "nej", ringeliste: null, signal_ids: [], tidligere_kunde: false, seneste_koeb: null, kontrol: "ok", ...o,
});
const kunde = (id: string, tidspunkt: string | null): KundePaaVej => ({ signal_id: id, navn: `Kunde ${id}`, tekst: "Flytter", tidspunkt, kilde_url: null, kilde_dato: null, maerker: [], konti: [], foreslaaet: "k", besked: "", fundet_at: "2026-12-29T04:00:00Z", kontrol: "ok", lokal: null });
const uklar = (id: string): Uklar => ({ id, navn: `Uklar ${id}`, by: null, tekst: "Bygger", kilde_url: null, kilde_dato: null, oprettet_at: "2026-12-28T04:00:00Z", forslag: [] });

describe("Godkend emner – visning", () => {
  it("finder begyndelsen af alle de tidspunkter, listen kan vise", () => {
    for (const [s, start] of [
      [{ haendelse_dato: "2027-02-12", data: null }, "2027-02-12"], [{ haendelse_dato: null, data: { periode: "2027-02" } }, "2027-02-01"],
      [{ haendelse_dato: null, data: { periode: "2027-K3" } }, "2027-07-01"], [{ haendelse_dato: null, data: { periode: "2027-H2" } }, "2027-07-01"],
      [{ haendelse_dato: null, data: { periode: "2028" } }, "2028-01-01"],
    ] as const) expect(tidspunktStart(tidspunktTekst(s))).toBe(start);
    expect(tidspunktStart(null)).toBeNull();
    expect(tidspunktStart("snart")).toBeNull();
    expect(tidspunktOverskrift("februar 2027")).toBe("Februar 2027");
    expect(tidspunktOverskrift("1. halvår 2027")).toBe("1. halvår 2027");
    expect(tidspunktOverskrift(null)).toBe("Ukendt tidspunkt");
  });
  it("Klar til dig samler de tre slags: det, der sker først, øverst og ukendt tidspunkt sidst", () => {
    const kort = klarKort({ a: [emne("1", { forventet: "2. halvår 2027" }), emne("2"), emne("3", { forventet: "marts 2027" })], kunder: [kunde("a", "februar 2027")], uklare: [uklar("x")] });
    expect(kort.map((k) => k.noegle)).toEqual(["k:a", "e:3", "e:1", "u:x", "e:2"]);
    expect(slagsIListen(kort)).toEqual(["oplagte", "kunder", "afklares"]);
    expect(slagsIListen(klarKort({ a: [emne("1")], kunder: [], uklare: [] }))).toEqual(["oplagte"]);
  });
  it("filtrerer på slags og distrikt og fortæller, hvad distriktsfilteret gemmer", () => {
    const kort = klarKort({ a: [emne("1"), emne("2", { distrikt_id: "d2" })], kunder: [kunde("a", null)], uklare: [uklar("x")] });
    expect(filtrerKort(kort, "kunder", null).vist.map((k) => k.noegle)).toEqual(["k:a"]);
    expect(filtrerKort(kort, null, "d2")).toMatchObject({ vist: [{ noegle: "e:2" }], skjult: 2 });
    expect(filtrerKort(kort, "oplagte", "d1")).toMatchObject({ vist: [{ noegle: "e:1" }], skjult: 0 });
  });
  it("Hold øje viser de nyeste først", () => {
    expect(holdKort([emne("1", { nyeste: "2026-12-01" }), emne("2", { nyeste: "2026-12-20" })]).map((k) => k.noegle)).toEqual(["e:2", "e:1"]);
  });
  it("gamle links lander det rigtige sted", () => {
    expect(laesGodkendSoeg({ fane: "naesten" })).toEqual({ fane: "hold-oeje" });
    expect(laesGodkendSoeg({ fane: "kunder" })).toEqual({ vis: "kunder" });
    expect(laesGodkendSoeg({ fane: "senere", distrikt: "d1", vis: "kunder" })).toEqual({ fane: "senere", distrikt: "d1" });
    expect(laesGodkendSoeg({ fane: "oplagte", vis: "ukendt" })).toEqual({});
  });
  it("skriver søgelinjen i dansk tid og nævner fejlede dele kort", () => {
    const k = { type: "nat" as const, tidspunkt: "2026-12-29T04:22:00Z", taelling: { fund: 5 } as never, distrikter: [{ tilstand: "fejl" }, { tilstand: "fejl" }, { tilstand: "fund" }] as never };
    expect(soegelinje(k, new Date("2026-12-29T10:00:00Z"))).toEqual({ tekst: "Søgt i nat kl. 05.22", fund: 5, fejl: "2 områder prøves igen" });
    expect(soegelinje({ ...k, type: "manuel" as const, distrikter: [] as never }, new Date("2026-12-30T10:00:00Z"))).toEqual({ tekst: "Søgt 29. december kl. 05.22", fund: 5, fejl: null });
    expect(soegelinje(null, new Date())).toBeNull();
  });
  it("lover kun en søgning i nat, når i morgen er en hverdag", () => {
    expect(naesteSoegningTekst(new Date("2026-12-29T12:00:00Z"))).toBe("i nat kl. 5");
    expect(naesteSoegningTekst(new Date("2027-01-01T12:00:00Z"))).toBe("natten til mandag kl. 5");
    expect(naesteSoegningTekst(new Date("2027-01-03T12:00:00Z"))).toBe("i nat kl. 5");
  });
  it("holder de vigtige mærker synlige og bruger fornavnet på knappen", () => {
    expect(synligeMaerker(emne("1", { reklame: "ja", ringeliste: "Liste Nord", maerker: [TJEK_PLAN_TEKST, "Butik"], kilde_dato: null })))
      .toEqual({ synlige: ["Reklamebeskyttet", "Hos bureauet: Liste Nord", TJEK_PLAN_TEKST, "Kilden har ingen dato"], oevrige: ["Butik"] });
    expect(synligeMaerker(emne("1"))).toEqual({ synlige: [], oevrige: [] });
    expect(fornavn("Mads Lund Jensen")).toBe("Mads");
    expect(fornavn(null)).toBe("");
  });
});

describe("Overblik: kun til at se", () => {
  const linje = (o: Partial<PlanLinje> & Pick<PlanLinje, "noegle" | "slags" | "navn">): PlanLinje => ({ grund: "Flytter", tidspunkt: null, modtager_navn: null, venter: null, p: null, signal_id: null, company_id: null, distrikt_navn: null, ...o });
  const plan: PlanLinje[] = [
    linje({ noegle: "emne|1|x", slags: "emne", navn: "Emne 1", tidspunkt: "juni 2027", modtager_navn: "Mads Lund", p: "1", distrikt_navn: "Midt" }),
    linje({ noegle: "emne|2|x", slags: "emne", navn: "Emne 2", venter: "Distriktet Midt har ingen aktiv sælger", p: "2" }),
    linje({ noegle: "kunde|k1", slags: "kunde", navn: "Kunde k1", tidspunkt: "februar 2027", modtager_navn: "Anders Mohr", signal_id: "k1", company_id: "c1" }),
    linje({ noegle: "besked|k1|m", slags: "besked", navn: "Kunde k1", tidspunkt: "februar 2027", modtager_navn: "Mads Lund", signal_id: "k1", company_id: "c1" }),
  ];
  const grund = {
    a: [emne("1"), emne("2"), emne("3", { kontrol: "mangler" })], b: [emne("4", { klasse: "B" })], senere: [emne("5", { klasse: "senere", forventet: "januar 2028" })],
    kunder: [kunde("k1", "februar 2027"), { ...kunde("k2", null), kontrol: "usikker" as const }], uklare: [uklar("u1")], plan,
  };

  it("slukket kontakt: det, der ville være sendt, til hvem – og det, der er lagt til side, med årsagen", () => {
    const o = bygOverblik({ ...grund, direkte: false, afleveringer: [] });
    expect(o.sendt.map((p) => [p.slags, p.navn, p.status])).toEqual([
      ["Opgave om kunde", "Kunde k1", "Ville være sendt til Anders Mohr"], ["Besked til lokal sælger", "Kunde k1", "Ville være sendt til Mads Lund"], ["Oplagt emne", "Emne 1", "Ville være sendt til Mads Lund"],
    ]);
    expect(o.tilSide.map((p) => [p.navn, p.status])).toEqual([
      ["Emne 2", "Lagt til side: Distriktet Midt har ingen aktiv sælger. Prøves igen hver nat."],
      ["Emne 3", "Venter på kontrol mod kilden – tjekkes næste nat"],
      ["Kunde k2", "Lagt til side: kontrollen mod kilden var ikke sikker"],
      ["Uklar u1", "Lagt til side: virksomheden kunne ikke findes efter tre nætter."],
    ]);
    expect([o.senere.map((p) => [p.navn, p.tidspunkt]), o.hold.map((p) => p.navn)]).toEqual([[["Emne 5", "januar 2028"]], ["Emne 4"]]);
    // Nødbremsen: en besked kan ikke fjernes for sig; fjernes kunden, forsvinder begge.
    expect(o.sendt.map((p) => p.fjern)).toEqual([{ signal_id: "k1" }, null, { p: "1" }]);
    expect(o.tilSide.at(-1)?.fjern).toEqual({ uklar_id: "u1" });
  });

  it("tændt kontakt: det afleverede står med modtager og dato og kan ikke fjernes; resten sendes ved næste kørsel", () => {
    const o = bygOverblik({ ...grund, direkte: true, afleveringer: [{ id: "a1", noegle: "emne|1|x", slags: "emne", tilstand: "afleveret", navn: "Emne 1", modtager_navn: "Mads Lund", grund: "Flytter", forklaring: null, tidspunkt: "juni 2027", company_id: "c9", opdateret_at: "2026-12-30T06:05:00Z" }] });
    expect(o.sendt.map((p) => [p.navn, p.status, p.fjern])).toEqual([
      ["Kunde k1", "Sendes til Anders Mohr ved næste kørsel", { signal_id: "k1" }], ["Kunde k1", "Sendes til Mads Lund ved næste kørsel", null], ["Emne 1", "Afleveret til Mads Lund 30. december", null],
    ]);
  });

  it("gamle links virker: ?fane=naesten åbner Hold øje, og ukendte valg åbner den første fane", () => {
    expect([laesOverblikSoeg({ fane: "naesten" }), laesOverblikSoeg({ fane: "til-side" }), laesOverblikSoeg({ fane: "kunder", vis: "kunder" }), laesOverblikSoeg({})]).toEqual([{ fane: "hold-oeje" }, { fane: "til-side" }, {}, {}]);
  });
});
