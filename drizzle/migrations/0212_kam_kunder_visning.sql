-- Siden KAM-kunder: sælgere kun fra aktive afdelinger (visning) og CVR-registrets navn. Reglen for tildeling er uændret.
CREATE OR REPLACE FUNCTION public._kam_kunder(_noegler text[] DEFAULT NULL)
RETURNS TABLE(niveau text, noegle text, konto_id uuid, navn text, bynavn text, postnr text, side text, aarsag text, offentlig boolean, i_maal boolean, oms numeric, saelgere text[], konti jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH k AS (
    SELECT c.id, c.name, c.city, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS zip, coalesce(c.is_public, false) AS is_public,
           c.customer_segment_1 AS s1, c.customer_segment_2 AS s2,
           substring(c.customer_segment_3 from '^\s*0*(\d+)\s*\[') AS s3,
           coalesce(c.afdeling_nr = 11, false) AS afd11,
           x.cvr, CASE WHEN x.cvr IS NOT NULL THEN 'cvr' ELSE 'konto' END AS niveau, coalesce(x.cvr, c.id::text) AS noegle
      FROM public.companies c CROSS JOIN LATERAL (SELECT public.cvr_norm(c.cvr) AS cvr) x
     WHERE c.customer_type IN ('aktiv_kunde', 'sovende_kunde', 'servicekunde')
       AND (_noegler IS NULL OR (CASE WHEN x.cvr IS NOT NULL THEN 'cvr:' ELSE 'konto:' END || coalesce(x.cvr, c.id::text)) = ANY (_noegler))
  ),
  o AS (
    SELECT s.company_id, sum(s.rev) AS rev
      FROM public.sales_kunde_maaned s
     WHERE s.gyldig
       AND s.period >= (date_trunc('month', now() AT TIME ZONE 'Europe/Copenhagen') - interval '12 months')::date
       AND s.period < date_trunc('month', now() AT TIME ZONE 'Europe/Copenhagen')::date
       AND s.company_id IN (SELECT id FROM k)
     GROUP BY 1
  ),
  l AS (
    SELECT k.niveau, k.noegle,
           count(DISTINCT coalesce(nullif(l.zip_norm, ''), left(regexp_replace(coalesce(l.zip, ''), '\D', '', 'g'), 4)) || '|' || public.addr_n_vej(l.address))
             FILTER (WHERE k.afd11 AND l.customer_type = 'aktiv_kunde' AND coalesce(public.addr_n_vej(l.address), '') <> '') AS adresser,
           count(DISTINCT l.saelger_user_id) FILTER (WHERE k.afd11 AND l.customer_type = 'aktiv_kunde') AS saelgere_n,
           array_agg(DISTINCT l.saelger_user_id) FILTER (WHERE l.saelger_user_id IS NOT NULL) AS saelgere_alle,
           array_agg(DISTINCT l.saelger_user_id) FILTER (WHERE l.saelger_user_id IS NOT NULL AND l.customer_type = 'aktiv_kunde') AS saelgere_akt,
           count(*) FILTER (WHERE l.customer_type = 'aktiv_kunde') AS akt_n
      FROM k JOIN public.locations l ON l.company_id = k.id
     GROUP BY 1, 2
  ),
  g AS (
    SELECT k.niveau, k.noegle, max(k.cvr) AS cvr,
           bool_or(k.afd11) AS i_maal,
           bool_or(k.afd11 AND k.s3 = '30') AS a30, bool_or(k.afd11 AND k.s3 = '15') AS a15, bool_or(k.afd11 AND k.s3 = '35') AS a35,
           bool_or(k.afd11 AND k.s3 IN ('40', '45')) AS nogen_off,
           coalesce(bool_and(coalesce(k.s3 IN ('40', '45'), false)) FILTER (WHERE k.afd11), false) AS alle_off,
           bool_or(k.afd11 AND k.is_public) AS pub,
           coalesce(sum(o.rev) FILTER (WHERE k.afd11), 0) AS oms11, coalesce(sum(o.rev), 0) AS oms,
           (array_agg(k.id ORDER BY k.afd11 DESC, coalesce(o.rev, 0) DESC, k.id))[1] AS konto_id,
           (array_agg(k.name ORDER BY k.afd11 DESC, coalesce(o.rev, 0) DESC, k.id))[1] AS navn,
           (array_agg(k.city ORDER BY k.afd11 DESC, coalesce(o.rev, 0) DESC, k.id))[1] AS city,
           (array_agg(k.zip ORDER BY k.afd11 DESC, coalesce(o.rev, 0) DESC, k.id))[1] AS zip,
           jsonb_agg(DISTINCT jsonb_build_object('s1', k.s1, 's2', k.s2, 's3', k.s3)) AS konti
      FROM k LEFT JOIN o ON o.company_id = k.id
     GROUP BY 1, 2
  ),
  f AS (
    SELECT g.*, e.by AS e_by, coalesce(l.adresser, 0) AS adresser, coalesce(l.saelgere_n, 0) AS saelgere_n,
           -- Visningen: kun sælgere på aktive afdelinger; uden aktive afdelinger alle. Reglens saelgere_n er uændret.
           CASE WHEN coalesce(l.akt_n, 0) > 0 THEN l.saelgere_akt ELSE l.saelgere_alle END AS saelgere,
           CASE WHEN btrim(coalesce(e.postnr, '')) ~ '^\d{4}$' THEN btrim(e.postnr) WHEN g.zip ~ '^\d{4}$' THEN g.zip END AS pn,
           (g.alle_off OR g.pub OR coalesce(e.virksomhedsform IN ('Primærkommune', 'Amtskommune', 'Region', 'Statslig administrativ enhed'), false)) AS offentlig
      FROM g LEFT JOIN public.cvr_enhed e ON e.cvr = g.cvr
      LEFT JOIN l ON l.niveau = g.niveau AND l.noegle = g.noegle
  )
  SELECT f.niveau, f.noegle, f.konto_id, f.navn, coalesce(nullif(btrim(f.e_by), ''), f.city), f.pn,
         CASE WHEN f.pn IS NULL THEN NULL WHEN f.pn::int < 5000 THEN 'oest' ELSE 'vest' END,
         CASE WHEN f.a30 THEN 'Kæde/koncern' WHEN f.a15 THEN 'Kantine' WHEN f.a35 THEN 'Indkøbsforening'
              WHEN NOT f.nogen_off AND f.adresser >= 3 AND f.saelgere_n >= 2 THEN 'Flere afdelinger'
              WHEN NOT f.nogen_off AND f.oms11 >= 500000 THEN 'Over 500.000 kr.' END,
         f.offentlig, f.i_maal, f.oms,
         (SELECT array_agg(p.full_name ORDER BY p.full_name) FROM public.profiles p WHERE p.id = ANY (f.saelgere)),
         f.konti
    FROM f;
$$;


CREATE OR REPLACE FUNCTION public.kam_kunder_liste()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _n text[]; _ud jsonb;
BEGIN
  IF NOT coalesce(public.is_admin(auth.uid()), false) THEN RAISE EXCEPTION 'Kun administratorer' USING ERRCODE = '42501'; END IF;
  WITH kp AS (
    SELECT 'kp1' AS niveau, btrim(a.kp1_code) AS kode FROM public.agreements a WHERE a.ansvarlig_id IS NOT NULL AND nullif(btrim(a.kp1_code), '') IS NOT NULL AND nullif(btrim(a.kp2_code), '') IS NULL
    UNION SELECT 'kp2', btrim(a.kp2_code) FROM public.agreements a WHERE a.ansvarlig_id IS NOT NULL AND nullif(btrim(a.kp2_code), '') IS NOT NULL
    UNION SELECT t.niveau, t.noegle FROM public.kam_tildeling t WHERE t.niveau IN ('kp1', 'kp2')
  )
  SELECT array_agg(DISTINCT x.n) INTO _n FROM (
    SELECT t.niveau || ':' || t.noegle AS n FROM public.kam_tildeling t WHERE t.niveau IN ('cvr', 'konto')
    UNION ALL
    SELECT CASE WHEN y.cvr IS NOT NULL THEN 'cvr:' || y.cvr ELSE 'konto:' || c.id::text END
      FROM public.companies c CROSS JOIN LATERAL (SELECT public.cvr_norm(c.cvr) AS cvr) y
     WHERE c.customer_type IN ('aktiv_kunde', 'sovende_kunde', 'servicekunde')
       AND (EXISTS (SELECT 1 FROM kp WHERE kp.niveau = 'kp1' AND kp.kode = substring(c.customer_segment_1 from '^\s*(\d+)'))
         OR EXISTS (SELECT 1 FROM kp WHERE kp.niveau = 'kp2' AND kp.kode = substring(c.customer_segment_2 from '^\s*(\d+)')))
  ) x;
  SELECT coalesce(jsonb_agg(r), '[]'::jsonb) INTO _ud FROM (
    SELECT coalesce(k.niveau, t.niveau) AS niveau, coalesce(k.noegle, t.noegle) AS noegle,
           coalesce(k.konto_id, f.id) AS konto_id, coalesce(k.navn, f.name, t.noegle) AS navn, coalesce(k.bynavn, f.city) AS bynavn,
           k.aarsag, coalesce(k.offentlig, false) AS offentlig, coalesce(k.oms, 0) AS oms, coalesce(k.saelgere, '{}') AS saelgere, coalesce(k.konti, '[]'::jsonb) AS konti,
           (SELECT e.cvr_navn FROM public.cvr_enhed e WHERE coalesce(k.niveau, t.niveau) = 'cvr' AND e.cvr = coalesce(k.noegle, t.noegle)) AS cvr_navn,
           (t.noegle IS NOT NULL) AS har_raekke, t.kam_user_id, coalesce(t.ingen_kam, false) AS ingen_kam, (t.opdateret_af IS NOT NULL) AS sat_af_os
      FROM public._kam_kunder(coalesce(_n, '{}')) k
      FULL JOIN (SELECT * FROM public.kam_tildeling WHERE niveau IN ('cvr', 'konto')) t ON t.niveau = k.niveau AND t.noegle = k.noegle
      LEFT JOIN LATERAL (
        SELECT c.id, c.name, c.city FROM public.companies c
         WHERE k.noegle IS NULL AND ((t.niveau = 'konto' AND c.id::text = t.noegle) OR (t.niveau = 'cvr' AND public.cvr_norm(c.cvr) = t.noegle))
         ORDER BY c.id LIMIT 1
      ) f ON true
  ) r;
  RETURN _ud;
END $$;

