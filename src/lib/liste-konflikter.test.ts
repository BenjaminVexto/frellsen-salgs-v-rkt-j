import { describe, expect, it } from "vitest";
import { fordelKonflikter, konfliktTekst, resultatTekst, tilfoejTilListe, type ListeKonflikt } from "./liste-konflikter";

const k = (company_id: string, aarsag: ListeKonflikt["aarsag"], liste_navn: string | null = null): ListeKonflikt => ({ company_id, aarsag, liste_navn, status: null });
const rk = (company_id: string) => ({ contact_list_id: "L", company_id });

describe("fordelKonflikter", () => {
  it("pause blokerer ikke, alt andet springes over", () => {
    const f = fordelKonflikter(
      [rk("a"), rk("b"), rk("c"), rk("d"), rk("e")],
      [k("b", "pause", "SalesBot-emner"), k("c", "ringeliste", "Ringeliste Nord"), k("d", "dialog_ringeliste", "Ringeliste Nord"), k("e", "ikke_kontakt")],
    );
    expect(f.tilfoej.map((r) => r.company_id)).toEqual(["a", "b"]);
    expect(f.paaPause).toBe(1);
    expect(f.sprunget.map((s) => s.company_id)).toEqual(["c", "d", "e"]);
    expect(f.overtagbare.map((r) => r.company_id)).toEqual(["d"]);
  });
});

describe("konfliktTekst", () => {
  it("er tom uden konflikter", () => {
    expect(konfliktTekst([])).toBe("");
  });
  it("tæller pr. årsag og listenavn", () => {
    expect(
      konfliktTekst([k("a", "ringeliste", "Ringeliste Nord"), k("b", "ringeliste", "Ringeliste Nord"), k("c", "dialog_ringeliste", "Ringeliste Fyn"), k("d", "ikke_kontakt"), k("e", "intern_liste", "SalesBot-emner")]),
    ).toBe('5 sprunget over: 2 står på ringelisten "Ringeliste Nord", 1 i dialog på ringelisten "Ringeliste Fyn", 1 ønsker ikke kontakt, 1 står på egen liste "SalesBot-emner"');
  });
});

describe("resultatTekst", () => {
  it("nævner pause og dubletter kun når de findes", () => {
    expect(resultatTekst({ tilfoejet: 4, laaAllerede: 0, paaPause: 0 })).toBe("4 tilføjet");
    expect(resultatTekst({ tilfoejet: 4, laaAllerede: 2, paaPause: 1 })).toBe("4 tilføjet, 2 lå allerede på listen (heraf 1 på pause, fordi de står på en egen liste)");
  });
});

/** Falsk klient: liste_konflikter svarer fast, upsert afviser portioner med virksomheden "boom". */
function falskKlient(konflikter: ListeKonflikt[], findes: string[] = []) {
  const kald: any[][] = [];
  return {
    kald,
    rpc: async () => ({ data: konflikter, error: null }),
    from: () => ({
      upsert: (del: any[]) => ({
        select: async () => {
          kald.push(del);
          if (del.some((r) => r.company_id === "boom")) return { data: null, error: { message: 'Virksomheden står allerede på ringelisten "X"' } };
          return { data: del.filter((r) => !findes.includes(r.company_id)).map((r) => ({ company_id: r.company_id, overtaget_at: r.company_id === "p" ? "2026-12-28" : null })), error: null };
        },
      }),
    }),
  };
}

describe("tilfoejTilListe", () => {
  it("springer konflikter over og tilføjer resten", async () => {
    const sb = falskKlient([k("c", "ringeliste", "Ringeliste Nord"), k("p", "pause", "SalesBot-emner"), k("d", "dialog_ringeliste", "Ringeliste Nord")], ["x"]);
    const r = await tilfoejTilListe(sb, "L", [rk("a"), rk("c"), rk("p"), rk("d"), rk("x")]);
    expect(r.tilfoejet).toBe(2);
    expect(r.paaPause).toBe(1);
    expect(r.laaAllerede).toBe(1);
    expect(r.sprunget.map((s) => s.company_id)).toEqual(["c", "d"]);
    expect(r.overtagbare.map((o) => o.company_id)).toEqual(["d"]);
    expect(sb.kald.flat().some((x) => x.company_id === "c" || x.company_id === "d")).toBe(false);
  });

  it("én fejl vælter ikke resten af portionen", async () => {
    const sb = falskKlient([]);
    const r = await tilfoejTilListe(sb, "L", [rk("a"), rk("boom"), rk("b")]);
    expect(r.indsatte).toEqual(["a", "b"]);
    expect(r.sprunget).toHaveLength(1);
    expect(r.sprunget[0]?.aarsag).toBe("fejl");
    expect(r.laaAllerede).toBe(0);
  });

  it("Overtag alligevel sender overtag_dialog = true for emner i dialog", async () => {
    const sb = falskKlient([k("d", "dialog_ringeliste", "Ringeliste Nord"), k("c", "intern_liste", "Leads")]);
    const r = await tilfoejTilListe(sb, "L", [rk("d"), rk("c")], { overtagDialog: true });
    expect(r.indsatte).toEqual(["d"]);
    expect(sb.kald.flat()).toEqual([{ contact_list_id: "L", company_id: "d", overtag_dialog: true }]);
    expect(r.sprunget.map((s) => s.aarsag)).toEqual(["intern_liste"]);
    expect(r.overtagbare).toEqual([]);
  });
});
