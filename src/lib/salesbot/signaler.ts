/**
 * Signaler = grunde til at ringe. De kommer fra CVR (beregnet her i koden) eller fra nyheder (agent 1B).
 * Styrken beregnes ALTID her og gemmes aldrig: en model må levere type, dato og kilde, men aldrig styrken.
 *
 * Stærkt: flytning, nyt domicil, ombygning, ny afdeling eller sammenlægning, som IKKE er sket endnu.
 * Middel: stærk vækst, ny ansvarlig, opkøb/fusion, eller flyttet/åbnet inden for de seneste 2 måneder.
 * Intet:  flyttet for mere end 2 måneder siden, størrelse alene, jubilæum, pris, regnskab, støj og for gamle kilder.
 * A = ét stærkt eller to FORSKELLIGE slags middel. B = ét middel.
 */

export type SignalKilde = "nyhed" | "cvr";
export type Signal = {
  id: string;
  company_id?: string | null;
  cvr: string | null;
  p_nummer: string | null;
  navn?: string | null;
  type: string;
  /** Hvornår det sker eller skete. Kan være ukendt. */
  haendelse_dato: string | null;
  /** true = ikke sket endnu, false = sket, null = ukendt. En dato går altid forud. */
  planlagt: boolean | null;
  kilde: SignalKilde;
  kilde_url: string | null;
  kilde_dato: string | null;
  tekst: string;
  data?: Record<string, unknown> | null;
  vurdering: "god" | "stoej";
  oprettet_at: string;
};
export type Styrke = "staerk" | "middel" | "intet";
export type Klasse = "A" | "B";

/** Alt, der handler om stedet, er én slags: en flytning fra en nyhed og samme flytning fra CVR tæller én gang. */
export const STED_TYPER = ["flytning", "nyt_domicil", "ombygning", "ny_afdeling", "sammenlaegning"];
const BYGGERI = ["nyt_domicil", "ombygning"];
const MIDDEL_TYPER = ["ny_ansvarlig", "opkoeb"];
export const VAEKST_PCT = 30;
export const VAEKST_ANTAL = 10;

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export function maanederFoer(idag: string, n: number): string {
  const d = new Date(`${idag}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return ymd(d);
}

/** Stærk vækst: mindst 30 % OG mindst 10 flere ansatte. */
export function erVaekst(fra: number | null | undefined, til: number | null | undefined): boolean {
  if (fra == null || til == null || !(fra > 0)) return false;
  return til - fra >= VAEKST_ANTAL && til * 100 >= fra * (100 + VAEKST_PCT);
}

export const signalGruppe = (type: string): string => (STED_TYPER.includes(type) ? "sted" : type);

/** Kilden har ingen dato ("dato ukendt"): signalet kan højst tælle som middel, og emnet kan højst blive B. */
export const udenKildedato = (s: Pick<Signal, "kilde_dato">): boolean => !s.kilde_dato;

export function signalStyrke(s: Signal, idag: string): Styrke {
  if (s.vurdering === "stoej") return "intet";
  const sted = STED_TYPER.includes(s.type);
  // En dato afgør det altid; uden dato tæller kun det, der tydeligt er planlagt.
  const kommende = sted && (s.haendelse_dato ? s.haendelse_dato > idag : s.planlagt === true);
  // Kilden må højst være 6 måneder gammel – 12 ved byggeri, der ikke er færdigt. Uden dato på kilden kan alderen ikke
  // kontrolleres: signalet tæller da højst som middel.
  const maks = kommende && BYGGERI.includes(s.type) ? 12 : 6;
  if (s.kilde_dato && s.kilde_dato < maanederFoer(idag, maks)) return "intet";
  const loft = (st: Styrke): Styrke => (udenKildedato(s) && st === "staerk" ? "middel" : st);
  if (sted) {
    if (kommende) return loft("staerk");
    return s.haendelse_dato && s.haendelse_dato >= maanederFoer(idag, 2) ? "middel" : "intet";
  }
  if (s.type === "vaekst") {
    const d = s.data ?? {};
    return erVaekst(Number(d["fra"]), Number(d["til"])) ? "middel" : "intet";
  }
  return MIDDEL_TYPER.includes(s.type) ? "middel" : "intet";
}

/** Klassen for et emne ud fra dets signaler, og de signaler der tæller (stærkeste og nyeste først). */
export function emneKlasse(signaler: Signal[], idag: string): { klasse: Klasse | null; taeller: Signal[] } {
  const med = signaler.map((s) => ({ s, styrke: signalStyrke(s, idag) })).filter((x) => x.styrke !== "intet");
  med.sort((a, b) => Number(b.styrke === "staerk") - Number(a.styrke === "staerk") || Number(udenKildedato(a.s)) - Number(udenKildedato(b.s)) || b.s.oprettet_at.localeCompare(a.s.oprettet_at));
  const taeller = med.map((x) => x.s);
  if (med.some((x) => x.styrke === "staerk")) return { klasse: "A", taeller };
  // To forskellige slags giver kun A, når begge har en dateret kilde: et fund med "dato ukendt" kan højst give B.
  const daterede = new Set(med.filter((x) => !udenKildedato(x.s)).map((x) => signalGruppe(x.s.type)));
  return { klasse: daterede.size >= 2 ? "A" : med.length ? "B" : null, taeller };
}

export type SignalEmne = {
  /** P-nummer, når signalet kender adressen; ellers må den findes ud fra CVR-nummeret. */
  p: string | null;
  cvr: string;
  klasse: Klasse;
  signaler: Signal[];
  /** Hvornår emnet senest fik et signal, der tæller. */
  nyeste: string;
};

/**
 * Samler signaler til emner. Et emne er adressen (P-nummeret). Signaler, der kun kender CVR-nummeret, lægges på
 * virksomhedens adresser med signal – eller danner ét emne for CVR-nummeret, når ingen adresse har et signal.
 * Signaler uden både CVR- og P-nummer er ikke fundet endnu og giver intet emne.
 */
export function samlEmner(signaler: Signal[], idag: string): SignalEmne[] {
  const prP = new Map<string, Signal[]>();
  const prCvr = new Map<string, Signal[]>();
  for (const s of signaler) {
    if (!s.cvr) continue;
    const m = s.p_nummer ? prP : prCvr;
    const n = s.p_nummer ?? s.cvr;
    m.set(n, [...(m.get(n) ?? []), s]);
  }
  const grupper: { p: string | null; cvr: string; liste: Signal[] }[] = [];
  const cvrMedP = new Set<string>();
  for (const [p, liste] of prP) {
    const cvr = liste[0]?.cvr ?? "";
    cvrMedP.add(cvr);
    grupper.push({ p, cvr, liste: [...liste, ...(prCvr.get(cvr) ?? [])] });
  }
  for (const [cvr, liste] of prCvr) if (!cvrMedP.has(cvr)) grupper.push({ p: null, cvr, liste });
  const ud: SignalEmne[] = [];
  for (const g of grupper) {
    const { klasse, taeller } = emneKlasse(g.liste, idag);
    if (!klasse) continue;
    ud.push({ p: g.p, cvr: g.cvr, klasse, signaler: taeller, nyeste: taeller.map((s) => s.oprettet_at).sort().at(-1) ?? "" });
  }
  return ud.sort((a, b) => b.nyeste.localeCompare(a.nyeste));
}

/** Grunden i én almindelig sætning: det stærkeste signal, og det andet når to forskellige slags tilsammen gør emnet oplagt. */
export function grundTekst(taeller: Signal[]): string {
  const foerste = taeller[0];
  if (!foerste) return "";
  const rens = (t: string) => t.trim().replace(/[.\s]+$/, "");
  const anden = taeller.find((s) => signalGruppe(s.type) !== signalGruppe(foerste.type));
  return anden ? `${rens(foerste.tekst)}. Desuden: ${rens(anden.tekst).replace(/^./, (c) => c.toLowerCase())}.` : `${rens(foerste.tekst)}.`;
}

/* ---------- Signaler fra CVR (ingen model) ---------- */

export type CvrKandidat = {
  p: string;
  cvr: string;
  navn: string | null;
  by: string | null;
  synced_at: string | null;
  startdato: string | null;
  flyttet: string | null;
  /** Kun præcise tal; et interval bliver aldrig til et tal. */
  ansatte: number | null;
  foer: number | null;
  serie: string | null;
  periode: string | null;
  foer_periode: string | null;
  /** Virksomhedens samlede tal på tværs af dens aktive adresser. */
  cvr_enheder: number;
  cvr_nu: number | null;
  cvr_foer: number | null;
  /** true = alle virksomhedens adresser har både et nyt og et gammelt præcist tal. */
  cvr_kendt: boolean;
};
export type NytSignal = Omit<Signal, "id" | "oprettet_at" | "vurdering"> & { noegle: string };

const MAANEDER = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
export const danskDag = (d: string): string => `${Number(d.slice(8, 10))}. ${MAANEDER[Number(d.slice(5, 7)) - 1] ?? ""} ${d.slice(0, 4)}`;
const cvrLink = (p: string) => `https://datacvr.virk.dk/enhed/produktionsenhed/${p}`;

/**
 * Signaler alene ud fra CVR: flyttet eller åbnet inden for de seneste 2 måneder, og stærk vækst på samme serie.
 * En vækst tæller ikke, når den blot skyldes, at ansatte er flyttet fra en anden af virksomhedens egne adresser:
 * kendes alle adressers tal, skal hele virksomheden også være vokset med mindst 10. Kendes de ikke, mærkes signalet.
 */
export function cvrSignaler(k: CvrKandidat, idag: string): NytSignal[] {
  const ud: NytSignal[] = [];
  const graense = maanederFoer(idag, 2);
  const nylig = (d: string | null): d is string => !!d && d >= graense && d <= idag;
  const faelles = { company_id: null, cvr: k.cvr, p_nummer: k.p, navn: k.navn, planlagt: false, kilde: "cvr" as const, kilde_url: cvrLink(k.p) };
  const sted = k.by ? ` i ${k.by}` : "";
  if (nylig(k.flyttet)) {
    ud.push({ ...faelles, type: "flytning", haendelse_dato: k.flyttet, kilde_dato: k.flyttet, tekst: `Flyttet til ny adresse${sted} den ${danskDag(k.flyttet)}`, data: {}, noegle: `cvr|${k.p}|flytning|${k.flyttet}` });
  } else if (nylig(k.startdato)) {
    const hvad = k.cvr_enheder > 1 ? "Ny afdeling" : "Ny adresse";
    ud.push({ ...faelles, type: "ny_afdeling", haendelse_dato: k.startdato, kilde_dato: k.startdato, tekst: `${hvad}${sted} registreret den ${danskDag(k.startdato)}`, data: {}, noegle: `cvr|${k.p}|ny_afdeling|${k.startdato}` });
  }
  if (k.serie && erVaekst(k.foer, k.ansatte)) {
    const flere = k.cvr_enheder > 1;
    const internFlytning = flere && k.cvr_kendt && (k.cvr_nu ?? 0) - (k.cvr_foer ?? 0) < VAEKST_ANTAL;
    if (!internFlytning) {
      const dato = (k.synced_at ?? "").slice(0, 10) || idag;
      ud.push({
        ...faelles, type: "vaekst", haendelse_dato: null, kilde_dato: dato, tekst: `Vokset fra ${k.foer} til ${k.ansatte} ansatte på et år`,
        data: { fra: k.foer, til: k.ansatte, serie: k.serie, periode: k.periode, foer_periode: k.foer_periode, cvr_tjekket: !flere || k.cvr_kendt },
        noegle: `cvr|${k.p}|vaekst|${k.periode ?? dato}`,
      });
    }
  }
  return ud;
}
