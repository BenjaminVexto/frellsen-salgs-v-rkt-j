import { describe, expect, it } from "vitest";
import {
  beloebTekst, hilsen, hvorforTekst, koebenhavnDato, kortNavn, kortTilstand, maskinerTilKlar, overskrift, planlaegUgensFem, spoergOmTekst, tilbageIKoe, udloebIOrd, ugeNummer, ugeStart,
  stadigAaben, teamSaelgere, udbudskunder, ugedag, ugensKandidater, ugensMaskiner, type UfRaekke,
} from "./ugens-fem";
import { bygForlaengelse, sorterKunder, type ForlaengelseKunde, type ForlaengelseValg, type RaaMaskine } from "./aftale-forlaengelse";

const MAN = "2026-12-28"; // mandag i uge 53
const KOE = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];

let nr = 0;
const r = (companyId: string, o: Partial<UfRaekke> = {}): UfRaekke => ({
  id: `r${++nr}`, companyId, ugeStart: MAN, runde: 1, position: 1, klaretDato: null, klaretType: null, opfoelgningDato: null, ...o,
});
/** Anvender planen på rækkerne, som databasen ville gøre. */
function anvend(raekker: UfRaekke[], u: ReturnType<typeof planlaegUgensFem>): UfRaekke[] {
  const ud = raekker.filter((x) => !u.plan.slet.includes(x.id)).map((x) => {
    const f = u.plan.flyt.find((y) => y.id === x.id);
    return f ? { ...x, ugeStart: f.uge_start, runde: f.runde, position: f.position } : x;
  });
  for (const i of u.plan.indsaet) ud.push(r(i.company_id, { ugeStart: i.uge_start, runde: i.runde, position: i.position }));
  return ud;
}
const klar = (x: UfRaekke, dato: string, type: "talt" | "booket" = "talt", opf: string | null = null): UfRaekke => ({ ...x, klaretDato: dato, klaretType: type, opfoelgningDato: opf });
const kunder = (u: { kopper: UfRaekke[] }) => u.kopper.map((k) => k.companyId);

describe("uge i Europe/Copenhagen", () => {
  it("dato følger dansk tid ved midnat, sommer og vinter", () => {
    expect(koebenhavnDato(new Date("2026-12-27T22:59:59Z"))).toBe("2026-12-27");
    expect(koebenhavnDato(new Date("2026-12-27T23:00:00Z"))).toBe("2026-12-28"); // 00:00 dansk vintertid
    expect(koebenhavnDato(new Date("2026-06-28T22:00:00Z"))).toBe("2026-06-29"); // 00:00 dansk sommertid
  });
  it("ugen starter mandag, også søndag aften", () => {
    expect(ugeStart("2026-12-28")).toBe("2026-12-28");
    expect(ugeStart("2027-01-03")).toBe("2026-12-28");
    expect(ugeStart("2027-01-04")).toBe("2027-01-04");
    expect(ugedag("2027-01-03")).toBe("søndag");
  });
  it("årsskift: uge 53 i 2026 efterfølges af uge 1 i 2027", () => {
    expect(ugeNummer("2026-12-27")).toBe(52);
    expect(ugeNummer("2026-12-28")).toBe(53);
    expect(ugeNummer("2027-01-01")).toBe(53);
    expect(ugeNummer("2027-01-03")).toBe(53);
    expect(ugeNummer("2027-01-04")).toBe(1);
    expect(ugeNummer("2025-12-29")).toBe(1); // uge 1 i 2026 begynder i december 2025
    expect(hilsen("Jes", "2026-12-28")).toBe("Goddag, Jes. Det er mandag i uge 53.");
    expect(hilsen(null, "2027-01-05")).toBe("Goddag. Det er tirsdag i uge 1.");
  });
});

describe("udvælgelse", () => {
  it("vælger de fem første i køen i rækkefølge", () => {
    const u = planlaegUgensFem({ raekker: [], koe: KOE, today: MAN });
    expect(kunder(u)).toEqual(["a", "b", "c", "d", "e"]);
    expect(u.kopper.map((k) => k.position)).toEqual([1, 2, 3, 4, 5]);
    expect(u.runde).toBe(1);
    expect(u.koe.slice(0, 5)).toEqual(["f", "g", "h", "i", "j"]);
  });
  it("er stabil: samme udvalg igen giver en tom plan, også når køens rækkefølge ændres", () => {
    const rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    const u = planlaegUgensFem({ raekker: rk, koe: [...KOE].reverse(), today: "2026-12-30" });
    expect(u.plan).toEqual({ slet: [], flyt: [], indsaet: [] });
    expect(kunder(u)).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("færre end fem i køen: viser dem, der er, og fylder op, når der kommer flere", () => {
    const rk = anvend([], planlaegUgensFem({ raekker: [], koe: ["a", "b", "c"], today: MAN }));
    expect(rk).toHaveLength(3);
    const u = planlaegUgensFem({ raekker: rk, koe: ["x", "a", "b", "c"], today: MAN });
    expect(kunder(u)).toEqual(["a", "b", "c", "x"]);
  });
  it("tom kø: ingen kopper og ingen plan", () => {
    const u = planlaegUgensFem({ raekker: [], koe: [], today: MAN });
    expect(u.kopper).toEqual([]);
    expect(u.plan.indsaet).toEqual([]);
  });
  it("en åben kunde, der falder ud, erstattes af den næste i køen på samme plads", () => {
    const rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    const u = planlaegUgensFem({ raekker: rk, koe: KOE.filter((c) => c !== "b"), today: MAN });
    expect(u.plan.slet).toEqual([rk.find((x) => x.companyId === "b")!.id]);
    expect(u.plan.indsaet).toEqual([{ company_id: "f", uge_start: MAN, runde: 1, position: 2 }]);
    expect(kunder(u)).toEqual(["a", "f", "c", "d", "e"]);
  });
  it("en klaret kunde, der falder ud (fx fornyet), bliver stående som fyldt kop", () => {
    let rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    rk = rk.map((x) => (x.companyId === "b" ? klar(x, MAN) : x));
    const u = planlaegUgensFem({ raekker: rk, koe: KOE.filter((c) => c !== "b"), today: MAN });
    expect(u.plan).toEqual({ slet: [], flyt: [], indsaet: [] });
    expect(kunder(u)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("runder", () => {
  it("ny runde virker ikke, før alle er klaret", () => {
    let rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    rk = rk.map((x, i) => (i < 4 ? klar(x, MAN) : x));
    const u = planlaegUgensFem({ raekker: rk, koe: KOE, today: MAN, nyRunde: true });
    expect(u.runde).toBe(1);
    expect(u.plan.indsaet).toEqual([]);
  });
  it("når alle er klaret, hentes de næste fem – også flere gange samme uge", () => {
    let rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    rk = rk.map((x) => klar(x, MAN));
    const u2 = planlaegUgensFem({ raekker: rk, koe: KOE, today: MAN, nyRunde: true });
    expect(u2.runde).toBe(2);
    expect(kunder(u2)).toEqual(["f", "g", "h", "i", "j"]);
    rk = anvend(rk, u2).map((x) => klar(x, "2026-12-29"));
    const u3 = planlaegUgensFem({ raekker: rk, koe: KOE, today: "2026-12-29", nyRunde: true });
    expect(u3.runde).toBe(3);
    expect(kunder(u3)).toEqual(["k", "l"]);
    // Uden knappen sker der intet, selv om alle er klaret.
    expect(planlaegUgensFem({ raekker: rk, koe: KOE, today: "2026-12-29" }).plan.indsaet).toEqual([]);
  });
});

describe("mandag", () => {
  it("ikke klarede bliver stående, klarede forsvinder, og der fyldes op til fem", () => {
    let rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN }));
    rk = rk.map((x) => (x.companyId === "a" || x.companyId === "c" ? klar(x, "2026-12-30") : x));
    const naeste = "2027-01-04";
    const u = planlaegUgensFem({ raekker: rk, koe: KOE, today: naeste });
    expect(kunder(u)).toEqual(["b", "d", "e", "f", "g"]);
    expect(u.plan.flyt.map((f) => [f.uge_start, f.runde, f.position])).toEqual([[naeste, 1, 1], [naeste, 1, 2], [naeste, 1, 3]]);
    expect(u.kopper.every((k) => !k.klaretDato)).toBe(true);
    // Senere samme uge: uændret.
    expect(planlaegUgensFem({ raekker: anvend(rk, u), koe: KOE, today: "2027-01-06" }).plan).toEqual({ slet: [], flyt: [], indsaet: [] });
  });
  it("åbne kunder fra runde 2 lander i runde 1 i den nye uge", () => {
    let rk = anvend([], planlaegUgensFem({ raekker: [], koe: KOE, today: MAN })).map((x) => klar(x, MAN));
    rk = anvend(rk, planlaegUgensFem({ raekker: rk, koe: KOE, today: MAN, nyRunde: true }));
    const u = planlaegUgensFem({ raekker: rk, koe: KOE, today: "2027-01-04" });
    expect(u.runde).toBe(1);
    expect(kunder(u)).toEqual(["f", "g", "h", "i", "j"]);
  });
});

describe("tilbage i køen", () => {
  it("30 dage efter talt og 7 dage efter opfølgningsdatoen ved booket", () => {
    expect(tilbageIKoe({ klaretDato: "2026-12-01", klaretType: "talt", opfoelgningDato: null })).toBe("2026-12-31");
    expect(tilbageIKoe({ klaretDato: "2026-12-01", klaretType: "booket", opfoelgningDato: "2027-01-15" })).toBe("2027-01-22");
    expect(tilbageIKoe({ klaretDato: null, klaretType: null, opfoelgningDato: null })).toBeNull();
  });
  it("talt: dag 29 er kunden ikke med, dag 30 er den", () => {
    const gl = [klar(r("a", { ugeStart: "2026-11-30" }), "2026-12-01")];
    expect(kunder(planlaegUgensFem({ raekker: gl, koe: KOE, today: "2026-12-30" }))).toEqual(["b", "c", "d", "e", "f"]);
    expect(kunder(planlaegUgensFem({ raekker: gl, koe: KOE, today: "2026-12-31" }))).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("booket: tæller fra opfølgningsdatoen, ikke fra dagen den blev booket", () => {
    const gl = [klar(r("a", { ugeStart: "2026-11-30" }), "2026-12-01", "booket", "2026-12-23")];
    expect(kunder(planlaegUgensFem({ raekker: gl, koe: KOE, today: "2026-12-29" }))).not.toContain("a");
    expect(kunder(planlaegUgensFem({ raekker: gl, koe: KOE, today: "2026-12-30" }))).toContain("a");
  });
  it("den seneste klaring gælder ikke alene: en ældre udløbet karens spærrer ikke", () => {
    const gl = [klar(r("a", { ugeStart: "2026-06-01" }), "2026-06-02")];
    expect(kunder(planlaegUgensFem({ raekker: gl, koe: KOE, today: MAN }))).toContain("a");
  });
});

describe("kandidater fra forlængelseslisten", () => {
  const m = (o: Partial<RaaMaskine>): RaaMaskine => ({
    serienr: `S${++nr}`, binding_ophor: "2026-06-30", machine_type: "Brygger", agreement_type: null, location_id: "l", lok_adresse: null, lok_zip: null, lok_by: "Roskilde",
    lok_saelger: "jes", afdeling_nr: 11, company_id: "k1", company_navn: "Kunde 1", company_by: "Roskilde", company_saelger: "jes", segment_1: "400 [Privat]", segment_2: null,
    status: null, status_binding: null, udstyr_type: "leje_binding", ...o,
  });
  const valg: ForlaengelseValg = { today: MAN, aftaler: [{ id: "h", name: "Hovedaftale", kp1_code: "70", kp2_code: null, valid_to: null, maskiner_folger_hovedaftale: true }], saelgerId: "jes", afdelingNr: null, tilladteAfdelinger: [11] };
  it("kun egne kunder med udløb inden for 90 dage; fornyet, tabt, hovedaftale og andre sælgere er ikke med", () => {
    const res = bygForlaengelse([
      m({ company_id: "udloebet" }),
      m({ company_id: "snart", binding_ophor: "2027-02-01" }),
      m({ company_id: "sent", binding_ophor: "2027-05-01" }),
      m({ company_id: "fornyet", status: "fornyet", status_binding: "2026-06-30" }),
      m({ company_id: "tabt", status: "tabt" }),
      m({ company_id: "hovedaftale", segment_1: "70 [FUS]" }),
      m({ company_id: "anden", lok_saelger: "mads" }),
      m({ company_id: "afd21", afdeling_nr: 21 }),
      m({ company_id: "blandet", binding_ophor: "2026-01-01", udstyr_type: "kunde_ejet" }),
      m({ company_id: "blandet", binding_ophor: "2027-06-01" }),
    ], valg);
    const k = ugensKandidater(res.kunder);
    expect(k.map((x) => x.companyId).sort()).toEqual(["blandet", "snart", "udloebet"]);
    const blandet = k.find((x) => x.companyId === "blandet")!;
    expect(ugensMaskiner(blandet).map((x) => x.type)).toEqual(["service"]); // maskinen om 5 måneder er ikke med
  });
  it("højeste omsætning først", () => {
    const res = bygForlaengelse([m({ company_id: "lille" }), m({ company_id: "stor" }), m({ company_id: "mellem" })], valg);
    const oms: Record<string, number> = { lille: 10, stor: 900, mellem: 50 };
    for (const k of res.kunder) k.omsaetning = oms[k.companyId] ?? 0;
    expect(ugensKandidater(sorterKunder(res.kunder)).map((k) => k.companyId)).toEqual(["stor", "mellem", "lille"]);
  });
});

describe("tekstskabeloner", () => {
  const kop = (omsaetning: number, tidligste = "2026-06-30", klaret = false) => ({ omsaetning, tidligste, klaret });
  it("beløb: mio. med én decimal, ellers hele tusinder", () => {
    expect(beloebTekst(2_000_000)).toBe("2,0 mio. kr.");
    expect(beloebTekst(1_949_000)).toBe("1,9 mio. kr.");
    expect(beloebTekst(877_400)).toBe("877.000 kr.");
    expect(beloebTekst(640)).toBe("640 kr.");
  });
  it("runde 1, alle udløbet", () => {
    expect(overskrift({ runde: 1, kopper: [kop(400_000), kop(400_000), kop(400_000), kop(400_000), kop(400_000)], today: MAN, flereIKoe: true }))
      .toBe("Fem kunder køber for 2,0 mio. kr. om året uden binding. Ring til dem i denne uge.");
  });
  it("runde 1, én er ikke udløbet endnu", () => {
    expect(overskrift({ runde: 1, kopper: [kop(500_000), kop(377_000, "2027-02-01")], today: MAN, flereIKoe: false }))
      .toBe("To kunder køber for 877.000 kr. om året, og aftalen skal forlænges. Ring til dem i denne uge.");
  });
  it("passer ved 1-4 kunder", () => {
    expect(overskrift({ runde: 1, kopper: [kop(120_000)], today: MAN, flereIKoe: false })).toBe("Én kunde køber for 120.000 kr. om året uden binding. Ring til kunden i denne uge.");
    expect(overskrift({ runde: 1, kopper: [kop(1), kop(1), kop(1), kop(999_997)], today: MAN, flereIKoe: false })).toMatch(/^Fire kunder køber for 1,0 mio\. kr\./);
    expect(overskrift({ runde: 2, kopper: [kop(50_000)], today: MAN, flereIKoe: false })).toBe("Den næste kunde køber for 50.000 kr. om året. Tag den, mens du er i gang.");
  });
  it("senere runder og alle klaret", () => {
    expect(overskrift({ runde: 2, kopper: [kop(200_000), kop(200_000), kop(200_000), kop(200_000), kop(77_000)], today: MAN, flereIKoe: true }))
      .toBe("De næste fem køber for 877.000 kr. om året. Tag dem, mens du er i gang.");
    expect(overskrift({ runde: 1, kopper: [kop(1, "2026-06-30", true), kop(1, "2026-06-30", true), kop(1, "2026-06-30", true), kop(1, "2026-06-30", true), kop(1, "2026-06-30", true)], today: MAN, flereIKoe: true }))
      .toBe("Ugens fem er klaret. Tag en kop kaffe, eller tag fem til.");
    expect(overskrift({ runde: 1, kopper: [kop(1, "2026-06-30", true), kop(1, "2026-06-30", true), kop(1, "2026-06-30", true)], today: MAN, flereIKoe: false })).toBe("Ugens tre er klaret. Tag en kop kaffe.");
    expect(overskrift({ runde: 1, kopper: [], today: MAN, flereIKoe: false })).toBe("Alle dine aftaler er på plads.");
  });
  it("udløb i ord", () => {
    expect(udloebIOrd("2026-08-20", MAN)).toBe("udløb for 4 måneder siden");
    expect(udloebIOrd("2026-12-20", MAN)).toBe("udløb for 8 dage siden");
    expect(udloebIOrd("2027-02-11", MAN)).toBe("udløber om 45 dage");
    expect(udloebIOrd("2024-06-01", MAN)).toBe("udløb for 2 år siden");
  });
  it("hvorfor og spørg om: leje", () => {
    const k = { omsaetning: 412_300, tidligste: "2026-08-20", maskiner: [{ type: "leje" as const }, { type: "leje" as const }, { type: "leje" as const }] };
    expect(hvorforTekst(k, MAN)).toBe("Køber for 412.000 kr. om året og har 3 lejemaskiner. Den første binding udløb for 4 måneder siden.");
    expect(spoergOmTekst(k)).toBe("én samlet aftale for alle 3 maskiner");
    const en = { omsaetning: 90_000, tidligste: "2027-02-11", maskiner: [{ type: "leje" as const }] };
    expect(hvorforTekst(en, MAN)).toBe("Køber for 90.000 kr. om året og har én lejemaskine. Bindingen udløber om 45 dage.");
    expect(spoergOmTekst(en)).toBe("en ny lejeperiode på maskinen");
  });
  it("hvorfor og spørg om: serviceaftale, blandet og uden omsætning", () => {
    const s = { omsaetning: 0, tidligste: "2026-08-20", maskiner: [{ type: "service" as const }] };
    expect(hvorforTekst(s, MAN)).toBe("Har én maskine med serviceaftale. Bindingen udløb for 4 måneder siden.");
    expect(spoergOmTekst(s)).toBe("en ny serviceperiode, og om maskinen skal skiftes ud");
    const b = { omsaetning: 50_000, tidligste: "2026-08-20", maskiner: [{ type: "leje" as const }, { type: "service" as const }] };
    expect(hvorforTekst(b, MAN)).toContain("2 maskiner (1 leje, 1 med serviceaftale)");
    expect(spoergOmTekst(b)).toBe("én samlet aftale for alle 2 maskiner");
  });
  it("kort navn uden selskabsform", () => {
    expect(kortNavn("Alfa Laval Kolding A/S")).toBe("Alfa Laval Kolding");
    expect(kortNavn("Dansk Sundhedssikring A/S")).toBe("Dansk Sundhedssikring");
    expect(kortNavn("FOSS ApS")).toBe("FOSS");
    expect(kortNavn("Et meget langt virksomhedsnavn med mange ord A/S").length).toBeLessThanOrEqual(24);
    expect(kortNavn("A/S")).toBe("A/S");
  });
});

describe("Ugens fem: handlinger og teamoversigt", () => {
  const maskiner = [
    { serienr: "A1", locationId: "l1", binding: "2026-08-20", status: null },
    { serienr: "A2", locationId: "l1", binding: "2027-01-15", status: "afventer_kunde" as const },
  ];
  it("talt sætter resultatet på alle maskiner og husker den tidligere status til Fortryd", () => {
    expect(maskinerTilKlar(maskiner, "talt")).toEqual([
      { serienr: "A1", location_id: "l1", binding_ophor: "2026-08-20", status_foer: null },
      { serienr: "A2", location_id: "l1", binding_ophor: "2027-01-15", status_foer: "afventer_kunde" },
    ]);
  });
  it("booket sætter kun status, hvor der ingen er, og overskriver ikke en eksisterende", () => {
    expect(maskinerTilKlar(maskiner, "booket")).toEqual([{ serienr: "A1", location_id: "l1", binding_ophor: "2026-08-20", status_foer: null }]);
    expect(maskinerTilKlar([maskiner[1]!], "booket")).toEqual([]);
  });
  it("teamoversigten udelader deaktiverede brugere og den interne konto via eksisterende sælgernummer", () => {
    const profiler = [
      { id: "aktiv", is_active: true, salesperson_no: "102" },
      { id: "deaktiveret", is_active: false, salesperson_no: "106" },
      { id: "intern", is_active: true, salesperson_no: "199" },
      { id: "uden-login", is_active: true, salesperson_no: "206" },
      { id: "uden-nummer", is_active: true, salesperson_no: null },
    ];
    expect(teamSaelgere(profiler).map((p) => p.id)).toEqual(["aktiv", "uden-login", "uden-nummer"]);
    expect(teamSaelgere([])).toEqual([]);
  });
});

describe("Ugens fem: kortets tilstand", () => {
  type K = { id: string; klaret: "talt" | "booket" | null };
  const aaben = (id: string): K => ({ id, klaret: null });
  const fyldt = (id: string): K => ({ id, klaret: "talt" });
  it("uden eget valg vælges den første åbne kop", () => {
    expect(kortTilstand([fyldt("a"), aaben("b"), aaben("c")], null)).toEqual({ valgt: aaben("b"), alleKlaret: false });
  });
  it("alle klaret: ingen kop er valgt, og feltet med 'Giv mig fem nye' vises", () => {
    expect(kortTilstand([fyldt("a"), fyldt("b")], null)).toEqual({ valgt: null, alleKlaret: true });
  });
  it("feltet bliver stående, når en fyldt kop vælges for at fortryde", () => {
    expect(kortTilstand([fyldt("a"), fyldt("b")], "a")).toEqual({ valgt: fyldt("a"), alleKlaret: true });
  });
  it("ingen kopper: hverken valg eller felt", () => {
    expect(kortTilstand([], null)).toEqual({ valgt: null, alleKlaret: false });
  });
  it("en dialog lukkes, når kunden er klaret i en anden fane eller ikke længere er blandt kopperne", () => {
    expect(stadigAaben([aaben("a")], aaben("a"))).toEqual(aaben("a"));
    expect(stadigAaben([fyldt("a")], aaben("a"))).toBeNull();
    expect(stadigAaben([aaben("b")], aaben("a"))).toBeNull();
    expect(stadigAaben([aaben("a")], null)).toBeNull();
  });
});

describe("offentlige udbudskunder er ikke med i Ugens fem", () => {
  const kunde = (companyId: string, omsaetning: number): ForlaengelseKunde => ({
    companyId, navn: companyId, by: null, tidligste: "2026-06-30", periode: "udloebet", status: null, omsaetning, maskiner: [],
  });
  const konti = [
    { id: "udbud", customer_segment_3: "40 [Offentlige Udbudskunder]" },
    { id: "aftale", customer_segment_3: "45 [Offentlige aftale kunder]" },
    { id: "firma", customer_segment_3: "25 [Firma Kunder (Almindelige)]" },
    { id: "tom", customer_segment_3: null },
  ];
  const liste = [kunde("udbud", 900), kunde("aftale", 500), kunde("firma", 300), kunde("tom", 100)];
  const koe = () => ugensKandidater(liste, udbudskunder(konti)).map((k) => k.companyId);

  it("KPG3 40 udelades; 45 og 25 er med", () => {
    expect([...udbudskunder(konti)]).toEqual(["udbud"]);
    expect(koe()).toEqual(["aftale", "firma", "tom"]);
  });
  it("udbudskunden vælges ikke til kopperne og står ikke i køen – heller ikke ved ny runde", () => {
    const u = planlaegUgensFem({ raekker: [], koe: koe(), today: MAN });
    expect(kunder(u)).toEqual(["aftale", "firma", "tom"]);
    expect(u.koe).toEqual([]);
    const klaret = anvend([], u).map((x) => klar(x, MAN));
    const ny = planlaegUgensFem({ raekker: klaret, koe: koe(), today: MAN, nyRunde: true });
    expect(kunder(ny)).not.toContain("udbud");
    expect(ny.koe).not.toContain("udbud");
  });
  it("en gemt åben udbudskop erstattes af den næste i køen", () => {
    const gemt = [r("udbud", { position: 1 }), r("aftale", { position: 2 })];
    const u = planlaegUgensFem({ raekker: gemt, koe: koe(), today: MAN });
    expect(u.plan.slet).toEqual([gemt[0]!.id]);
    expect(u.kopper.map((k) => [k.position, k.companyId])).toEqual([[1, "firma"], [2, "aftale"], [3, "tom"]]);
  });
  it("en klaret udbudskop bevares", () => {
    const gemt = [klar(r("udbud", { position: 1 }), MAN), r("aftale", { position: 2 })];
    const u = planlaegUgensFem({ raekker: gemt, koe: koe(), today: MAN });
    expect(u.plan.slet).toEqual([]);
    expect(u.kopper.map((k) => [k.position, k.companyId, !!k.klaretDato])).toEqual([[1, "udbud", true], [2, "aftale", false], [3, "firma", false], [4, "tom", false]]);
  });
});
