/**
 * Én aktiv kontaktliste pr. virksomhed: konflikttjek før virksomheder tilføjes til en liste.
 * Reglen håndhæves i databasen (trigger); her springes konflikterne over på forhånd,
 * så én konflikt aldrig vælter hele tilføjelsen. Bruges både i browseren og i serverfunktioner.
 */

export type KonfliktAarsag = "ikke_kontakt" | "intern_liste" | "dialog_ringeliste" | "ringeliste" | "pause" | "fejl";

export type ListeKonflikt = {
  company_id: string;
  aarsag: KonfliktAarsag;
  liste_navn: string | null;
  status: string | null;
};

export type Fordeling<T> = {
  /** Kan tilføjes (inkl. dem, der indsættes direkte på pause). */
  tilfoej: T[];
  /** Antal i `tilfoej`, der lander på pause, fordi virksomheden står på en egen liste. */
  paaPause: number;
  /** Springes over. */
  sprunget: ListeKonflikt[];
  /** Sprunget over, fordi de er i dialog på en ringeliste – admin kan vælge "Overtag alligevel". */
  overtagbare: T[];
};

/** Fordeler rækker efter konflikterne fra liste_konflikter. 'pause' blokerer ikke. */
export function fordelKonflikter<T extends { company_id: string }>(rows: T[], konflikter: ListeKonflikt[]): Fordeling<T> {
  const pr = new Map(konflikter.map((k) => [k.company_id, k]));
  const ud: Fordeling<T> = { tilfoej: [], paaPause: 0, sprunget: [], overtagbare: [] };
  const set = new Set<string>();
  for (const r of rows) {
    const k = pr.get(r.company_id);
    if (!k || k.aarsag === "pause") {
      ud.tilfoej.push(r);
      if (k && !set.has(r.company_id)) ud.paaPause++;
    } else {
      if (!set.has(r.company_id)) ud.sprunget.push(k);
      if (k.aarsag === "dialog_ringeliste") ud.overtagbare.push(r);
    }
    set.add(r.company_id);
  }
  return ud;
}

function aarsagTekst(k: ListeKonflikt): string {
  const navn = k.liste_navn ? ` "${k.liste_navn}"` : "";
  switch (k.aarsag) {
    case "ikke_kontakt":
      return "ønsker ikke kontakt";
    case "intern_liste":
      return `står på egen liste${navn}`;
    case "dialog_ringeliste":
      return `i dialog på ringelisten${navn}`;
    case "ringeliste":
      return `står på ringelisten${navn}`;
    default:
      return "kunne ikke tilføjes";
  }
}

/** Kort forklaring: "3 sprunget over: 2 står på ringelisten "X", 1 ønsker ikke kontakt". Tom tekst uden konflikter. */
export function konfliktTekst(sprunget: ListeKonflikt[]): string {
  if (!sprunget.length) return "";
  const antal = new Map<string, number>();
  for (const k of sprunget) {
    const t = aarsagTekst(k);
    antal.set(t, (antal.get(t) ?? 0) + 1);
  }
  const dele = [...antal.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n} ${t}`);
  return `${sprunget.length} sprunget over: ${dele.join(", ")}`;
}

/** Henter konflikter for virksomheder, der endnu ikke ligger på listen. */
export async function hentListeKonflikter(sb: any, listId: string, companyIds: string[]): Promise<ListeKonflikt[]> {
  const ids = [...new Set(companyIds)];
  const ud: ListeKonflikt[] = [];
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await sb.rpc("liste_konflikter", { _list: listId, _company_ids: ids.slice(i, i + 300) });
    if (error) throw new Error(error.message);
    ud.push(...((data ?? []) as ListeKonflikt[]));
  }
  return ud;
}

export type TilfoejResultat<T> = {
  tilfoejet: number;
  laaAllerede: number;
  paaPause: number;
  sprunget: ListeKonflikt[];
  overtagbare: T[];
  /** company_id for de rækker, der blev indsat. */
  indsatte: string[];
};

type ListeRaekke = { contact_list_id: string; company_id: string };

/**
 * Tilføjer rækker til en liste: tjekker konflikter først, tilføjer resten og fortæller, hvad der blev sprunget over.
 * Fejler en hel portion alligevel (fx samtidig ændring), indsættes dens rækker én ad gangen.
 * Med overtagDialog (kun admin/server) overtages også emner i dialog på en ringeliste.
 */
export async function tilfoejTilListe<T extends ListeRaekke>(
  sb: any,
  listId: string,
  rows: T[],
  opts: { overtagDialog?: boolean } = {},
): Promise<TilfoejResultat<T>> {
  const konflikter = await hentListeKonflikter(sb, listId, rows.map((r) => r.company_id));
  const f = fordelKonflikter(rows, konflikter);
  let klar: (T & { overtag_dialog?: boolean })[] = f.tilfoej;
  let sprunget = f.sprunget;
  let overtagbare = f.overtagbare;
  if (opts.overtagDialog && overtagbare.length) {
    klar = [...klar, ...overtagbare.map((r) => ({ ...r, overtag_dialog: true }))];
    sprunget = sprunget.filter((k) => k.aarsag !== "dialog_ringeliste");
    overtagbare = [];
  }
  const indsatte: string[] = [];
  let paaPause = 0;
  const upsert = (del: unknown[]) =>
    sb
      .from("contact_list_assignments")
      .upsert(del, { onConflict: "contact_list_id,company_id", ignoreDuplicates: true })
      .select("company_id, overtaget_at");
  const noter = (data: any[] | null) => {
    for (const r of data ?? []) {
      indsatte.push(r.company_id);
      if (r.overtaget_at) paaPause++;
    }
  };
  for (let i = 0; i < klar.length; i += 200) {
    const del = klar.slice(i, i + 200);
    const { data, error } = await upsert(del);
    if (!error) {
      noter(data);
      continue;
    }
    for (const r of del) {
      const en = await upsert([r]);
      if (en.error) sprunget = [...sprunget, { company_id: r.company_id, aarsag: "fejl", liste_navn: null, status: en.error.message }];
      else noter(en.data);
    }
  }
  const forsoegt = new Set(klar.map((r) => r.company_id)).size;
  const fejlet = sprunget.filter((k) => k.aarsag === "fejl").length;
  return {
    tilfoejet: indsatte.length,
    laaAllerede: Math.max(0, forsoegt - indsatte.length - fejlet),
    paaPause,
    sprunget,
    overtagbare,
    indsatte,
  };
}

/** "12 tilføjet, 3 lå allerede på listen, heraf 2 på pause (står på egen liste)". */
export function resultatTekst(r: Pick<TilfoejResultat<unknown>, "tilfoejet" | "laaAllerede" | "paaPause">): string {
  const dele = [`${r.tilfoejet} tilføjet`];
  if (r.laaAllerede) dele.push(`${r.laaAllerede} lå allerede på listen`);
  let t = dele.join(", ");
  if (r.paaPause) t += ` (heraf ${r.paaPause} på pause, fordi de står på en egen liste)`;
  return t;
}
