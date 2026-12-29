ALTER TABLE public.kam_tildeling ADD COLUMN ingen_kam boolean NOT NULL DEFAULT false;
ALTER TABLE public.kam_tildeling ALTER COLUMN kam_user_id DROP NOT NULL;
ALTER TABLE public.kam_tildeling ADD CONSTRAINT kam_tildeling_ingen_kam_check
  CHECK ((ingen_kam AND kam_user_id IS NULL AND niveau IN ('cvr','konto')) OR (NOT ingen_kam AND kam_user_id IS NOT NULL));
COMMENT ON COLUMN public.kam_tildeling.ingen_kam IS 'Kunden skal ikke have KAM – heller ikke via KP2- eller KP1-aftalens KAM. Kun på niveau cvr og konto.';
COMMENT ON COLUMN public.kam_tildeling.opdateret_af IS 'NULL = sat automatisk af kam_auto_tildel; udfyldt = sat af et menneske og røres aldrig af natkørslen.';

CREATE TABLE public.kam_omraade (
  side text PRIMARY KEY CHECK (side IN ('oest','vest')),
  kam_user_id uuid NOT NULL REFERENCES public.profiles(id),
  opdateret_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kam_omraade_kam_user_id_idx ON public.kam_omraade (kam_user_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kam_omraade TO authenticated;
GRANT ALL ON public.kam_omraade TO service_role;
ALTER TABLE public.kam_omraade ENABLE ROW LEVEL SECURITY;
CREATE POLICY kam_omraade_laes ON public.kam_omraade FOR SELECT TO authenticated USING ((SELECT public.er_crm_bruger()));
CREATE POLICY kam_omraade_opret ON public.kam_omraade FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY kam_omraade_ret ON public.kam_omraade FOR UPDATE TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY kam_omraade_slet ON public.kam_omraade FOR DELETE TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.kam_omraade AS RESTRICTIVE FOR ALL USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));
INSERT INTO public.kam_omraade (side, kam_user_id) VALUES
  ('oest', 'ffa01fef-1613-422a-82e1-69e493f8d885'),
  ('vest', 'ae780e09-79d4-45b4-abda-9dd6040138cd');

-- Grundlaget pr. kunde (CVR, ellers kontoen). Reglen gælder kun konti i afdeling 11; øvrige konti er med, så siden kan vise navn og aftale.
CREATE FUNCTION public._kam_kunder(_noegler text[] DEFAULT NULL)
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
           array_agg(DISTINCT l.saelger_user_id) FILTER (WHERE l.saelger_user_id IS NOT NULL) AS saelgere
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
    SELECT g.*, e.by AS e_by, coalesce(l.adresser, 0) AS adresser, coalesce(l.saelgere_n, 0) AS saelgere_n, l.saelgere,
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

-- Den automatiske tildeling. Rækker sat af et menneske (opdateret_af udfyldt) røres aldrig. Ingen notifikationer, aktiviteter eller opgaver.
CREATE FUNCTION public.kam_auto_tildel(_noegler text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH kk AS MATERIALIZED (
    SELECT k.niveau, k.noegle, k.navn, k.aarsag, k.offentlig, k.i_maal, o.kam_user_id AS maal
      FROM public._kam_kunder(_noegler) k LEFT JOIN public.kam_omraade o ON o.side = k.side
  ),
  ins AS (
    INSERT INTO public.kam_tildeling (niveau, noegle, kam_user_id, ingen_kam, opdateret_af)
    SELECT kk.niveau, kk.noegle, kk.maal, false, NULL FROM kk
     WHERE kk.i_maal AND kk.aarsag IS NOT NULL AND NOT kk.offentlig AND kk.maal IS NOT NULL
    ON CONFLICT (niveau, noegle) DO NOTHING
    RETURNING niveau, noegle, kam_user_id
  ),
  upd AS (
    UPDATE public.kam_tildeling t SET kam_user_id = kk.maal, opdateret_at = now()
      FROM kk
     WHERE t.niveau = kk.niveau AND t.noegle = kk.noegle AND t.opdateret_af IS NULL AND NOT t.ingen_kam
       AND kk.i_maal AND NOT kk.offentlig AND kk.maal IS NOT NULL AND t.kam_user_id IS DISTINCT FROM kk.maal
    RETURNING t.niveau, t.noegle, t.kam_user_id
  ),
  del AS (
    DELETE FROM public.kam_tildeling t
     WHERE t.opdateret_af IS NULL AND t.niveau IN ('cvr', 'konto')
       AND (_noegler IS NULL OR (t.niveau || ':' || t.noegle) = ANY (_noegler))
       AND NOT EXISTS (SELECT 1 FROM kk WHERE kk.niveau = t.niveau AND kk.noegle = t.noegle AND kk.i_maal AND NOT kk.offentlig)
    RETURNING t.niveau, t.noegle, t.kam_user_id
  )
  SELECT jsonb_build_object(
    'nye', (SELECT coalesce(jsonb_agg(jsonb_build_object('noegle', i.noegle, 'navn', kk.navn, 'aarsag', kk.aarsag, 'kam', i.kam_user_id)), '[]'::jsonb) FROM ins i JOIN kk ON kk.niveau = i.niveau AND kk.noegle = i.noegle),
    'flyttet', (SELECT coalesce(jsonb_agg(jsonb_build_object('noegle', u.noegle, 'navn', kk.navn, 'kam', u.kam_user_id)), '[]'::jsonb) FROM upd u JOIN kk ON kk.niveau = u.niveau AND kk.noegle = u.noegle),
    'slettet', (SELECT coalesce(jsonb_agg(jsonb_build_object('noegle', d.noegle, 'navn', kk.navn, 'offentlig', kk.offentlig)), '[]'::jsonb) FROM del d LEFT JOIN kk ON kk.niveau = d.niveau AND kk.noegle = d.noegle)
  );
$$;

-- Siden KAM-kunder: alle kunder med en række på virksomheden plus kunder på en prisgruppe med KAM. Kun administrator.
CREATE FUNCTION public.kam_kunder_liste()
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

-- Er kunden offentlig (må aldrig få KAM)? Kun administrator.
CREATE FUNCTION public.kam_kunde_offentlig(_company_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _c record; _o boolean;
BEGIN
  IF NOT coalesce(public.is_admin(auth.uid()), false) THEN RAISE EXCEPTION 'Kun administratorer' USING ERRCODE = '42501'; END IF;
  SELECT c.id, public.cvr_norm(c.cvr) AS cvr, coalesce(c.is_public, false) AS pub, substring(c.customer_segment_3 from '^\s*0*(\d+)\s*\[') AS s3 INTO _c FROM public.companies c WHERE c.id = _company_id;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT k.offentlig INTO _o FROM public._kam_kunder(ARRAY[CASE WHEN _c.cvr IS NOT NULL THEN 'cvr:' || _c.cvr ELSE 'konto:' || _c.id::text END]) k WHERE k.i_maal;
  RETURN coalesce(_o, false) OR _c.pub OR coalesce(_c.s3 IN ('40', '45'), false);
END $$;

-- "Lad systemet bestemme": sletter rækken på kunden og kører reglen for den ene kunde med det samme. Kun administrator.
CREATE FUNCTION public.kam_lad_systemet(_niveau text, _noegle text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT coalesce(public.is_admin(auth.uid()), false) THEN RAISE EXCEPTION 'Kun administratorer' USING ERRCODE = '42501'; END IF;
  IF _niveau NOT IN ('cvr', 'konto') THEN RAISE EXCEPTION 'Ugyldigt niveau'; END IF;
  DELETE FROM public.kam_tildeling WHERE niveau = _niveau AND noegle = _noegle;
  RETURN public.kam_auto_tildel(ARRAY[_niveau || ':' || _noegle]);
END $$;

REVOKE ALL ON FUNCTION public._kam_kunder(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kam_auto_tildel(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kam_kunder_liste() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kam_kunde_offentlig(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kam_lad_systemet(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._kam_kunder(text[]), public.kam_auto_tildel(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.kam_kunder_liste(), public.kam_kunde_offentlig(uuid), public.kam_lad_systemet(text, text) TO authenticated, service_role;