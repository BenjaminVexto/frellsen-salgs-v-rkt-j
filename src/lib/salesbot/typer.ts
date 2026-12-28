import { z } from "zod";

/** SalesBot – fælles typer og validering. Ren kode uden server- eller firmaspecifikke afhængigheder. */

export const AGENT_KODER = ["1A", "1B", "2", "3", "4"] as const;
export type AgentKode = (typeof AGENT_KODER)[number];
/** Agenter, motoren kan køre. De øvrige findes kun som slukkede rækker. */
export const BYGGEDE_AGENTER: readonly AgentKode[] = ["2", "3"];
export const erBygget = (kode: string): boolean => (BYGGEDE_AGENTER as readonly string[]).includes(kode);

export type JobStatus = "koe" | "koerer" | "faerdig" | "fejl" | "stoppet";
export const JOB_STATUS_TEKST: Record<JobStatus, string> = {
  koe: "I kø",
  koerer: "Arbejder",
  faerdig: "Færdig",
  fejl: "Fejl",
  stoppet: "Stoppet",
};

export type Agent = {
  kode: string;
  navn: string;
  instruks: string;
  model: string;
  max_soegninger: number;
  max_hentninger: number;
  max_tokens: number;
  aktiv: boolean;
};

export type Profil = {
  firma: string;
  maalgruppe: string;
  roller: string;
  budskaber: string;
  maa_ikke_loves: string;
  tone: string;
  naeste_skridt: string;
  afsender: string;
};

/** Kun http/https slipper igennem; alt andet bliver null. */
export function sikkerUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 2000) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const rens = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return s ? s.slice(0, max) : null;
};
const tekst = (max: number) => z.unknown().transform((v) => rens(v, max));
const url = z.unknown().transform((v) => sikkerUrl(v));
const dato = z.unknown().transform((v) => {
  const s = rens(v, 10);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
});
const mail = z.unknown().transform((v) => {
  const s = rens(v, 200);
  return s && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) ? s : null;
});

export const SIKKERHED = ["hoej", "middel", "lav", "ikke_fundet"] as const;

/** Agent 2's aflevering (værktøjet aflever_kontakt). */
export const kontaktSvarSchema = z
  .object({
    navn: tekst(120).optional().default(null),
    titel: tekst(160).optional().default(null),
    telefon: tekst(40).optional().default(null),
    mail: mail.optional().default(null),
    sikkerhed: z.enum(SIKKERHED),
    kilde_url: url.optional().default(null),
    kilde_dato: dato.optional().default(null),
    oplysning: tekst(600).optional().default(null),
    oplysning_dato: dato.optional().default(null),
    oplysning_url: url.optional().default(null),
    advarsel: tekst(400).optional().default(null),
  })
  .superRefine((v, ctx) => {
    if ((v.sikkerhed === "hoej" || v.sikkerhed === "middel") && !v.navn) {
      ctx.addIssue({ code: "custom", message: "Navn mangler ved høj/middel sikkerhed", path: ["navn"] });
    }
  });
export type KontaktSvar = z.infer<typeof kontaktSvarSchema>;

const kraevet = (max: number) =>
  z.unknown().transform((v, ctx) => {
    const s = rens(v, max);
    if (!s) {
      ctx.addIssue({ code: "custom", message: "Mangler tekst" });
      return z.NEVER;
    }
    return s;
  });

/** Agent 3's aflevering (værktøjet aflever_oplaeg). */
export const oplaegSvarSchema = z.object({
  aabning: kraevet(600),
  spoergsmaal_1: kraevet(300),
  spoergsmaal_2: kraevet(300),
  mail: kraevet(1500),
  grundlag: z.enum(["staerkt", "middel", "svagt"]),
});
export type OplaegSvar = z.infer<typeof oplaegSvarSchema>;

/** Samme opstilling som de eksisterende oplæg. */
export function formatOplaeg(s: OplaegSvar): string {
  return [
    "ÅBNING",
    s.aabning,
    "",
    "SPØRG OM",
    `1. ${s.spoergsmaal_1.replace(/^\s*1[.)]\s*/, "")}`,
    `2. ${s.spoergsmaal_2.replace(/^\s*2[.)]\s*/, "")}`,
    "",
    "MAIL (sendes først efter samtykke)",
    s.mail,
  ].join("\n");
}

const SIKKERHED_TEKST: Record<string, string> = { hoej: "høj sikkerhed", middel: "middel sikkerhed", lav: "lav sikkerhed", ikke_fundet: "Ingen kontaktperson fundet" };

/** Kort tekst til loggen ud fra jobbets gemte resultat. */
export function resultatTekst(agent: string, r: Record<string, unknown> | null): string {
  if (!r) return "";
  const t = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  if (agent === "2") {
    const dele: string[] = [];
    if (r["sikkerhed"] === "ikke_fundet" || !t("navn")) dele.push("Ingen kontaktperson fundet");
    else dele.push(`${t("navn")}${t("titel") ? `, ${t("titel")}` : ""} (${SIKKERHED_TEKST[t("sikkerhed")] ?? t("sikkerhed")})`);
    if (r["kontakt"] === "oprettet") dele.push(r["primaer"] === true ? "oprettet som primær kontakt" : "oprettet som kontakt");
    if (r["kontakt"] === "fandtes") dele.push("fandtes allerede");
    if (r["anledning_udfyldt"] === true) dele.push("anledning udfyldt");
    if (t("advarsel")) dele.push(`Advarsel: ${t("advarsel")}`);
    return dele.join(" · ");
  }
  return r["gemt"] === false ? "Emnet havde allerede et oplæg; det nye er ikke gemt" : "Oplæg gemt";
}
