import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_KODER, agentGemFejltekst, kanTaendes } from "./typer";

/**
 * Databasens regel salesbot_agenter_kun_byggede afgør, hvilke agenter der må tændes. Den skal følge koden:
 * da agent 1B blev bygget, blev reglen ikke udvidet, og kontakten fejlede i det publicerede CRM.
 */
function koderDerMaaTaendesIDatabasen(): string[] {
  const mappe = join(process.cwd(), "drizzle/migrations");
  const filer = readdirSync(mappe).filter((f) => f.endsWith(".sql")).sort();
  let seneste: string | null = null;
  for (const fil of filer) {
    const sql = readFileSync(join(mappe, fil), "utf8");
    for (const m of sql.matchAll(/CONSTRAINT\s+salesbot_agenter_kun_byggede\s+CHECK\s*\(\s*NOT\s+aktiv\s+OR\s+kode\s+IN\s*\(([^)]*)\)/gi)) {
      seneste = m[1] ?? null;
    }
  }
  if (seneste === null) throw new Error("Reglen salesbot_agenter_kun_byggede blev ikke fundet i migrationerne");
  return [...seneste.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? "");
}

describe("agenternes afbryder: kode og database skal være enige", () => {
  const iDatabasen = koderDerMaaTaendesIDatabasen();

  it("hver agent, koden kalder bygget, må tændes i databasen", () => {
    const mangler = AGENT_KODER.filter((k) => kanTaendes(k) && !iDatabasen.includes(k));
    expect(mangler).toEqual([]);
  });

  it("databasen tillader ikke at tænde en agent, koden ikke har bygget", () => {
    expect(iDatabasen.filter((k) => !kanTaendes(k))).toEqual([]);
  });

  it("1B, 1C, 2 og 3 kan tændes; 4 og 1A kan ikke", () => {
    expect([...iDatabasen].sort()).toEqual(["1B", "1C", "2", "3"]);
  });
});

describe("besked, når en agent ikke kan gemmes", () => {
  it("viser en dansk besked i stedet for databasens tekst, når agenten ikke må tændes", () => {
    const t = agentGemFejltekst("4", { code: "23514", message: 'new row for relation "salesbot_agenter" violates check constraint "salesbot_agenter_kun_byggede"' });
    expect(t).toBe("Agent 4 kan ikke tændes endnu. Den er ikke gjort klar i databasen.");
    expect(t).not.toMatch(/constraint|relation|salesbot_agenter/);
  });

  it("andre databasefejl bliver også til almindeligt dansk", () => {
    expect(agentGemFejltekst("2", { code: "23514", message: 'violates check constraint "salesbot_agenter_max_tokens_check"' })).toBe("Et af tallene er uden for det tilladte. Ret det, og prøv igen.");
    expect(agentGemFejltekst("2", { code: "42501", message: "permission denied" })).toBe("Du har ikke adgang til at ændre agenten.");
    expect(agentGemFejltekst("2", { code: "XX000", message: "connection reset" })).toBe("Agenten kunne ikke gemmes. Prøv igen om lidt.");
  });
});
