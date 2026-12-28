-- Forslag ved afdelinger uden aktiv kundestatus følger den hidtidige regel (±4, lokation uden kobling).
CREATE OR REPLACE FUNCTION public._penhed_sted(_cvr text DEFAULT NULL)
RETURNS TABLE(p_nummer text, cvr text, penhed_adresse text, penhed_zip text, penhed_city text, ansatte integer,
              afdeling_nr integer, location_id uuid, visma_delivery_no text, lokation_adresse text, lokation_zip text,
              lokation_status text, company_id uuid, company_name text, husnr_afstand integer,
              klasse text, grund text, rang integer, offentlig boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET jit TO 'off'
AS $function$
DECLARE q text := $q$
  WITH l0 AS MATERIALIZED (
    SELECT lo.id AS lid, lo.afdeling_nr AS afd, lo.visma_delivery_no::text AS knr, lo.address AS ladr, lo.zip AS lzip,
           lo.customer_type::text AS ct, lo.sidste_forbrugskoeb AS koeb, c.id AS cid, c.name::text AS cname,
           public.cvr_norm(c.cvr) AS ccvr,
           left(btrim(lower(translate(lo.address, 'éèÉÈ', 'eeee'))), 2) AS l2
    FROM companies c JOIN locations lo ON lo.company_id = c.id
    WHERE c.afloest_af_company_id IS NULL AND public.cvr_norm(c.cvr) IS NOT NULL
      AND lo.visma_delivery_no IS NOT NULL /*C*/
  ), p0 AS MATERIALIZED (
    -- Billig forfiltrering (samme CVR + samme to første tegn), så adresserne kun tolkes for mulige par.
    SELECT cp.p_number AS pnr, cp.cvr AS pcvr, cp.address AS padr, cp.zip AS pzip, cp.city AS pcity,
           COALESCE(cp.ansatte_praecis, cp.ansatte_estimat)::int AS ans,
           left(btrim(lower(translate(cp.address, 'éèÉÈ', 'eeee'))), 2) AS p2
    FROM cvr_penheder cp
    WHERE cp.is_active AND cp.cvr IN (SELECT l0.ccvr FROM l0)
      AND NOT EXISTS (SELECT 1 FROM penhed_ikke_relevant ir WHERE ir.p_nummer = cp.p_number)
  ), par AS MATERIALIZED (
    SELECT p0.pnr, l0.lid
    FROM p0 JOIN l0 ON l0.ccvr = p0.pcvr AND l0.l2 = p0.p2
    WHERE NOT EXISTS (SELECT 1 FROM location_pnr_link x WHERE x.p_nummer = p0.pnr AND x.afdeling_nr = l0.afd
                        AND x.kilde IN ('auto','manuel','indirekte'))
  ), pn AS MATERIALIZED (
    SELECT s.*, NULLIF(btrim(regexp_replace((s.d)[1], '[.\s]+$', '')), '') AS pv,
           CASE WHEN length((s.d)[2]) <= 6 THEN ((s.d)[2])::int END AS pnr_tal
    FROM (SELECT p0.*, public.addr_n_del(p0.padr) AS d FROM p0 WHERE p0.pnr IN (SELECT par.pnr FROM par)) s
  ), ln AS MATERIALIZED (
    SELECT s.*, NULLIF(btrim(regexp_replace((s.d)[1], '[.\s]+$', '')), '') AS lv,
           CASE WHEN length((s.d)[2]) <= 6 THEN ((s.d)[2])::int END AS lnr_tal
    FROM (SELECT l0.*, public.addr_n_del(l0.ladr) AS d FROM l0 WHERE l0.lid IN (SELECT par.lid FROM par)) s
  ), k AS MATERIALIZED (
    SELECT pn.pnr, pn.pcvr, pn.padr, pn.pzip, pn.pcity, pn.ans,
           ln.lid, ln.afd, ln.knr, ln.ladr, ln.lzip, ln.ct, ln.koeb, ln.cid, ln.cname,
           (ln.lzip = pn.pzip) AS sz, abs(pn.pnr_tal - ln.lnr_tal) AS afst,
           COALESCE(ln.ct IN ('aktiv_kunde','servicekunde','sovende_kunde'), false) AS stat_ok
    FROM par JOIN pn ON pn.pnr = par.pnr JOIN ln ON ln.lid = par.lid
    WHERE pn.pv = ln.lv AND pn.pnr_tal IS NOT NULL AND ln.lnr_tal IS NOT NULL
      AND (ln.lzip = pn.pzip OR pn.pnr_tal = ln.lnr_tal)
  ), off AS MATERIALIZED (
    -- Hele CVR-nummeret er offentligt, hvis blot én konto eller CVR-navnet siger det
    -- (fælles regel is_offentlig_kunde + KPG3 40/45 + CVR's virksomhedsform).
    SELECT public.cvr_norm(c.cvr) AS ocvr FROM companies c
     WHERE c.afloest_af_company_id IS NULL AND public.cvr_norm(c.cvr) IN (SELECT k.pcvr FROM k)
       AND (public.is_offentlig_kunde(c.name::text, c.main_branch_code::text, c.is_public, c.institution_type)
            OR btrim(COALESCE(c.customer_segment_3, '')) LIKE '40 [%'
            OR btrim(COALESCE(c.customer_segment_3, '')) LIKE '45 [%')
    UNION
    SELECT e.cvr FROM cvr_enhed e
     WHERE e.cvr IN (SELECT k.pcvr FROM k)
       AND (public.is_offentlig_kunde(e.cvr_navn, e.branchekode, false, NULL)
            OR e.virksomhedsform IN ('Primærkommune','Region','Amtskommune','Statslig administrativ enhed',
                                     'Selvstændig offentlig virksomhed eller dattervirksomhed heraf'))
  ), k2 AS (
    SELECT k.*, (k.pcvr IN (SELECT off.ocvr FROM off)) AS offl,
      -- Brugerens valg går forud: fjernet kobling, "Ikke samme sted" eller afvist forslag i afdelingen.
      (EXISTS (SELECT 1 FROM location_pnr_link x WHERE x.p_nummer = k.pnr AND x.afdeling_nr = k.afd AND x.kilde = 'afvist')
        OR EXISTS (SELECT 1 FROM penhed_forslag_afvist a JOIN locations la ON la.id = a.location_id
                    WHERE a.p_nummer = k.pnr AND la.afdeling_nr = k.afd)) AS blok,
      (EXISTS (SELECT 1 FROM location_pnr_link x WHERE x.p_nummer = k.pnr AND x.location_id = k.lid AND x.kilde = 'afvist')
        OR EXISTS (SELECT 1 FROM penhed_forslag_afvist a WHERE a.p_nummer = k.pnr AND a.location_id = k.lid)) AS afvist,
      NOT EXISTS (SELECT 1 FROM location_pnr_link x WHERE x.location_id = k.lid AND x.kilde IN ('auto','manuel')) AS ledig
    FROM k
  ), k3 AS (
    SELECT k2.*, (k2.sz AND k2.stat_ok AND NOT k2.blok AND k2.afst <= CASE WHEN k2.offl THEN 0 ELSE 30 END) AS kan
    FROM k2
  ), k4 AS (
    SELECT k3.*,
      row_number() OVER (PARTITION BY k3.pnr, k3.afd ORDER BY k3.kan DESC, k3.afst, k3.koeb DESC NULLS LAST, k3.lid) AS rn,
      bool_or(k3.kan) OVER (PARTITION BY k3.pnr, k3.afd) AS samlet
    FROM k3
  ), k5 AS (
    SELECT k4.*, CASE WHEN k4.samlet AND k4.rn = 1 THEN 'samme' WHEN NOT k4.samlet AND NOT k4.afvist
                          -- Afdelinger uden aktiv kundestatus foreslås kun efter den hidtidige regel (±4, lokation uden kobling).
                          AND (NOT k4.sz OR k4.stat_ok OR (k4.afst <= 4 AND k4.ledig)) THEN 'forslag' END AS kl
    FROM k4
  ), ud AS (
    SELECT k5.*, row_number() OVER (PARTITION BY k5.pnr, k5.afd, k5.kl
                   ORDER BY k5.sz DESC, k5.afst, k5.stat_ok DESC, k5.koeb DESC NULLS LAST, k5.lid) AS frang
    FROM k5 WHERE k5.kl IS NOT NULL
  )
  SELECT ud.pnr, ud.pcvr, ud.padr, ud.pzip, ud.pcity, ud.ans, ud.afd, ud.lid, ud.knr, ud.ladr, ud.lzip, ud.ct, ud.cid, ud.cname,
         ud.afst, ud.kl,
         CASE WHEN ud.kl = 'samme' THEN NULL
              WHEN NOT ud.sz THEN 'postnr'
              WHEN NOT ud.stat_ok THEN 'status'
              WHEN ud.offl AND ud.afst > 0 THEN 'offentlig'
              WHEN ud.afst > 30 THEN 'afstand'
              ELSE 'fravalgt' END,
         ud.frang::int, ud.offl
  FROM ud WHERE ud.kl = 'samme' OR ud.frang <= 3
$q$;
BEGIN
  IF _cvr IS NULL THEN
    RETURN QUERY EXECUTE q;
  ELSE
    RETURN QUERY EXECUTE replace(q, '/*C*/', 'AND public.cvr_norm(c.cvr) = $1') USING _cvr;
  END IF;
END $function$;
