import { describe, expect, it, vi } from "vitest";
import type { BerigSvar } from "./cvr-direktoer";
import { DIREKTOER_MAX_FORSOEG, fremdrift, koerDirektoerKoe, skalHentesIgen, type DirektoerKoeDb, type DirektoerTrin } from "./cvr-direktoer-koe";
import { driftLinjer } from "./admin-overblik";

/** Køen i hukommelsen med samme regler som SQL-funktionerne cvr_direktoer_tag_trin/gem_trin/trin_fejl/koe_naeste. */
type Job = { id: string; ids: string[]; naeste: number; status: string; forsoeg: number; laast_til: number; fundet: number; fejl: string | null; kilde: string };
type Emne = { id: string; direktoer: boolean; harKontakt?: boolean };
function koe(o: { trin?: number; emner?: Emne[] } = {}) {
  const TRIN = o.trin ?? 2;
  const jobs: Job[] = [];
  const status = new Map<string, { fundet: boolean; tjekket_at: string }>();
  let nu = Date.parse("2026-12-28T12:00:00Z");
  let nr = 0;
  const opret = (ids: string[], kilde = "manuel") => {
    const j: Job = { id: `j${++nr}`, ids, naeste: 0, status: "koerer", forsoeg: 0, laast_til: 0, fundet: 0, fejl: null, kilde };
    jobs.push(j);
    return j;
  };
  const koeNaeste = () => {
    if (jobs.some((j) => j.status === "koerer")) return;
    const ids = (o.emner ?? []).filter((e) => !e.harKontakt && skalHentesIgen(status.get(e.id), new Date(nu))).map((e) => e.id);
    if (ids.length) opret(ids, "auto");
  };
  const db: DirektoerKoeDb = {
    async tagTrin() {
      koeNaeste();
      for (;;) {
        const j = jobs.find((x) => x.status === "koerer" && x.laast_til < nu);
        if (!j) return null;
        if (j.forsoeg >= DIREKTOER_MAX_FORSOEG) { j.status = "fejl"; j.fejl ??= "Ingen fremdrift efter 3 forsøg"; continue; }
        if (j.naeste >= j.ids.length) { j.status = "faerdig"; continue; }
        j.forsoeg++;
        j.laast_til = nu + 5 * 60_000;
        return { job_id: j.id, naeste: j.naeste, total: j.ids.length, ids: j.ids.slice(j.naeste, j.naeste + TRIN) };
      }
    },
    async gemTrin(t: DirektoerTrin, svar: BerigSvar) {
      for (const r of svar.resultat) status.set(r.company_id, { fundet: r.fundet, tjekket_at: new Date(nu).toISOString() });
      const j = jobs.find((x) => x.id === t.job_id)!;
      if (j.status !== "koerer" || j.naeste !== t.naeste) return false;
      j.naeste += t.ids.length;
      j.fundet += svar.fundet;
      j.forsoeg = 0;
      j.laast_til = 0;
      j.fejl = null;
      if (j.naeste >= j.ids.length) j.status = "faerdig";
      return true;
    },
    async trinFejl(id, fejl) {
      const j = jobs.find((x) => x.id === id)!;
      j.fejl = fejl;
      if (j.forsoeg >= DIREKTOER_MAX_FORSOEG) { j.status = "fejl"; j.laast_til = 0; } else j.laast_til = nu + 2 * 60_000;
      return j.status;
    },
  };
  return { db, jobs, status, opret, frem: (min: number) => { nu += min * 60_000; }, dage: (d: number) => { nu += d * 86_400_000; } };
}

const berigAlle = (medDirektoer: (id: string) => boolean = () => true) =>
  vi.fn(async (ids: string[]): Promise<BerigSvar> => {
    const resultat = ids.map((id) => ({ company_id: id, fundet: medDirektoer(id) }));
    const fundet = resultat.filter((r) => r.fundet).length;
    return { fundet, oprettet: fundet, resultat };
  });

describe("job kører færdigt på serveren uden åben side", () => {
  it("serverens minutkørsel tager ét trin ad gangen, til jobbet er færdigt", async () => {
    const k = koe();
    const job = k.opret(["a", "b", "c", "d", "e"]);
    const berig = berigAlle();
    const svar: string[] = [];
    for (let i = 0; i < 6; i++) { svar.push((await koerDirektoerKoe(k.db, berig)).status); k.frem(1); }
    expect(svar).toEqual(["gemt", "gemt", "gemt", "intet", "intet", "intet"]);
    expect(job).toMatchObject({ status: "faerdig", naeste: 5, fundet: 5 });
    expect(berig.mock.calls.map((c) => c[0])).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  it("\"Opret liste fra CVR\" opretter et job som før, og det får direktører hentet af serveren", async () => {
    const k = koe({ trin: 200 });
    const job = k.opret(["ny1", "ny2", "ny3"]);
    await koerDirektoerKoe(k.db, berigAlle((id) => id !== "ny2"));
    expect(job).toMatchObject({ status: "faerdig", fundet: 2 });
    expect(k.status.get("ny2")?.fundet).toBe(false);
  });
});

describe("ingen dobbeltkørsel", () => {
  it("to kørsler på samme tid: kun den ene får trinnet", async () => {
    const k = koe();
    k.opret(["a", "b", "c"]);
    const berig = berigAlle();
    const [x, y] = await Promise.all([koerDirektoerKoe(k.db, berig), koerDirektoerKoe(k.db, berig)]);
    expect([x.status, y.status].sort()).toEqual(["gemt", "intet"]);
    expect(berig).toHaveBeenCalledTimes(1);
  });

  it("har en anden (fx den gamle boks) flyttet jobbet imens, tælles trinnet ikke dobbelt", async () => {
    const k = koe();
    const job = k.opret(["a", "b", "c"]);
    const berig = vi.fn(async (ids: string[]): Promise<BerigSvar> => {
      job.naeste = 2; // den gamle boks nåede trinnet først
      job.fundet = 2;
      return { fundet: ids.length, oprettet: 0, resultat: ids.map((id) => ({ company_id: id, fundet: true })) };
    });
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("overhalet");
    expect(job).toMatchObject({ naeste: 2, fundet: 2 });
  });
});

describe("et job, der fejler, stoppes og blokerer ikke de næste", () => {
  it("tre forsøg, så står jobbet som fejlet med fejlteksten, og næste job kører", async () => {
    const k = koe();
    const daarligt = k.opret(["x"]);
    const godt = k.opret(["a"]);
    const berig = vi.fn(async (ids: string[]): Promise<BerigSvar> => {
      if (ids.includes("x")) throw new Error("CVR-fejl 503");
      return { fundet: 1, oprettet: 1, resultat: [{ company_id: "a", fundet: true }] };
    });
    const foerste = await koerDirektoerKoe(k.db, berig);
    expect(foerste).toMatchObject({ status: "fejl", stoppet: false });
    // Mens det fejlede job venter 2 minutter, tages det næste job.
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("gemt");
    expect(godt.status).toBe("faerdig");
    k.frem(3);
    await koerDirektoerKoe(k.db, berig);
    k.frem(3);
    const tredje = await koerDirektoerKoe(k.db, berig);
    expect(tredje).toMatchObject({ status: "fejl", stoppet: true });
    expect(daarligt).toMatchObject({ status: "fejl", fejl: "CVR-fejl 503" });
    k.frem(10);
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("intet");
    expect(berig).toHaveBeenCalledTimes(4);
  });

  it("en fejl i køen kaster aldrig videre – P-enhedssynken deler arbejderen", async () => {
    const db: DirektoerKoeDb = { tagTrin: async () => { throw new Error("database nede"); }, gemTrin: async () => true, trinFejl: async () => null };
    await expect(koerDirektoerKoe(db, berigAlle())).resolves.toMatchObject({ status: "fejl", fejl: "database nede" });
  });

  it("et fejlet job giver én linje på Admin-overblik; ellers ingen", () => {
    const tal = { penhedFejl: 0, cvrFejl: 0, fakturaFejlet: null, salesbotFejl: 0 };
    expect(driftLinjer({ ...tal, direktoerFejl: 0 })).toEqual([]);
    expect(driftLinjer({ ...tal, direktoerFejl: 1 }).map((l) => [l.noegle, l.til])).toEqual([["direktoer", "/admin/import"]]);
  });
});

describe("nye CVR-emner hentes automatisk – emner uden direktør ikke igen og igen", () => {
  it("nye emner lægges i kø af serveren; emner med kontaktperson fra CVR røres ikke", async () => {
    const k = koe({ trin: 200, emner: [{ id: "ny", direktoer: true }, { id: "har", direktoer: true, harKontakt: true }] });
    const berig = berigAlle();
    await koerDirektoerKoe(k.db, berig);
    expect(berig.mock.calls).toEqual([[["ny"]]]);
    expect(k.jobs[0]).toMatchObject({ kilde: "auto", status: "faerdig" });
  });

  it("uden direktør i CVR: ikke igen med det samme, først efter 90 dage", async () => {
    const k = koe({ trin: 200, emner: [{ id: "tom", direktoer: false }] });
    const berig = berigAlle(() => false);
    await koerDirektoerKoe(k.db, berig);
    k.frem(10);
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("intet");
    k.dage(89);
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("intet");
    k.dage(2);
    expect((await koerDirektoerKoe(k.db, berig)).status).toBe("gemt");
    expect(berig).toHaveBeenCalledTimes(2);
  });

  it("reglen for genforsøg", () => {
    const nu = new Date("2026-12-28T12:00:00Z");
    expect(skalHentesIgen(null, nu)).toBe(true);
    expect(skalHentesIgen({ fundet: true, tjekket_at: "2020-01-01T00:00:00Z" }, nu)).toBe(false);
    expect(skalHentesIgen({ fundet: false, tjekket_at: "2026-12-01T00:00:00Z" }, nu)).toBe(false);
    expect(skalHentesIgen({ fundet: false, tjekket_at: "2026-09-01T00:00:00Z" }, nu)).toBe(true);
  });
});

describe("afsnittet under Admin > Import", () => {
  it("fremdriftslinjen vises kun, når noget kører", () => {
    expect(fremdrift({ koerer: null })).toBeNull();
    const j = { id: "j", status: "koerer", naeste: 400, total: 1600, fundet: 380, beskrivelse: null, fejl: null, opdateret_at: "", kilde: "manuel" };
    expect(fremdrift({ koerer: j })).toEqual({ pct: 25, tekst: "400 af 1.600" });
  });
});
