import { z } from "zod";

/** SalesBot – fælles typer og validering. Ren kode uden server- eller firmaspecifikke afhængigheder. */

export const AGENT_KODER = ["1A", "1B", "1C", "2", "3", "4"] as const;
export type AgentKode = (typeof AGENT_KODER)[number];
/** Agenter, motoren kan køre. De øvrige findes kun som slukkede rækker. */
export const BYGGEDE_AGENTER: readonly AgentKode[] = ["1B", "1C", "2", "3"];
/** Agenter, der arbejder med ét emne på en liste (bestilles pr. emne). 1B søger pr. distrikt og har intet emne. */
export const EMNE_AGENTER: readonly AgentKode[] = ["2", "3"];
export const erEmneAgent = (kode: string): boolean => (EMNE_AGENTER as readonly string[]).includes(kode);
/** "Sammenlign modeller" kører den samme søgning på disse to, når de har en pris. */
export const SAMMENLIGN_MODELLER: readonly string[] = ["claude-haiku-5-5", "claude-sonnet-5-6"];
export const erBygget = (kode: string): boolean => (BYGGEDE_AGENTER as readonly string[]).includes(kode);
/** Agenter uden afbryder: 1A er et filter i ren kode (ingen model, 0 USD), som kører sammen med 1B. */
export const KODE_AGENTER: readonly AgentKode[] = ["1A"];
export const erKodeAgent = (kode: string): boolean => (KODE_AGENTER as readonly string[]).includes(kode);
export const kanTaendes = (kode: string): boolean => erBygget(kode);

/**
 * Dansk besked, når en agent ikke kan gemmes. Databasens egen tekst vises aldrig for brugeren.
 * 23514 = en regel i databasen er overtrådt; reglen salesbot_agenter_kun_byggede afgør, hvilke agenter der må tændes.
 */
export function agentGemFejltekst(kode: string, fejl: { code?: string | null; message?: string | null }): string {
  const tekst = fejl.message ?? "";
  if (tekst.includes("salesbot_agenter_kun_byggede")) return `Agent ${kode} kan ikke tændes endnu. Den er ikke gjort klar i databasen.`;
  if (fejl.code === "23514") return "Et af tallene er uden for det tilladte. Ret det, og prøv igen.";
  if (fejl.code === "42501") return "Du har ikke adgang til at ændre agenten.";
  return "Agenten kunne ikke gemmes. Prøv igen om lidt.";
}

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
  /** Kun 1B: højst søgninger pr. nat i alt. */
  max_soegninger_nat?: number;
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
/** Til de øvrige afleveringer (agent 1B): samme rensning af tekst, link og dato. */
export const felt = { tekst, url, dato };
const mail = z.unknown().transform((v) => {
  const s = rens(v, 200);
  return s && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) ? s : null;
});

/** Gratis maildomæner siger intet om virksomhedens hjemmeside og sendes aldrig med som muligt domæne. */
export const FRIE_MAILDOMAENER: readonly string[] = [
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.dk", "outlook.com", "outlook.dk", "live.com", "live.dk", "msn.com", "yahoo.com", "yahoo.dk",
  "icloud.com", "me.com", "mac.com", "mail.dk", "mail.com", "jubii.dk", "ofir.dk", "sol.dk", "post.tele.dk", "tdcadsl.dk", "tdc.dk", "youmail.dk",
  "stofanet.dk", "webspeed.dk", "c.dk", "live.se", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "aol.com",
];
/** Kontaktregistre: oplysninger herfra er ubekræftede og giver aldrig mere end lav sikkerhed. */
export const KONTAKTREGISTRE: readonly string[] = [
  "rocketreach.co", "signalhire.com", "zoominfo.com", "lusha.com", "apollo.io", "contactout.com", "leadiq.com", "hunter.io", "kaspr.io", "cognism.com",
  "seamless.ai", "uplead.com", "snov.io", "datanyze.com", "adapt.io", "salesql.com", "getprospect.com", "anymailfinder.com", "voilanorbert.com", "swordfish.ai",
];
/** Sider, der aldrig er virksomhedens egen hjemmeside. */
const IKKE_HJEMMESIDE: readonly string[] = ["linkedin.com", "facebook.com", "instagram.com", "proff.dk", "krak.dk", "virk.dk", "cvr.dk", "cvrapi.dk", "google.com"];

const DOMAENE_RE = /^[a-z0-9æøå-]+(\.[a-z0-9æøå-]+)+$/;
/** Rent domæne (uden www) ud fra et domæne, et link eller en mailadresse. Null, hvis det ikke ligner et domæne. */
export function domaene(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let s = v.trim().toLowerCase();
  if (!s || s.length > 300) return null;
  if (s.includes("@") && !s.includes("/")) s = s.slice(s.lastIndexOf("@") + 1);
  s = s.replace(/^[a-z]+:\/\//, "").replace(/[/?#:].*$/, "").replace(/^www\./, "").replace(/\.$/, "");
  return s.length <= 200 && DOMAENE_RE.test(s) ? s : null;
}
/** Hører værten til et af domænerne (eller et underdomæne)? */
export const hoererTil = (vaert: string | null, liste: readonly string[]): boolean => !!vaert && liste.some((d) => vaert === d || vaert.endsWith(`.${d}`));
export const erKontaktregister = (url: unknown): boolean => hoererTil(domaene(url), KONTAKTREGISTRE);
const erLinkedin = (url: unknown): boolean => hoererTil(domaene(url), ["linkedin.com"]);

/**
 * Domæner fra companies.website og mailadressen. De sendes kun med som "muligt domæne, skal bekræftes":
 * en CVR-mail kan ligge på et helt andet domæne end hjemmesiden.
 */
export function muligeDomaener(v: { website?: unknown; email?: unknown }): string[] {
  const ud: string[] = [];
  for (const raa of [v.website, v.email]) {
    const d = domaene(raa);
    if (d && !ud.includes(d) && !hoererTil(d, FRIE_MAILDOMAENER) && !hoererTil(d, KONTAKTREGISTRE) && !hoererTil(d, IKKE_HJEMMESIDE)) ud.push(d);
  }
  return ud;
}

export const SIKKERHED = ["hoej", "middel", "lav", "ikke_fundet"] as const;
export const INDGANG_TEKST = "Indgang, ikke nødvendigvis ansvarlig";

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
    /** Ingen af profilens roller fandtes; personen er en anden navngiven leder på stedet. */
    indgang: z.unknown().optional().transform((v) => v === true),
  })
  .superRefine((v, ctx) => {
    if ((v.sikkerhed === "hoej" || v.sikkerhed === "middel") && !v.navn) {
      ctx.addIssue({ code: "custom", message: "Navn mangler ved høj/middel sikkerhed", path: ["navn"] });
    }
  });
export type KontaktSvar = z.infer<typeof kontaktSvarSchema>;

export const LINK_TYPER = ["kontakt", "medarbejdere", "ledelse", "forening", "andet"] as const;
export type SideLink = { url: string; type: (typeof LINK_TYPER)[number] };
const links = z.unknown().optional().transform((v): SideLink[] => {
  const ud: SideLink[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const r = (x ?? {}) as Record<string, unknown>;
    const url = sikkerUrl(typeof x === "string" ? x : r["url"]);
    // LinkedIn hentes aldrig, og kontaktregistre er ikke en kilde, der er værd at hente.
    if (!url || erLinkedin(url) || erKontaktregister(url) || ud.some((l) => l.url === url)) continue;
    const type = (LINK_TYPER as readonly string[]).includes(r["type"] as string) ? (r["type"] as SideLink["type"]) : "andet";
    ud.push({ url, type });
    if (ud.length >= 5) break;
  }
  return ud;
});

/** Teksten på reklamebeskyttede emner: sælgeren får emnet, men må ikke ringe koldt. */
export const REKLAME_SAELGER_TEKST = "Reklamebeskyttet: brug netværket, ikke kold opringning";

/** Et dansk telefonnummer på 8 cifre uden +45, mellemrum og tegn – ellers null. Numre, der begynder med 0 eller 1, findes ikke. */
export function danskNummer(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = String(v).replace(/[\s().\-]/g, "").replace(/^(?:\+|00)45(?=\d{8}$)/, "");
  return /^[2-9]\d{7}$/.test(t) ? t : null;
}

/** Agent 2, runde 1 (værktøjet aflever_side): hjemmesiden, hvorfor den er rigtig, hovednummeret og de bedste links. */
export const sideSvarSchema = z.object({
  hjemmeside: z.unknown().optional().transform((v) => {
    const d = domaene(v);
    return d && !hoererTil(d, FRIE_MAILDOMAENER) && !hoererTil(d, KONTAKTREGISTRE) && !hoererTil(d, IKKE_HJEMMESIDE) ? d : null;
  }),
  bekraeftet_af: z.unknown().optional().transform((v) => (v === "adresse" || v === "telefon" || v === "cvr" ? v : ("ingen" as const))),
  begrundelse: tekst(300).optional().default(null),
  /** Virksomhedens hovednummer, kun når det er et gyldigt dansk nummer på 8 cifre. */
  hovednummer: z.unknown().optional().transform(danskNummer),
  links,
  kontakt: z.unknown().optional().transform((v): KontaktSvar | null => {
    if (!v || typeof v !== "object") return null;
    const r = kontaktSvarSchema.safeParse(v);
    return r.success && r.data.navn ? r.data : null;
  }),
});
export type SideSvar = z.infer<typeof sideSvarSchema>;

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
    if (r["proeve"] === true) dele.unshift("Prøve");
    if (r["indgang"] === true && t("navn")) dele.push(INDGANG_TEKST);
    if (r["hjemmeside_gemt"] === true) dele.push("hjemmeside gemt");
    if (r["kontakt"] === "oprettet") dele.push(r["primaer"] === true ? "oprettet som primær kontakt" : "oprettet som kontakt");
    if (r["kontakt"] === "fandtes") dele.push("fandtes allerede");
    if (r["anledning_udfyldt"] === true) dele.push("anledning udfyldt");
    if (t("advarsel")) dele.push(`Advarsel: ${t("advarsel")}`);
    return dele.join(" · ");
  }
  return r["gemt"] === false ? "Emnet havde allerede et oplæg; det nye er ikke gemt" : "Oplæg gemt";
}

export const SIKKERHED_NAVN: Record<string, string> = { hoej: "Høj", middel: "Middel", lav: "Lav", ikke_fundet: "Ikke fundet" };

export type KendtKontakt = { navn: string | null; titel: string | null; telefon: string | null; mail: string | null };
export type ResultatDetaljer = {
  proeve: boolean;
  navn: string | null; titel: string | null; telefon: string | null; mail: string | null;
  sikkerhed: string | null; indgang: boolean;
  kilde_url: string | null; kilde_dato: string | null;
  oplysning: string | null; oplysning_dato: string | null; oplysning_url: string | null;
  advarsel: string | null;
  hjemmeside: string | null; hjemmeside_bekraeftet: boolean; hjemmeside_gemt: boolean;
  runder: number | null; bemaerkning: string | null;
  kendt: KendtKontakt | null;
  oplaeg: string | null;
};

/** Hele det gemte resultat til logvisningen. Links er altid http/https eller null. */
export function resultatDetaljer(r: Record<string, unknown> | null): ResultatDetaljer | null {
  if (!r) return null;
  const t = (k: string, kilde: Record<string, unknown> = r) => rens(kilde[k], 2000);
  const kendt = r["kendt_kontakt"] && typeof r["kendt_kontakt"] === "object" ? (r["kendt_kontakt"] as Record<string, unknown>) : null;
  return {
    proeve: r["proeve"] === true,
    navn: t("navn"), titel: t("titel"), telefon: t("telefon"), mail: t("mail"),
    sikkerhed: t("sikkerhed"), indgang: r["indgang"] === true,
    kilde_url: sikkerUrl(r["kilde_url"]), kilde_dato: t("kilde_dato"),
    oplysning: t("oplysning"), oplysning_dato: t("oplysning_dato"), oplysning_url: sikkerUrl(r["oplysning_url"]),
    advarsel: t("advarsel"),
    hjemmeside: domaene(r["hjemmeside"]), hjemmeside_bekraeftet: r["hjemmeside_bekraeftet"] === true, hjemmeside_gemt: r["hjemmeside_gemt"] === true,
    runder: typeof r["runder"] === "number" ? r["runder"] : null, bemaerkning: t("bemaerkning"),
    kendt: kendt ? { navn: t("navn", kendt), titel: t("titel", kendt), telefon: t("telefon", kendt), mail: t("mail", kendt) } : null,
    oplaeg: t("oplaeg"),
  };
}
