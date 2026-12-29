CREATE TABLE public.salesbot_kildegruppe (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  navn text NOT NULL UNIQUE CHECK (length(btrim(navn)) BETWEEN 2 AND 80),
  domaener text[] NOT NULL CHECK (cardinality(domaener) BETWEEN 1 AND 20),
  aktiv boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE TABLE public.salesbot_landsrotation (
  kildegruppe_id uuid NOT NULL REFERENCES public.salesbot_kildegruppe(id) ON DELETE CASCADE,
  emne_id uuid NOT NULL REFERENCES public.salesbot_soegeemne(id) ON DELETE CASCADE,
  sidst_soegt_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kildegruppe_id, emne_id)
);
CREATE INDEX salesbot_landsrotation_emne_idx ON public.salesbot_landsrotation (emne_id);
COMMENT ON TABLE public.salesbot_kildegruppe IS 'Agent 1B: kildegrupper til de landsdækkende søgninger (allowed_domains). Rettes af administrator.';
COMMENT ON TABLE public.salesbot_landsrotation IS 'Agent 1B: hvornår hver kombination af kildegruppe og landsdækkende søgeemne sidst er søgt.';

GRANT SELECT, INSERT, UPDATE, DELETE ON public.salesbot_kildegruppe TO authenticated;
GRANT SELECT ON public.salesbot_landsrotation TO authenticated;
GRANT ALL ON public.salesbot_kildegruppe, public.salesbot_landsrotation TO service_role;
ALTER TABLE public.salesbot_kildegruppe ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salesbot_landsrotation ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_kildegruppe_kun_admin ON public.salesbot_kildegruppe FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_kildegruppe AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));
CREATE POLICY salesbot_landsrotation_kun_admin ON public.salesbot_landsrotation FOR SELECT TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_landsrotation AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

INSERT INTO public.salesbot_kildegruppe (navn, domaener, sort) VALUES
  ('Pressemeddelelser', ARRAY['via.ritzau.dk'], 1),
  ('Erhvervsmæglere og udlejere', ARRAY['edc.dk','colliers.com','cbre.dk','wihlborgs.dk','jeudan.dk','nyboligerhverv.dk'], 2),
  ('Bygge- og ejendomsmedier', ARRAY['byggeri-arkitektur.dk','dansk-byudvikling.dk','estatemedia.dk','ejendomswatch.dk','byrummonitor.dk','licitationen.dk','building-supply.dk'], 3);

ALTER TABLE public.salesbot_soegeemne ADD COLUMN IF NOT EXISTS omfang text NOT NULL DEFAULT 'by';
ALTER TABLE public.salesbot_soegeemne ADD CONSTRAINT salesbot_soegeemne_omfang_check CHECK (omfang IN ('by','land'));
COMMENT ON COLUMN public.salesbot_soegeemne.omfang IS 'by = bruges sammen med et søgeområde (byer); land = landsdækkende søgning i en kildegruppe. Året sættes ind af koden.';
INSERT INTO public.salesbot_soegeemne (tekst, sort, omfang) VALUES
  ('flytter hovedkontor nyt domicil medarbejdere flytter ind', 11, 'land'),
  ('nyt kontordomicil rejsegilde lejer indflytning', 12, 'land'),
  ('indgår lejekontrakt nyt kontor indflytning', 13, 'land'),
  ('samler medarbejdere under ét tag nyt kontor', 14, 'land'),
  ('udvider hovedkontor tilbygning kontor', 15, 'land')
ON CONFLICT (tekst) DO NOTHING;
UPDATE public.salesbot_soegeemne SET aktiv = false, updated_at = now()
 WHERE omfang = 'by' AND tekst IN ('ny facility manager, indkøbschef eller administrationschef', 'opkøb eller fusion');

ALTER TABLE public.salesbot_brancheregel DROP CONSTRAINT salesbot_brancheregel_handling_check;
ALTER TABLE public.salesbot_brancheregel ADD CONSTRAINT salesbot_brancheregel_handling_check CHECK (handling IN ('fravaelg','marker','uden_vaekst'));
INSERT INTO public.salesbot_brancheregel (type, vaerdi, handling, note) VALUES
  ('kode', '8692', 'uden_vaekst', 'Redning og ambulance'),
  ('kode', '8425', 'uden_vaekst', 'Brandvæsen og redning'),
  ('ord', 'falck', 'uden_vaekst', 'Ord i navnet')
ON CONFLICT (type, vaerdi) DO NOTHING;

ALTER TABLE public.salesbot_signal
  ADD COLUMN IF NOT EXISTS behandling text,
  ADD COLUMN IF NOT EXISTS behandlet_at timestamptz,
  ADD COLUMN IF NOT EXISTS behandlet_af uuid,
  ADD COLUMN IF NOT EXISTS modtager_id uuid,
  ADD COLUMN IF NOT EXISTS activity_id uuid;
ALTER TABLE public.salesbot_signal ADD CONSTRAINT salesbot_signal_behandling_check CHECK (behandling IS NULL OR behandling IN ('besked','fjernet'));
COMMENT ON COLUMN public.salesbot_signal.behandling IS 'Kun fund om nuværende kunder (data.kunde = true): besked = administrator har givet sælgeren besked; fjernet = fjernet fra Kunder på vej.';

-- Afslutter et søgejob. Rotationen mærkes pr. søgeområde (bysøgning) eller pr. kildegruppe (landsdækkende). Samme signatur som før.
CREATE OR REPLACE FUNCTION public.salesbot_gem_soegning(_job uuid, _r jsonb, _rotation jsonb)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE j public.salesbot_job;
BEGIN
  UPDATE public.salesbot_job
     SET status = 'faerdig', afsluttet_at = now(), reserveret_usd = 0, fejltekst = NULL,
         resultat = coalesce(resultat, '{}'::jsonb) || coalesce(_r, '{}'::jsonb)
   WHERE id = _job AND status = 'koerer' AND agent_kode = '1B'
   RETURNING * INTO j;
  IF j.id IS NULL THEN RETURN false; END IF;
  IF NOT j.proeve THEN
    INSERT INTO public.salesbot_soegerotation (omraade_id, emne_id, sidst_soegt_at)
    SELECT (x->>'omraade_id')::uuid, (x->>'emne_id')::uuid, now()
      FROM jsonb_array_elements(coalesce(_rotation, '[]'::jsonb)) x
     WHERE nullif(x->>'omraade_id', '') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeomraade o WHERE o.id = (x->>'omraade_id')::uuid)
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeemne e WHERE e.id = (x->>'emne_id')::uuid)
    ON CONFLICT (omraade_id, emne_id) DO UPDATE SET sidst_soegt_at = excluded.sidst_soegt_at;
    INSERT INTO public.salesbot_landsrotation (kildegruppe_id, emne_id, sidst_soegt_at)
    SELECT (x->>'kildegruppe_id')::uuid, (x->>'emne_id')::uuid, now()
      FROM jsonb_array_elements(coalesce(_rotation, '[]'::jsonb)) x
     WHERE nullif(x->>'kildegruppe_id', '') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.salesbot_kildegruppe g WHERE g.id = (x->>'kildegruppe_id')::uuid)
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeemne e WHERE e.id = (x->>'emne_id')::uuid)
    ON CONFLICT (kildegruppe_id, emne_id) DO UPDATE SET sidst_soegt_at = excluded.sidst_soegt_at;
  END IF;
  RETURN true;
END $function$;

-- Kandidater til kobling af et fund. Nyt: kontoens id, så et fund om en kunde uden CVR-nummer kan knyttes til kundekortet.
CREATE OR REPLACE FUNCTION public.signal_match_kandidater(_kerne text)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  WITH k AS (SELECT lower(btrim(replace(replace(coalesce(_kerne, ''), '%', ''), '_', ''))) AS q),
  c AS (
    SELECT public.cvr_norm(c.cvr) AS cvr, c.name AS navn, c.city AS bynavn, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS postnr,
           NULL::text AS p, 'crm'::text AS kilde,
           c.customer_type::text IN ('aktiv_kunde','sovende_kunde','servicekunde') AS kunde, c.id AS id
      FROM public.companies c, k
     WHERE length(k.q) >= 3 AND lower(c.name) LIKE '%' || k.q || '%'
     ORDER BY length(c.name) LIMIT 40
  ),
  p AS (
    SELECT p.cvr, p.name AS navn, p.city AS bynavn, left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS postnr,
           p.p_number AS p, 'penhed'::text AS kilde, false AS kunde, NULL::uuid AS id
      FROM public.cvr_penheder p, k
     WHERE p.is_active AND length(k.q) >= 3 AND lower(p.name) LIKE '%' || k.q || '%'
     ORDER BY length(p.name) LIMIT 40
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('cvr', x.cvr, 'navn', x.navn, 'by', x.bynavn, 'postnr', x.postnr, 'p', x.p, 'kilde', x.kilde, 'kunde', x.kunde, 'id', x.id)), '[]'::jsonb)
    FROM (SELECT * FROM c UNION ALL SELECT * FROM p) x;
$function$;

-- Kandidater til signaler fra CVR. Nyt: par_nu/par_foer = virksomhedens samlede tal på de adresser, hvor begge tal kendes.
CREATE OR REPLACE FUNCTION public.cvr_signal_kandidater()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  WITH k AS MATERIALIZED (
    SELECT p.* FROM public.cvr_penheder p
     WHERE p.is_active AND (
           p.flyttet_dato >= current_date - 75 OR p.startdato >= current_date - 75
        OR (p.ansatte_praecis IS NOT NULL AND p.ansatte_foer > 0
            AND p.ansatte_praecis - p.ansatte_foer >= 10 AND p.ansatte_praecis >= p.ansatte_foer * 1.3))
  ),
  tot AS MATERIALIZED (
    SELECT p.cvr, count(*) AS n, sum(p.ansatte_praecis) AS nu, sum(p.ansatte_foer) AS foer,
           bool_and(p.ansatte_praecis IS NOT NULL AND p.ansatte_foer IS NOT NULL) AS kendt,
           sum(p.ansatte_praecis) FILTER (WHERE p.ansatte_praecis IS NOT NULL AND p.ansatte_foer IS NOT NULL) AS par_nu,
           sum(p.ansatte_foer) FILTER (WHERE p.ansatte_praecis IS NOT NULL AND p.ansatte_foer IS NOT NULL) AS par_foer
      FROM public.cvr_penheder p WHERE p.is_active AND p.cvr IN (SELECT k.cvr FROM k) GROUP BY p.cvr
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'p', k.p_number, 'cvr', k.cvr, 'navn', k.name, 'by', k.city, 'synced_at', k.synced_at,
      'startdato', k.startdato, 'flyttet', k.flyttet_dato,
      'ansatte', k.ansatte_praecis, 'foer', k.ansatte_foer, 'serie', k.ansatte_serie,
      'periode', k.beskaeftigelse_periode, 'foer_periode', k.ansatte_foer_periode,
      'cvr_enheder', t.n, 'cvr_nu', t.nu, 'cvr_foer', t.foer, 'cvr_kendt', t.kendt, 'par_nu', t.par_nu, 'par_foer', t.par_foer)), '[]'::jsonb) INTO v
  FROM k JOIN tot t ON t.cvr = k.cvr;
  RETURN v;
END $function$;

-- Kunder på vej: de nuværende kundekonti for et fund (samme CVR-nummer, eller kortet selv når kunden ikke har CVR-nummer).
CREATE OR REPLACE FUNCTION public.kunde_paa_vej_konti(_cvr text[], _ids uuid[])
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'cvr', public.cvr_norm(c.cvr), 'navn', c.name, 'by', c.city,
      'postnr', left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4), 'kundetype', c.customer_type::text,
      'segment1', c.customer_segment_1, 'segment2', c.customer_segment_2, 'segment3', c.customer_segment_3,
      'seneste_koeb', greatest(c.last_purchase_date, c.last_sales_date),
      'saelger_id', c.assigned_to, 'saelger_navn', pr.full_name, 'saelger_aktiv', coalesce(pr.is_active, false),
      'ikke_kontakt', coalesce(c.ikke_kontakt, false)) ORDER BY c.name, c.id), '[]'::jsonb) INTO v
    FROM public.companies c
    LEFT JOIN public.profiles pr ON pr.id = c.assigned_to
   WHERE c.afloest_af_company_id IS NULL
     AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')
     AND (public.cvr_norm(c.cvr) = ANY(coalesce(_cvr, '{}'::text[])) OR c.id = ANY(coalesce(_ids, '{}'::uuid[])));
  RETURN v;
END $function$;

-- "Giv besked til sælger": beskeden og opfølgningen på kundekortet oprettes i ét trin, og fundet mærkes som behandlet.
-- Opfølgningen står i modtagerens navn, så den vises blandt modtagerens egne opfølgninger. Kunden kontaktes aldrig herfra.
CREATE OR REPLACE FUNCTION public.kunde_paa_vej_besked(_signal uuid, _company uuid, _modtager uuid, _tekst text, _dato date)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  s public.salesbot_signal; c public.companies; v_akt uuid;
  v_tekst text := btrim(coalesce(_tekst, ''));
  v_idag date := (now() AT TIME ZONE 'Europe/Copenhagen')::date;
BEGIN
  PERFORM public._ugens_emner_adgang();
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501'; END IF;
  SELECT * INTO s FROM public.salesbot_signal x WHERE x.id = _signal FOR UPDATE;
  IF s.id IS NULL OR s.kilde <> 'nyhed' OR coalesce(s.data->>'kunde', '') <> 'true' THEN
    RETURN jsonb_build_object('fejl', 'Fundet findes ikke længere');
  END IF;
  -- Låsen gør et dobbeltklik ufarligt: det andet kald venter og ser, at der er taget stilling.
  IF s.behandlet_at IS NOT NULL THEN RETURN jsonb_build_object('fejl', 'Der er allerede taget stilling til fundet'); END IF;
  SELECT * INTO c FROM public.companies x WHERE x.id = _company;
  IF c.id IS NULL OR c.customer_type::text NOT IN ('aktiv_kunde','sovende_kunde','servicekunde')
     OR NOT ((s.cvr IS NOT NULL AND public.cvr_norm(c.cvr) = s.cvr) OR c.id = s.company_id) THEN
    RETURN jsonb_build_object('fejl', 'Kundekortet hører ikke til fundet');
  END IF;
  IF _modtager IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = _modtager AND pr.is_active)
     OR NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _modtager AND r.role IN ('saelger','admin'))
     OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _modtager AND r.role = 'telemarketing') THEN
    RETURN jsonb_build_object('fejl', 'Der skal vælges en aktiv modtager');
  END IF;
  IF length(v_tekst) < 10 OR length(v_tekst) > 500 THEN RETURN jsonb_build_object('fejl', 'Beskeden skal være mellem 10 og 500 tegn'); END IF;
  IF _dato IS NULL OR _dato < v_idag OR _dato > v_idag + 90 THEN RETURN jsonb_build_object('fejl', 'Vælg en opfølgningsdato inden for de næste 90 dage'); END IF;

  INSERT INTO public.activities (company_id, created_by, activity_type, note, next_action, next_followup_date)
  VALUES (c.id, _modtager, 'opfølgning', v_tekst, 'Kontakt kunden om den nye adresse', _dato)
  RETURNING id INTO v_akt;
  INSERT INTO public.notifications (recipient_id, sender_id, company_id, activity_id, message)
  VALUES (_modtager, auth.uid(), c.id, v_akt, v_tekst);
  UPDATE public.salesbot_signal
     SET behandling = 'besked', behandlet_at = now(), behandlet_af = auth.uid(), modtager_id = _modtager, company_id = c.id, activity_id = v_akt
   WHERE id = s.id;
  RETURN jsonb_build_object('ok', true, 'activity_id', v_akt, 'company_id', c.id);
END $function$;

REVOKE ALL ON FUNCTION public.kunde_paa_vej_konti(text[], uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kunde_paa_vej_besked(uuid, uuid, uuid, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kunde_paa_vej_konti(text[], uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kunde_paa_vej_besked(uuid, uuid, uuid, text, date) TO authenticated, service_role;