import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The actual SQL functions run in isolated PostgreSQL. No Cloud rows or triggers are touched.
const db = new PGlite();
const seller = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const company = "20000000-0000-4000-8000-000000000001";
const location = "30000000-0000-4000-8000-000000000001";
const cup = "40000000-0000-4000-8000-000000000001";
const machines = [{ serienr: "TEST-01", location_id: location, binding_ophor: "2026-12-28", status_foer: null }];
const complete = (type = "talt", note = "Testnote", result: string | null = "kontaktet", date: string | null = null, m = machines, user = seller) =>
  db.query("SELECT ugens_fem_klar($1,$2,$3,$4,$5,$6,$7,$8) id", [user, cup, type, note, result, date, 11, JSON.stringify(m)]);
const counts = async () => (await db.query("SELECT (SELECT count(*)::int FROM activities) activities, (SELECT count(*)::int FROM machine_agreement_status) statuses, (SELECT count(*)::int FROM forlaengelse_ugens_fem WHERE klaret_at IS NOT NULL) completed")).rows;

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TYPE activity_type AS ENUM ('telefonopkald','opfølgning_aftalt');
    CREATE TABLE companies (id uuid PRIMARY KEY, afdeling_nr int);
    CREATE TABLE locations (id uuid PRIMARY KEY, company_id uuid REFERENCES companies(id), afdeling_nr int);
    CREATE TABLE user_afdeling_access (user_id uuid, afdeling_nr int);
    CREATE TABLE activities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, created_by uuid, activity_type activity_type, note text, next_followup_date date, afdeling_nr int);
    CREATE TABLE machine_agreement_status (serienr text PRIMARY KEY, location_id uuid, company_id uuid, afdeling_nr int, status text, binding_ophor date, updated_by uuid);
    CREATE TABLE forlaengelse_ugens_fem (id uuid PRIMARY KEY, saelger_id uuid, company_id uuid, klaret_at timestamptz, klaret_type text, resultat text, opfoelgning_dato date, activity_id uuid, status_foer jsonb);
    INSERT INTO companies VALUES ('${company}',11);
    INSERT INTO locations VALUES ('${location}','${company}',11);
    INSERT INTO user_afdeling_access VALUES ('${seller}',11);
  `);
  await db.exec(readFileSync(new URL("../../drizzle/migrations/0178_ugens_fem_klar_atomisk.sql", import.meta.url), "utf8"));
}, 30000);
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await db.exec(`DELETE FROM activities; DELETE FROM machine_agreement_status; DELETE FROM forlaengelse_ugens_fem;
    INSERT INTO forlaengelse_ugens_fem(id,saelger_id,company_id) VALUES ('${cup}','${seller}','${company}');`);
});

describe("Ugens fem: atomiske handlinger i PostgreSQL", () => {
  for (const result of ["kontaktet", "afventer_kunde", "fornyet", "tabt"]) {
    it(`talt/${result} gemmer præcis én aktivitet, status og kop`, async () => {
      await complete("talt", "Testnote", result);
      expect(await counts()).toEqual([{ activities: 1, statuses: 1, completed: 1 }]);
      expect((await db.query("SELECT status FROM machine_agreement_status")).rows).toEqual([{ status: result }]);
      await expect(complete()).rejects.toThrow("allerede klaret");
      expect(await counts()).toEqual([{ activities: 1, statuses: 1, completed: 1 }]);
    });
  }
  it("fejl efter aktivitetsindsættelse ruller hele handlingen tilbage; nyt forsøg giver kun én note", async () => {
    await expect(complete("talt", "Skal rulles tilbage", "kontaktet", null, [{ ...machines[0]!, binding_ophor: "ugyldig" }])).rejects.toThrow("invalid input syntax for type date");
    expect(await counts()).toEqual([{ activities: 0, statuses: 0, completed: 0 }]);
    await complete();
    expect(await counts()).toEqual([{ activities: 1, statuses: 1, completed: 1 }]);
    expect((await db.query("SELECT note FROM activities")).rows).toEqual([{ note: "Testnote" }]);
  });
  it("uden note og book uden dato gemmer intet", async () => {
    await expect(complete("talt", "  ")).rejects.toThrow("Skriv en note");
    await expect(complete("booket", "Testbook", null)).rejects.toThrow("Vælg en opfølgningsdato");
    expect(await counts()).toEqual([{ activities: 0, statuses: 0, completed: 0 }]);
  });
  it("book med dato gemmer aktivitet, dato, Kontaktet og fyldt kop samlet", async () => {
    await complete("booket", "Testbook", null, "2027-01-05");
    expect(await counts()).toEqual([{ activities: 1, statuses: 1, completed: 1 }]);
    expect((await db.query("SELECT activity_type::text type, next_followup_date::text date FROM activities")).rows).toEqual([{ type: "opfølgning_aftalt", date: "2027-01-05" }]);
  });
  for (const type of ["talt", "booket"]) {
    it(`Fortryd efter ${type} tømmer koppen og fjerner ny status, men beholder noten`, async () => {
      await complete(type, "Behold noten", "kontaktet", "2027-01-05");
      await db.query("SELECT ugens_fem_fortryd($1,$2)", [seller, cup]);
      expect(await counts()).toEqual([{ activities: 1, statuses: 0, completed: 0 }]);
      expect((await db.query("SELECT note FROM activities")).rows).toEqual([{ note: "Behold noten" }]);
    });
  }
  it("Fortryd gendanner en eksisterende status", async () => {
    await db.exec(`INSERT INTO machine_agreement_status (serienr,company_id,status) VALUES ('TEST-01','${company}','afventer_kunde');`);
    await complete("talt", "Testnote", "fornyet", null, [{ ...machines[0]!, status_foer: "afventer_kunde" } as any]);
    await db.query("SELECT ugens_fem_fortryd($1,$2)", [seller, cup]);
    expect((await db.query("SELECT status FROM machine_agreement_status")).rows).toEqual([{ status: "afventer_kunde" }]);
    expect(await counts()).toEqual([{ activities: 1, statuses: 1, completed: 0 }]);
  });
  it("anden sælger afvises uden ændringer, og funktionerne er kun til serveren", async () => {
    await expect(complete("talt", "Testnote", "kontaktet", null, machines, other)).rejects.toThrow("egne kunder");
    expect(await counts()).toEqual([{ activities: 0, statuses: 0, completed: 0 }]);
    for (const fn of ["ugens_fem_klar(uuid,uuid,text,text,text,date,integer,jsonb)", "ugens_fem_fortryd(uuid,uuid)"]) {
      expect((await db.query("SELECT has_function_privilege('anon',$1,'EXECUTE') a, has_function_privilege('authenticated',$1,'EXECUTE') b, has_function_privilege('service_role',$1,'EXECUTE') c", [fn])).rows).toEqual([{ a: false, b: false, c: true }]);
    }
  });
});
