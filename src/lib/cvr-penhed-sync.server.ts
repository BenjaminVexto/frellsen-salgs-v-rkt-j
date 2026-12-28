/**
 * Server-only helper: synkroniserer CVR-produktionsenheder (P-enheder)
 * for en liste af CVR-numre ind i public.cvr_penheder.
 *
 * Bruges af worker-endpointet /api/public/hooks/process-penhed-sync.
 *
 * Vigtigt: CVR-API'et paginéres med from/size. Store virksomheder
 * (fx Novo Nordisk) har flere hundrede P-enheder, så vi henter i sider
 * af 200 indtil vi får færre end 200 hits — med et loft på from=2000.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { beskaeftigelse, parseIntervalKode, senesteFlytning, startdato } from "@/lib/cvr-penhed-felter";

export { parseIntervalKode };

const CVR_VIRKSOMHED_URL =
  "http://distribution.virk.dk/cvr-permanent/virksomhed/_search";

const CVR_PENHED_URL =
  "http://distribution.virk.dk/cvr-permanent/produktionsenhed/_search";

const CVR_CHUNK = 25;
const PAGE_SIZE = 200;
const MAX_FROM = 2000;

function pickLatest<
  T extends { periode?: { gyldigTil?: string | null; gyldigFra?: string | null } },
>(arr: T[] | undefined | null): T | null {
  if (!arr || !arr.length) return null;
  const active = arr.filter((x) => !x?.periode?.gyldigTil);
  const list = active.length ? active : arr;
  return (
    [...list].sort((a, b) => {
      const da = a?.periode?.gyldigFra ?? "";
      const db = b?.periode?.gyldigFra ?? "";
      return db.localeCompare(da);
    })[0] ?? null
  );
}

type PenhedRow = {
  p_number: string;
  cvr: string;
  name: string | null;
  address: string | null;
  zip: string | null;
  city: string | null;
  branch_code: string | null;
  status: string | null;
  is_active: boolean;
  synced_at: string;
  ansatte_interval: string | null;
  ansatte_praecis: number | null;
  ansatte_estimat: number | null;
  beskaeftigelse_periode: string | null;
  ansatte_serie: string | null;
  ansatte_foer: number | null;
  ansatte_foer_interval: string | null;
  ansatte_foer_periode: string | null;
  startdato: string | null;
  flyttet_dato: string | null;
  reklamebeskyttet: boolean | null;
  reklame_tjekket_at: string | null;
};

function mapPenhed(p: any, syncedAt: string): PenhedRow | null {
  const pNumber = p?.pNummer != null ? String(p.pNummer) : "";
  // CVR-relationen ligger i virksomhedsrelation[] / metadata, ikke som et
  // fladt virksomhedCvrNummer-felt.
  const relLatest = pickLatest<any>(p?.virksomhedsrelation);
  const cvrNum =
    p?.produktionsEnhedMetadata?.nyesteCvrNummerRelation ??
    relLatest?.cvrNummer ??
    null;
  const cvr = cvrNum != null ? String(cvrNum) : "";
  if (!pNumber || !cvr) return null;

  const addr =
    pickLatest<any>(p?.beliggenhedsadresse) ?? p?.beliggenhedsadresse?.[0] ?? null;
  const vejnavn = addr?.vejnavn ?? "";
  const husnr = addr?.husnummerFra != null ? String(addr.husnummerFra) : "";
  const bogstavFra = addr?.bogstavFra ?? "";
  const etage = addr?.etage ? `, ${addr.etage}.` : "";
  const address = vejnavn ? `${vejnavn} ${husnr}${bogstavFra}${etage}`.trim() : null;

  const navnEntry = pickLatest<any>(p?.navne) ?? p?.navne?.[p?.navne?.length - 1] ?? null;
  const branch = pickLatest<any>(p?.hovedbranche);

  return {
    p_number: pNumber,
    cvr,
    name: navnEntry?.navn ?? null,
    address,
    zip: addr?.postnummer != null ? String(addr.postnummer) : null,
    city: addr?.postdistrikt ?? null,
    branch_code:
      branch?.branchekode != null ? String(branch.branchekode) : null,
    status: p?.produktionsEnhedMetadata?.sammensatStatus ?? null,
    is_active: true,
    synced_at: syncedAt,
    ...beskaeftigelse(p),
    startdato: startdato(p?.livsforloeb),
    flyttet_dato: senesteFlytning(p?.beliggenhedsadresse),
    // CVR har reklamebeskyttelse både på P-enheden (her) og på virksomheden (gemmes pr. CVR i cvr_penhed_sync_status).
    reklamebeskyttet: typeof p?.reklamebeskyttet === "boolean" ? p.reklamebeskyttet : null,
    reklame_tjekket_at: typeof p?.reklamebeskyttet === "boolean" ? syncedAt : null,
  };
}

/**
 * Virksomhedens egne oplysninger pr. CVR: reklamebeskyttelse, status og hovedbranche.
 * En fejl her må aldrig vælte synkroniseringen af P-enhederne: felterne bliver da stående som "ikke tjekket".
 */
async function gemVirksomhedsfelter(cvrInts: number[], auth: string, tjekket: string): Promise<void> {
  try {
    const res = await fetch(CVR_VIRKSOMHED_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        _source: [
          "Vrvirksomhed.cvrNummer",
          "Vrvirksomhed.reklamebeskyttet",
          "Vrvirksomhed.virksomhedMetadata.sammensatStatus",
          "Vrvirksomhed.virksomhedMetadata.nyesteHovedbranche.branchekode",
        ],
        query: { terms: { "Vrvirksomhed.cvrNummer": cvrInts } },
        size: cvrInts.length,
      }),
    });
    if (!res.ok) return;
    const json: any = await res.json();
    const rows = ((json?.hits?.hits ?? []) as any[])
      .map((h) => h?._source?.Vrvirksomhed)
      .filter((v) => v?.cvrNummer != null)
      .map((v) => ({
        cvr: String(v.cvrNummer).padStart(8, "0"),
        reklamebeskyttet: typeof v.reklamebeskyttet === "boolean" ? v.reklamebeskyttet : null,
        reklame_tjekket_at: typeof v.reklamebeskyttet === "boolean" ? tjekket : null,
        cvr_status: v.virksomhedMetadata?.sammensatStatus ?? null,
        branchekode: v.virksomhedMetadata?.nyesteHovedbranche?.branchekode != null ? String(v.virksomhedMetadata.nyesteHovedbranche.branchekode) : null,
      }));
    if (rows.length) await supabaseAdmin.from("cvr_penhed_sync_status").upsert(rows as any, { onConflict: "cvr" });
  } catch {
    // Bevidst tavs: se kommentaren ovenfor.
  }
}

export async function syncPenhederByCvrs(
  cvrs: string[],
): Promise<{ synced: number; perCvr: Record<string, number>; error?: string }> {
  if (!cvrs.length) return { synced: 0, perCvr: {} };

  const user = process.env.CVR_USERNAME;
  const pass = process.env.CVR_PASSWORD;
  if (!user || !pass) return { synced: 0, perCvr: {}, error: "CVR credentials mangler" };
  const auth = Buffer.from(`${user}:${pass}`).toString("base64");

  const clean = Array.from(
    new Set(cvrs.map((c) => String(c ?? "").trim()).filter((c) => /^\d{8}$/.test(c))),
  );
  if (!clean.length) return { synced: 0, perCvr: {} };

  let synced = 0;
  // Antal synkede P-enheder pr. CVR — bruges til statustabellen.
  const perCvr: Record<string, number> = {};

  for (let i = 0; i < clean.length; i += CVR_CHUNK) {
    const slice = clean.slice(i, i + CVR_CHUNK);
    const sliceCounts = new Map<string, number>(slice.map((c) => [c, 0]));
    const cvrInts = slice.map((c) => parseInt(c, 10));
    const syncedAt = new Date().toISOString();
    const rows = new Map<string, PenhedRow>();

    for (let from = 0; from <= MAX_FROM; from += PAGE_SIZE) {
      const payload = {
        _source: [
          "VrproduktionsEnhed.pNummer",
          "VrproduktionsEnhed.virksomhedsrelation",
          "VrproduktionsEnhed.produktionsEnhedMetadata.nyesteCvrNummerRelation",
          "VrproduktionsEnhed.produktionsEnhedMetadata.sammensatStatus",
          "VrproduktionsEnhed.navne",
          "VrproduktionsEnhed.beliggenhedsadresse",
          "VrproduktionsEnhed.hovedbranche",
          "VrproduktionsEnhed.livsforloeb",
          "VrproduktionsEnhed.reklamebeskyttet",
          "VrproduktionsEnhed.aarsbeskaeftigelse",
          "VrproduktionsEnhed.kvartalsbeskaeftigelse",
          "VrproduktionsEnhed.maanedsbeskaeftigelse",
          "VrproduktionsEnhed.erstMaanedsbeskaeftigelse",
        ],
        query: {
          bool: {
            must: [
              {
                terms: {
                  "VrproduktionsEnhed.virksomhedsrelation.cvrNummer": cvrInts,
                },
              },
              {
                match: {
                  "VrproduktionsEnhed.produktionsEnhedMetadata.sammensatStatus":
                    "Aktiv",
                },
              },
            ],
          },
        },
        from,
        size: PAGE_SIZE,
      };

      const res = await fetch(CVR_PENHED_URL, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        return {
          synced,
          perCvr,
          error: `CVR-API fejl ${res.status}: ${res.statusText}`,
        };
      }
      const json: any = await res.json();
      const hits: any[] = json?.hits?.hits ?? [];
      const sliceSet = new Set(slice);
      for (const hit of hits) {
        const mapped = mapPenhed(hit?._source?.VrproduktionsEnhed, syncedAt);
        if (mapped && !sliceSet.has(mapped.cvr)) continue;
        if (mapped) rows.set(mapped.p_number, mapped);

      }
      if (hits.length < PAGE_SIZE) break;
    }

    const list = Array.from(rows.values());
    if (list.length) {
      const { error: upErr } = await supabaseAdmin
        .from("cvr_penheder")
        .upsert(list as any, { onConflict: "p_number", ignoreDuplicates: false });
      if (upErr) return { synced, perCvr, error: `Upsert fejl: ${upErr.message}` };
      synced += list.length;
      for (const r of list) {
        sliceCounts.set(r.cvr, (sliceCounts.get(r.cvr) ?? 0) + 1);
      }
    }

    // Luk P-enheder der ikke længere returneres for disse CVR-numre.
    const seen = list.map((r) => r.p_number);
    let deactivate = supabaseAdmin
      .from("cvr_penheder")
      .update({ is_active: false, synced_at: syncedAt })
      .in("cvr", slice)
      .eq("is_active", true);
    if (seen.length) {
      deactivate = deactivate.not(
        "p_number",
        "in",
        `(${seen.map((p) => `"${p}"`).join(",")})`,
      );
    }
    const { error: deErr } = await deactivate;
    if (deErr) return { synced, perCvr, error: `Deaktivering fejl: ${deErr.message}` };
    for (const [c, n] of sliceCounts) perCvr[c] = n;
    await gemVirksomhedsfelter(cvrInts, auth, syncedAt);
  }

  // Auto-kobling (kun entydige match; manuelle/afviste røres aldrig)
  await supabaseAdmin.rpc("auto_link_penheder" as any, { _cvrs: clean } as any);
  return { synced, perCvr };
}
