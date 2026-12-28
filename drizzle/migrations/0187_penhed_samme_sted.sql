-- "Samme afdeling": P-enheder på samme vej som en afdeling, vi leverer til, regnes som dækket.
-- Reglen BEREGNES her (ét sted) og skrives aldrig i location_pnr_link. Kun tilføjelser: de gamle
-- funktioner og views er uændrede, så det publicerede CRM kører videre som før.

ALTER TABLE public.penhed_handling_log DROP CONSTRAINT penhed_handling_log_handling_check;
ALTER TABLE public.penhed_handling_log ADD CONSTRAINT penhed_handling_log_handling_check
  CHECK (handling = ANY (ARRAY['kobl','fjern_kobling','ikke_relevant','fortryd_ikke_relevant','indirekte','fortryd_indirekte','afvis_forslag','ikke_samme_sted']));

CREATE FUNCTION public._penhed_sted(_cvr text DEFAULT NULL)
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
        OR EXISTS (SELECT 1 FROM penhed_forslag_afvist a WHERE a.p_nummer = k.pnr AND a.location_id = k.lid)) AS afvist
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
    SELECT k4.*, CASE WHEN k4.samlet AND k4.rn = 1 THEN 'samme' WHEN NOT k4.samlet AND NOT k4.afvist THEN 'forslag' END AS kl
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
REVOKE ALL ON FUNCTION public._penhed_sted(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._penhed_sted(text) TO service_role;

-- Adgangsstyret indgang: telemarketing spærret, kun egne afdelinger (my_afdelinger).
CREATE FUNCTION public.penhed_sted(_cvr text DEFAULT NULL)
RETURNS TABLE(p_nummer text, cvr text, penhed_adresse text, penhed_zip text, penhed_city text, ansatte integer,
              afdeling_nr integer, location_id uuid, visma_delivery_no text, lokation_adresse text, lokation_zip text,
              lokation_status text, company_id uuid, company_name text, husnr_afstand integer,
              klasse text, grund text, rang integer, offentlig boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF public.er_telemarketing() OR NOT public.er_crm_bruger() THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501'; END IF;
  IF _cvr IS NOT NULL AND public.cvr_norm(_cvr) IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT s.* FROM public._penhed_sted(public.cvr_norm(_cvr)) s
               WHERE s.afdeling_nr = ANY ((SELECT public.my_afdelinger())::int[]);
END $function$;
REVOKE ALL ON FUNCTION public.penhed_sted(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.penhed_sted(text) TO authenticated, service_role;

-- Forslag ("Muligt match"): de nye med samme CVR + de hidtidige for konti uden CVR (uændrede).
CREATE FUNCTION public.penhed_koblingsforslag_v2(_cvr text DEFAULT NULL)
RETURNS TABLE(p_nummer text, cvr text, penhed_adresse text, penhed_zip text, penhed_city text, ansatte integer,
              afdeling_nr integer, location_id uuid, visma_delivery_no text, lokation_adresse text, company_id uuid,
              company_name text, samme_cvr boolean, husnr_afstand integer, grund text, lokation_zip text)
LANGUAGE sql STABLE SET search_path TO 'public' SET statement_timeout TO '60s'
AS $function$
  WITH s AS MATERIALIZED (SELECT * FROM public.penhed_sted(_cvr))
  SELECT s.p_nummer, s.cvr, s.penhed_adresse, s.penhed_zip, s.penhed_city, s.ansatte, s.afdeling_nr, s.location_id,
         s.visma_delivery_no, s.lokation_adresse, s.company_id, s.company_name, true, s.husnr_afstand, s.grund, s.lokation_zip
  FROM s WHERE s.klasse = 'forslag'
  UNION ALL
  SELECT o.p_nummer, o.cvr, o.penhed_adresse, o.penhed_zip, o.penhed_city, o.ansatte, o.afdeling_nr, o.location_id,
         o.visma_delivery_no, o.lokation_adresse, o.company_id, o.company_name, false, o.husnr_afstand, 'uden_cvr', o.penhed_zip
  FROM public.penhed_koblingsforslag(_cvr) o
  WHERE NOT o.samme_cvr
    AND NOT EXISTS (SELECT 1 FROM s WHERE s.klasse = 'samme' AND s.p_nummer = o.p_nummer AND s.afdeling_nr = o.afdeling_nr)
$function$;
REVOKE ALL ON FUNCTION public.penhed_koblingsforslag_v2(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.penhed_koblingsforslag_v2(text) TO authenticated, service_role;

-- CVR-oversigten med den nye status 'samme_sted' (samme adgangsregler som cvr_penhed_oversigt).
CREATE FUNCTION public.cvr_penhed_oversigt_v2(_cvr text, _afdeling_nr integer)
RETURNS TABLE(p_number text, address text, zip text, city text, ansatte integer, ansatte_interval text, status text,
              location_id uuid, visma_delivery_no text, company_id uuid, company_name text, customer_type text,
              saelger_navn text, oms_12m numeric, via_company_id uuid, via_company_name text, note text,
              sted_adresse text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _fra date := (date_trunc('month', now()) - interval '12 months')::date;
        _til date := date_trunc('month', now())::date;
BEGIN
  IF public.er_telemarketing() THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  IF NOT (_afdeling_nr = ANY ((SELECT public.my_afdelinger())::int[])) THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  RETURN QUERY
  WITH s AS MATERIALIZED (
    SELECT x.* FROM public._penhed_sted(public.cvr_norm(_cvr)) x
    WHERE public.cvr_norm(_cvr) IS NOT NULL AND x.klasse = 'samme' AND x.afdeling_nr = _afdeling_nr
  )
  SELECT o.p_number, o.address, o.zip, o.city, o.ansatte, o.ansatte_interval,
         CASE WHEN s.p_nummer IS NOT NULL THEN 'samme_sted' ELSE o.status END,
         COALESCE(s.location_id, o.location_id), COALESCE(s.visma_delivery_no, o.visma_delivery_no),
         COALESCE(s.company_id, o.company_id), COALESCE(s.company_name, o.company_name),
         COALESCE(s.lokation_status, o.customer_type),
         CASE WHEN s.p_nummer IS NOT NULL THEN COALESCE(ps.full_name, pa.full_name)::text ELSE o.saelger_navn END,
         CASE WHEN s.p_nummer IS NULL THEN o.oms_12m
              WHEN public._maa_se_kontosalg(s.company_id) THEN
                (SELECT COALESCE(sum(m.rev), 0) FROM sales_kunde_maaned m
                  WHERE m.company_id = s.company_id AND m.period >= _fra AND m.period < _til) END,
         o.via_company_id, o.via_company_name, o.note, s.lokation_adresse
  FROM public.cvr_penhed_oversigt(_cvr, _afdeling_nr) o
  LEFT JOIN s ON s.p_nummer = o.p_number AND o.status = 'ikke'
  LEFT JOIN locations lo ON lo.id = s.location_id
  LEFT JOIN companies co ON co.id = s.company_id
  LEFT JOIN profiles ps ON ps.id = lo.saelger_user_id
  LEFT JOIN profiles pa ON pa.id = co.assigned_to;
END $function$;
REVOKE ALL ON FUNCTION public.cvr_penhed_oversigt_v2(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cvr_penhed_oversigt_v2(text, integer) TO authenticated, service_role;

-- "Ikke samme sted": gemmes som den eksisterende 'afvist'-markering, så reglen aldrig samler P-enheden igen
-- i afdelingen. Uden leveringsnummer, så "Fortryd" blot fjerner markeringen.
CREATE FUNCTION public.penhed_ikke_samme_sted(_p_nummer text, _location_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _afd int;
BEGIN
  IF public.er_telemarketing() OR NOT public.er_crm_bruger() THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501'; END IF;
  SELECT l.afdeling_nr INTO _afd FROM locations l WHERE l.id = _location_id;
  IF _afd IS NULL OR NOT (_afd = ANY (public.my_afdelinger())) THEN RAISE EXCEPTION 'Ingen adgang til afdelingen'; END IF;
  IF NOT EXISTS (SELECT 1 FROM cvr_penheder WHERE p_number = _p_nummer) THEN RAISE EXCEPTION 'Ukendt P-enhed'; END IF;
  IF EXISTS (SELECT 1 FROM location_pnr_link x WHERE x.p_nummer = _p_nummer AND x.afdeling_nr = _afd
               AND x.kilde IN ('auto','manuel','indirekte')) THEN
    RAISE EXCEPTION 'P-enheden er allerede koblet';
  END IF;
  INSERT INTO location_pnr_link (p_nummer, afdeling_nr, location_id, kilde, oprettet_af)
  VALUES (_p_nummer, _afd, _location_id, 'afvist', auth.uid())
  ON CONFLICT (p_nummer, location_id) DO UPDATE SET kilde = 'afvist', oprettet_af = auth.uid(), oprettet_dato = now();
  INSERT INTO penhed_handling_log (p_nummer, handling, location_id) VALUES (_p_nummer, 'ikke_samme_sted', _location_id);
END $function$;
REVOKE ALL ON FUNCTION public.penhed_ikke_samme_sted(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.penhed_ikke_samme_sted(text, uuid) TO authenticated, service_role;

-- Afdelingspotentiale: samme tal som de gamle views, men "samme afdeling" tæller som dækket.
CREATE VIEW public.salgsintelligens_penhed_status_v2 WITH (security_invoker = on) AS
SELECT s.afdeling_nr, s.cvr, s.p_number, s.penhed_navn, s.address, s.zip, s.city,
       CASE WHEN s.match_status = 'none' AND x.p_nummer IS NOT NULL THEN 'samme_sted' ELSE s.match_status END AS match_status,
       s.ansatte_interval, s.ansatte_praecis, s.ansatte_estimat, s.link_kilde, s.link_visma_delivery_no, s.link_location_id,
       x.location_id AS sted_location_id
FROM public.salgsintelligens_penhed_status s
LEFT JOIN (SELECT y.p_nummer, y.afdeling_nr, y.location_id FROM public.penhed_sted(NULL) y WHERE y.klasse = 'samme') x
  ON x.p_nummer = s.p_number AND x.afdeling_nr = s.afdeling_nr;
GRANT SELECT ON public.salgsintelligens_penhed_status_v2 TO authenticated, service_role;

CREATE VIEW public.salgsintelligens_mersalg_v2 WITH (security_invoker = on) AS
WITH agg AS (
  SELECT s.afdeling_nr, s.cvr,
         (count(*) FILTER (WHERE s.match_status = 'none'))::integer AS potential,
         (count(*) FILTER (WHERE s.match_status <> 'none'))::integer AS daekket,
         (count(*))::integer AS penheder_total,
         (sum(s.ansatte_estimat) FILTER (WHERE s.match_status = 'none'))::integer AS ansatte_ikke_daekket,
         (sum(s.ansatte_estimat))::integer AS ansatte_total,
         max(s.ansatte_estimat) FILTER (WHERE s.match_status = 'none') AS max_ansatte_ikke_daekket,
         (count(*) FILTER (WHERE s.match_status = 'none' AND s.ansatte_estimat IS NULL))::integer AS uden_tal_ikke_daekket,
         (count(*) FILTER (WHERE s.ansatte_estimat IS NULL))::integer AS uden_tal_total
  FROM public.salgsintelligens_penhed_status_v2 s
  GROUP BY s.afdeling_nr, s.cvr
), hoved AS (
  SELECT DISTINCT ON (c.afdeling_nr, c.cvr) c.afdeling_nr, c.cvr, c.id AS company_id, c.name, c.city, c.assigned_to
  FROM companies c
  WHERE c.cvr IS NOT NULL AND c.customer_type = ANY (ARRAY['aktiv_kunde'::customer_type, 'sovende_kunde'::customer_type])
    AND kundetype(c.customer_segment_3) <> 'intern' AND btrim(COALESCE(c.customer_segment_3, '')) !~~ '10 [%'
    AND NOT COALESCE(c.kreditspaerret, false)
  ORDER BY c.afdeling_nr, c.cvr, (SELECT count(*) FROM locations l WHERE l.company_id = c.id) DESC, c.name
), enheder AS (
  SELECT companies.afdeling_nr, companies.cvr, (count(*))::integer AS antal_kundenumre
  FROM companies WHERE companies.cvr IS NOT NULL
  GROUP BY companies.afdeling_nr, companies.cvr
)
SELECT a.afdeling_nr, a.cvr, a.potential, a.daekket, a.penheder_total, h.company_id, h.name, h.city, h.assigned_to,
       e.antal_kundenumre, a.ansatte_ikke_daekket, a.ansatte_total, a.max_ansatte_ikke_daekket,
       a.uden_tal_ikke_daekket, a.uden_tal_total,
       (EXISTS (SELECT 1 FROM cvr_enhed ce WHERE ce.cvr = a.cvr AND ce.virksomhedsform = ANY (ARRAY['Primærkommune','Region','Amtskommune','Statslig administrativ enhed','Selvstændig offentlig virksomhed eller dattervirksomhed heraf']))
        OR EXISTS (SELECT 1 FROM companies c2 WHERE c2.cvr = a.cvr AND btrim(COALESCE(c2.customer_segment_3, '')) ~~ '40 [%')) AS offentlig
FROM agg a
JOIN hoved h ON h.afdeling_nr = a.afdeling_nr AND h.cvr = a.cvr
JOIN enheder e ON e.afdeling_nr = a.afdeling_nr AND e.cvr = a.cvr
WHERE a.potential > 0;
GRANT SELECT ON public.salgsintelligens_mersalg_v2 TO authenticated, service_role;
