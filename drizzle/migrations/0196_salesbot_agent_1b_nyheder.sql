ALTER TABLE public.salesbot_job ALTER COLUMN assignment_id DROP NOT NULL;
ALTER TABLE public.salesbot_job
  ADD COLUMN IF NOT EXISTS koersel_id uuid,
  ADD COLUMN IF NOT EXISTS koersel_type text,
  ADD COLUMN IF NOT EXISTS model_valg text;
ALTER TABLE public.salesbot_job ADD CONSTRAINT salesbot_job_koersel_type_check CHECK (koersel_type IS NULL OR koersel_type IN ('nat','manuel','sammenlign'));
ALTER TABLE public.salesbot_job ADD CONSTRAINT salesbot_job_emne_eller_koersel CHECK (assignment_id IS NOT NULL OR koersel_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS salesbot_job_koersel_idx ON public.salesbot_job (koersel_id) WHERE koersel_id IS NOT NULL;
COMMENT ON COLUMN public.salesbot_job.koersel_id IS 'Agent 1B: søgninger for distrikterne i samme kørsel deler koersel_id. Et 1B-job har intet assignment.';
COMMENT ON COLUMN public.salesbot_job.model_valg IS 'Kun "Sammenlign modeller": jobbet kører på denne model i stedet for agentens.';

ALTER TABLE public.salesbot_agenter ADD COLUMN IF NOT EXISTS max_soegninger_nat integer NOT NULL DEFAULT 12;
ALTER TABLE public.salesbot_agenter ADD CONSTRAINT salesbot_agenter_nat_check CHECK (max_soegninger_nat BETWEEN 0 AND 100);

ALTER TABLE public.salesbot_signal
  ADD COLUMN IF NOT EXISTS vurderet_at timestamptz,
  ADD COLUMN IF NOT EXISTS vurderet_af uuid,
  ADD COLUMN IF NOT EXISTS job_id uuid;
CREATE INDEX IF NOT EXISTS salesbot_signal_uafklaret_idx ON public.salesbot_signal (oprettet_at DESC) WHERE cvr IS NULL;

CREATE TABLE public.salesbot_soegeomraade (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  distrikt_id uuid NOT NULL REFERENCES public.distrikter(id) ON DELETE CASCADE,
  byer text[] NOT NULL CHECK (cardinality(byer) BETWEEN 1 AND 6),
  aktiv boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE INDEX salesbot_soegeomraade_distrikt_idx ON public.salesbot_soegeomraade (distrikt_id);
CREATE TABLE public.salesbot_soegeemne (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tekst text NOT NULL UNIQUE CHECK (length(btrim(tekst)) BETWEEN 3 AND 120),
  aktiv boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE TABLE public.salesbot_soegerotation (
  omraade_id uuid NOT NULL REFERENCES public.salesbot_soegeomraade(id) ON DELETE CASCADE,
  emne_id uuid NOT NULL REFERENCES public.salesbot_soegeemne(id) ON DELETE CASCADE,
  sidst_soegt_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (omraade_id, emne_id)
);
COMMENT ON TABLE public.salesbot_soegeomraade IS 'Agent 1B: grupper af 3-4 byer pr. distrikt, som der søges nyheder for. Rettes af administrator.';
COMMENT ON TABLE public.salesbot_soegeemne IS 'Agent 1B: søgeemner (hændelser). Måned og år sættes ind af koden.';
COMMENT ON TABLE public.salesbot_soegerotation IS 'Agent 1B: hvornår hver kombination af område og emne sidst er søgt, så alle dækkes jævnt.';

GRANT SELECT, INSERT, UPDATE, DELETE ON public.salesbot_soegeomraade, public.salesbot_soegeemne TO authenticated;
GRANT SELECT ON public.salesbot_soegerotation TO authenticated;
GRANT ALL ON public.salesbot_soegeomraade, public.salesbot_soegeemne, public.salesbot_soegerotation TO service_role;
ALTER TABLE public.salesbot_soegeomraade ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salesbot_soegeemne ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salesbot_soegerotation ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_soegeomraade_kun_admin ON public.salesbot_soegeomraade FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_soegeomraade AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));
CREATE POLICY salesbot_soegeemne_kun_admin ON public.salesbot_soegeemne FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_soegeemne AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));
CREATE POLICY salesbot_soegerotation_kun_admin ON public.salesbot_soegerotation FOR SELECT TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_soegerotation AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

INSERT INTO public.salesbot_soegeemne (tekst, sort) VALUES
  ('flytter til nyt domicil', 1),
  ('bygger nyt hovedkontor', 2),
  ('samler medarbejdere på én adresse', 3),
  ('åbner ny afdeling eller nyt kontor', 4),
  ('ombygger eller udvider kontoret', 5),
  ('ny facility manager, indkøbschef eller administrationschef', 6),
  ('opkøb eller fusion', 7);

INSERT INTO public.salesbot_soegeomraade (distrikt_id, byer, sort)
SELECT d.id, x.byer, x.sort FROM (VALUES
  ('Midtjylland', ARRAY['Aarhus','Brabrand','Viby J','Tilst'], 1),
  ('Midtjylland', ARRAY['Horsens','Vejle','Hedensted','Skanderborg'], 2),
  ('Midtjylland', ARRAY['Silkeborg','Randers','Bjerringbro'], 3),
  ('Midtjylland', ARRAY['Billund','Brande','Grenaa'], 4),
  ('Nordjylland', ARRAY['Aalborg','Nørresundby','Vodskov'], 1),
  ('Nordjylland', ARRAY['Herning','Holstebro','Struer'], 2),
  ('Nordjylland', ARRAY['Viborg','Randers','Hobro','Aars'], 3),
  ('Nordjylland', ARRAY['Hjørring','Frederikshavn','Brønderslev','Thisted'], 4),
  ('Sønderjylland/Fyn', ARRAY['Odense','Nyborg','Svendborg','Middelfart'], 1),
  ('Sønderjylland/Fyn', ARRAY['Kolding','Fredericia','Vejen'], 2),
  ('Sønderjylland/Fyn', ARRAY['Esbjerg','Ribe','Brørup'], 3),
  ('Sønderjylland/Fyn', ARRAY['Sønderborg','Aabenraa','Haderslev','Tønder'], 4),
  ('Storkøbenhavn', ARRAY['København','Frederiksberg','Nordhavn'], 1),
  ('Storkøbenhavn', ARRAY['Valby','Vanløse','Hvidovre','Rødovre'], 2),
  ('Storkøbenhavn', ARRAY['Glostrup','Albertslund'], 3),
  ('Storkøbenhavn', ARRAY['Kastrup','Tårnby','Dragør'], 4),
  ('Nord- og Nordvestsjælland', ARRAY['Ballerup','Herlev','Søborg','Måløv'], 1),
  ('Nord- og Nordvestsjælland', ARRAY['Kongens Lyngby','Hellerup','Gentofte','Virum'], 2),
  ('Nord- og Nordvestsjælland', ARRAY['Hillerød','Allerød','Hørsholm'], 3),
  ('Nord- og Nordvestsjælland', ARRAY['Taastrup','Hedehusene','Holbæk','Kalundborg'], 4),
  ('Syd- og Midtsjælland', ARRAY['Roskilde','Køge','Greve','Ishøj'], 1),
  ('Syd- og Midtsjælland', ARRAY['Brøndby','Vallensbæk'], 2),
  ('Syd- og Midtsjælland', ARRAY['Slagelse','Ringsted','Sorø','Næstved'], 3),
  ('Syd- og Midtsjælland', ARRAY['Nykøbing F','Maribo','Nakskov','Vordingborg'], 4)
) AS x(navn, byer, sort) JOIN public.distrikter d ON d.navn = x.navn AND d.aktiv;

-- Budgetvagten: også for søgejob (uden emne), med valgt model ved sammenligning. Samme signatur som før.
CREATE OR REPLACE FUNCTION public.salesbot_foer_kald(_job uuid, _reserver numeric)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  s public.salesbot_indstillinger; j public.salesbot_job; a public.salesbot_agenter;
  v_brugt numeric; v_emner integer; v_grund text; v_model text;
  v_md timestamptz := date_trunc('month', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen';
  v_dag timestamptz := date_trunc('day', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen';
BEGIN
  SELECT * INTO s FROM public.salesbot_indstillinger WHERE id FOR UPDATE;
  SELECT * INTO j FROM public.salesbot_job WHERE id = _job FOR UPDATE;
  IF j.id IS NULL OR j.status <> 'koerer' THEN RETURN 'Jobbet kører ikke'; END IF;
  SELECT * INTO a FROM public.salesbot_agenter WHERE kode = j.agent_kode;
  v_model := coalesce(j.model_valg, a.model);

  IF s.id IS NULL OR NOT s.aktiv THEN
    v_grund := coalesce(s.stop_aarsag, 'SalesBot er slukket');
  ELSIF a.kode IS NULL THEN
    v_grund := 'Agent ' || j.agent_kode || ' findes ikke';
  -- En søgning, som en administrator selv har bestilt og bekræftet, kræver ikke, at agenten er tændt.
  ELSIF NOT a.aktiv AND coalesce(j.koersel_type, '') NOT IN ('manuel','sammenlign') THEN
    v_grund := 'Agent ' || j.agent_kode || ' er slukket';
  ELSIF NOT EXISTS (SELECT 1 FROM public.salesbot_modelpriser p WHERE p.model = v_model) THEN
    v_grund := 'Ukendt modelpris for ' || v_model;
  ELSIF _reserver IS NULL OR _reserver < 0 THEN
    v_grund := 'Ugyldig reservation';
  ELSE
    SELECT coalesce(sum(x.pris_usd + x.reserveret_usd), 0) INTO v_brugt
      FROM public.salesbot_job x
     WHERE coalesce(x.startet_at, x.oprettet_at) >= v_md AND x.id <> _job;
    v_brugt := v_brugt + j.pris_usd;
    IF v_brugt + _reserver > s.maanedsloft_usd THEN
      v_grund := 'Månedsloftet på ' || s.maanedsloft_usd || ' USD er nået';
    ELSIF j.assignment_id IS NOT NULL THEN
      -- Døgnkvoten tæller emner; søgninger for et distrikt har intet emne og styres af nattens loft.
      SELECT count(DISTINCT x.assignment_id) INTO v_emner
        FROM public.salesbot_job x
       WHERE x.startet_at >= v_dag AND x.assignment_id IS NOT NULL AND x.assignment_id <> j.assignment_id AND (x.kald > 0 OR x.reserveret_usd > 0);
      IF v_emner >= s.max_emner_pr_doegn THEN
        v_grund := 'Døgnkvoten på ' || s.max_emner_pr_doegn || ' emner er brugt';
      END IF;
    END IF;
  END IF;

  IF v_grund IS NOT NULL THEN
    UPDATE public.salesbot_job SET status = 'stoppet', fejltekst = v_grund, afsluttet_at = now(), reserveret_usd = 0 WHERE id = _job;
    RETURN v_grund;
  END IF;
  UPDATE public.salesbot_job SET reserveret_usd = _reserver, model = v_model WHERE id = _job;
  RETURN NULL;
END $function$;

-- Fastlåst kø gælder kun job for et emne: søgninger for distrikterne står i kø efter hinanden i samme kørsel.
CREATE OR REPLACE FUNCTION public._salesbot_ryd_koe()
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v integer;
BEGIN
  UPDATE public.salesbot_job
     SET status = 'fejl', fejltekst = 'Jobbet startede ikke. Prøv igen', reserveret_usd = 0, afsluttet_at = now()
   WHERE status = 'koe' AND startet_at IS NULL AND oprettet_at <= now() - interval '2 minutes'
     AND assignment_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.salesbot_job x WHERE x.startet_at > now() - interval '2 minutes');
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END $function$;

-- Opretter kørslens job (ét pr. distrikt). Kaldt igen med samme kørsel returneres de samme job.
CREATE OR REPLACE FUNCTION public.salesbot_soeg_opret(_koersel uuid, _type text, _bestilt_af uuid, _job jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v jsonb; x jsonb;
BEGIN
  IF _koersel IS NULL OR _type NOT IN ('nat','manuel','sammenlign') THEN RAISE EXCEPTION 'Ugyldig kørsel'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('salesbot_soeg_opret'));
  IF NOT EXISTS (SELECT 1 FROM public.salesbot_job WHERE koersel_id = _koersel) THEN
    IF EXISTS (SELECT 1 FROM public.salesbot_job WHERE agent_kode = '1B' AND status IN ('koe','koerer') AND oprettet_at > now() - interval '30 minutes') THEN
      RETURN jsonb_build_object('fejl', 'Der kører allerede en søgning');
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(coalesce(_job, '[]'::jsonb)) LOOP
      INSERT INTO public.salesbot_job (agent_kode, assignment_id, koersel_id, koersel_type, model_valg, proeve, bestilt_af, status, fejltekst, afsluttet_at, resultat)
      VALUES ('1B', NULL, _koersel, _type, nullif(x->>'model_valg', ''), _type = 'sammenlign', _bestilt_af,
              CASE WHEN nullif(x->>'stop', '') IS NULL THEN 'koe' ELSE 'stoppet' END,
              nullif(x->>'stop', ''),
              CASE WHEN nullif(x->>'stop', '') IS NULL THEN NULL ELSE now() END,
              coalesce(x->'plan', '{}'::jsonb));
    END LOOP;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'status', j.status) ORDER BY j.oprettet_at, j.id), '[]'::jsonb) INTO v
    FROM public.salesbot_job j WHERE j.koersel_id = _koersel;
  RETURN jsonb_build_object('job', v);
END $function$;

-- Afslutter et søgejob: resultatet lægges oven på planen, og de søgte kombinationer mærkes som søgt (ikke ved sammenligning).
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
     WHERE EXISTS (SELECT 1 FROM public.salesbot_soegeomraade o WHERE o.id = (x->>'omraade_id')::uuid)
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeemne e WHERE e.id = (x->>'emne_id')::uuid)
    ON CONFLICT (omraade_id, emne_id) DO UPDATE SET sidst_soegt_at = excluded.sidst_soegt_at;
  END IF;
  RETURN true;
END $function$;

-- Kandidater til kobling af et fund: emner, kunder og P-enheder, hvis navn indeholder kernen af det fundne navn.
CREATE OR REPLACE FUNCTION public.signal_match_kandidater(_kerne text)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  WITH k AS (SELECT lower(btrim(replace(replace(coalesce(_kerne, ''), '%', ''), '_', ''))) AS q),
  c AS (
    SELECT public.cvr_norm(c.cvr) AS cvr, c.name AS navn, c.city AS bynavn, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS postnr,
           NULL::text AS p, 'crm'::text AS kilde,
           c.customer_type::text IN ('aktiv_kunde','sovende_kunde','servicekunde') AS kunde
      FROM public.companies c, k
     WHERE length(k.q) >= 3 AND lower(c.name) LIKE '%' || k.q || '%'
     ORDER BY length(c.name) LIMIT 40
  ),
  p AS (
    SELECT p.cvr, p.name AS navn, p.city AS bynavn, left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS postnr,
           p.p_number AS p, 'penhed'::text AS kilde, false AS kunde
      FROM public.cvr_penheder p, k
     WHERE p.is_active AND length(k.q) >= 3 AND lower(p.name) LIKE '%' || k.q || '%'
     ORDER BY length(p.name) LIMIT 40
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('cvr', x.cvr, 'navn', x.navn, 'by', x.bynavn, 'postnr', x.postnr, 'p', x.p, 'kilde', x.kilde, 'kunde', x.kunde)), '[]'::jsonb)
    FROM (SELECT * FROM c UNION ALL SELECT * FROM p) x;
$function$;

-- Distriktet for en (ny) adresse: postnummeret, ellers det distrikt, der dækker flest aktive adresser i byen.
CREATE OR REPLACE FUNCTION public.signal_distrikt(_postnr text, _by text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_pz text := left(regexp_replace(coalesce(_postnr, ''), '\D', '', 'g'), 4); v_by text := lower(btrim(coalesce(_by, ''))); r record;
BEGIN
  IF length(v_pz) = 4 THEN
    SELECT d.distrikt_id, d.distrikt_navn INTO r FROM public._distrikt_saelger(v_pz) d;
    IF r.distrikt_id IS NOT NULL THEN RETURN jsonb_build_object('distrikt_id', r.distrikt_id, 'distrikt_navn', r.distrikt_navn); END IF;
  END IF;
  IF v_by = '' THEN RETURN NULL; END IF;
  SELECT d.distrikt_id, d.distrikt_navn INTO r
    FROM (SELECT left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS pz, count(*) AS n
            FROM public.cvr_penheder p
           WHERE p.is_active AND (lower(btrim(p.city)) = v_by OR lower(p.city) LIKE v_by || ' %')
           GROUP BY 1) z
    CROSS JOIN LATERAL public._distrikt_saelger(z.pz) d
   GROUP BY d.distrikt_id, d.distrikt_navn ORDER BY sum(z.n) DESC LIMIT 1;
  IF r.distrikt_id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('distrikt_id', r.distrikt_id, 'distrikt_navn', r.distrikt_navn);
END $function$;

REVOKE ALL ON FUNCTION public.salesbot_soeg_opret(uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salesbot_gem_soegning(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.signal_match_kandidater(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.signal_distrikt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salesbot_soeg_opret(uuid, text, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_gem_soegning(uuid, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.signal_match_kandidater(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.signal_distrikt(text, text) TO service_role;