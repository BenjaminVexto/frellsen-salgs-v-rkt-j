ALTER TABLE public.cvr_penheder
  ADD COLUMN IF NOT EXISTS startdato date,
  ADD COLUMN IF NOT EXISTS flyttet_dato date,
  ADD COLUMN IF NOT EXISTS ansatte_serie text,
  ADD COLUMN IF NOT EXISTS ansatte_foer integer,
  ADD COLUMN IF NOT EXISTS ansatte_foer_interval text,
  ADD COLUMN IF NOT EXISTS ansatte_foer_periode text,
  ADD COLUMN IF NOT EXISTS reklamebeskyttet boolean,
  ADD COLUMN IF NOT EXISTS reklame_tjekket_at timestamptz;

ALTER TABLE public.cvr_penhed_sync_status
  ADD COLUMN IF NOT EXISTS reklamebeskyttet boolean,
  ADD COLUMN IF NOT EXISTS reklame_tjekket_at timestamptz,
  ADD COLUMN IF NOT EXISTS cvr_status text,
  ADD COLUMN IF NOT EXISTS branchekode text;

ALTER TABLE public.salesbot_indstillinger ADD COLUMN IF NOT EXISTS emne_sync_fra timestamptz;

-- Brancheregler
CREATE TABLE public.salesbot_brancheregel (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('kode','ord')),
  vaerdi text NOT NULL CHECK (length(btrim(vaerdi)) BETWEEN 2 AND 60),
  handling text NOT NULL CHECK (handling IN ('fravaelg','marker')),
  maerke text,
  note text,
  aktiv boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE (type, vaerdi)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.salesbot_brancheregel TO authenticated;
GRANT ALL ON public.salesbot_brancheregel TO service_role;
ALTER TABLE public.salesbot_brancheregel ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_brancheregel_kun_admin ON public.salesbot_brancheregel FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_brancheregel AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

INSERT INTO public.salesbot_brancheregel (type, vaerdi, handling, maerke, note) VALUES
  ('kode','55','fravaelg',NULL,'Overnatning'),
  ('kode','56','fravaelg',NULL,'Restauration, catering og kantiner'),
  ('kode','78','fravaelg',NULL,'Vikarbureauer og arbejdsformidling'),
  ('kode','84','fravaelg',NULL,'Offentlig forvaltning'),
  ('kode','85','fravaelg',NULL,'Undervisning'),
  ('kode','87','fravaelg',NULL,'Døgninstitutioner'),
  ('kode','88','fravaelg',NULL,'Sociale institutioner'),
  ('kode','1083','fravaelg',NULL,'Forarbejdning af te og kaffe'),
  ('kode','4637','fravaelg',NULL,'Engroshandel med kaffe, te, kakao og krydderier'),
  ('kode','5137','fravaelg',NULL,'Engroshandel med kaffe og te (gammel branchekode)'),
  ('ord','kaffe','fravaelg',NULL,'Ord i navnet'),
  ('ord','coffee','fravaelg',NULL,'Ord i navnet'),
  ('ord','vending','fravaelg',NULL,'Ord i navnet'),
  ('ord','kantine','fravaelg',NULL,'Ord i navnet'),
  ('kode','41','marker','Mange ansatte kan være ude af huset','Byggeri'),
  ('kode','42','marker','Mange ansatte kan være ude af huset','Anlæg'),
  ('kode','43','marker','Mange ansatte kan være ude af huset','Håndværk og installation'),
  ('kode','81','marker','Mange ansatte kan være ude af huset','Rengøring og ejendomsservice'),
  ('kode','80','marker','Mange ansatte kan være ude af huset','Vagt'),
  ('kode','49','marker','Mange ansatte kan være ude af huset','Transport'),
  ('kode','47','marker','Butik, ofte mange deltidsansatte','Detailhandel');

-- Forslag
CREATE TABLE public.salesbot_emneforslag (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uge date NOT NULL,
  distrikt_id uuid NOT NULL,
  distrikt_navn text,
  saelger_user_id uuid,
  p_nummer text NOT NULL,
  cvr text NOT NULL,
  navn text NOT NULL,
  adresse text,
  postnr text,
  by text,
  ansatte integer,
  ansatte_tekst text NOT NULL DEFAULT '',
  branchekode text,
  trin integer NOT NULL,
  begrundelse text NOT NULL,
  maerker text[] NOT NULL DEFAULT '{}',
  advarsler text[] NOT NULL DEFAULT '{}',
  reklame text NOT NULL DEFAULT 'ikke_tjekket' CHECK (reklame IN ('ja','nej','ikke_tjekket')),
  ringeliste text,
  raekke integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'foreslaaet' CHECK (status IN ('foreslaaet','godkendt','afvist')),
  aarsag text CHECK (aarsag IN ('ikke_relevant','ikke_nu','kunde_konkurrent')),
  behandlet_at timestamptz,
  behandlet_af uuid,
  company_id uuid,
  oprettet_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX salesbot_emneforslag_aaben_uq ON public.salesbot_emneforslag (p_nummer) WHERE status = 'foreslaaet';
CREATE INDEX salesbot_emneforslag_uge_idx ON public.salesbot_emneforslag (uge, distrikt_id);
CREATE INDEX salesbot_emneforslag_afvist_idx ON public.salesbot_emneforslag (p_nummer) WHERE status = 'afvist';
GRANT SELECT, INSERT, UPDATE, DELETE ON public.salesbot_emneforslag TO authenticated;
GRANT ALL ON public.salesbot_emneforslag TO service_role;
ALTER TABLE public.salesbot_emneforslag ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_emneforslag_kun_admin ON public.salesbot_emneforslag FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_emneforslag AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Kørsler
CREATE TABLE public.salesbot_emnekoersel (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uge date NOT NULL,
  kilde text NOT NULL CHECK (kilde IN ('plan','manuel')),
  startet_af uuid,
  vurderet integer NOT NULL DEFAULT 0,
  foreslaaet integer NOT NULL DEFAULT 0,
  frafald jsonb NOT NULL DEFAULT '{}'::jsonb,
  regler jsonb NOT NULL DEFAULT '[]'::jsonb,
  oprettet_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX salesbot_emnekoersel_tid_idx ON public.salesbot_emnekoersel (oprettet_at DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.salesbot_emnekoersel TO authenticated;
GRANT ALL ON public.salesbot_emnekoersel TO service_role;
ALTER TABLE public.salesbot_emnekoersel ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_emnekoersel_kun_admin ON public.salesbot_emnekoersel FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid())))) WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_emnekoersel AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Adgang: administrator eller serveren selv (den planlagte kørsel).
CREATE OR REPLACE FUNCTION public._ugens_emner_adgang() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role' THEN RETURN; END IF;
  IF auth.uid() IS NULL OR public.er_telemarketing() OR NOT coalesce(public.is_admin(auth.uid()), false) THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public._ugens_emner_adgang() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._ugens_emner_adgang() TO authenticated, service_role;

-- Grundlaget for udvælgelsen: ét opslag, kun læsning. Sortering, brancheregler og afvisninger afgøres i koden (salesbot/emner.ts).
CREATE OR REPLACE FUNCTION public.ugens_emner_grundlag() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  WITH konti AS MATERIALIZED (
    SELECT c.id, public.cvr_norm(c.cvr) AS cvr, public.cvr_norm(c.parent_cvr) AS pcvr, c.customer_type::text AS ct, c.name,
           coalesce(c.ikke_kontakt, false) AS ikke_kontakt,
           (public.kundetype(c.customer_segment_3) = 'offentlig' OR coalesce(c.is_public, false) OR c.institution_type IS NOT NULL) AS off,
           c.main_branch_code
    FROM public.companies c
    WHERE public.cvr_norm(c.cvr) IS NOT NULL
  ),
  pr_cvr AS MATERIALIZED (
    SELECT k.cvr,
      bool_or(k.ct IN ('aktiv_kunde','sovende_kunde','servicekunde')) AS kunde,
      bool_or(k.ct = 'tidligere_kunde') AS tidligere,
      bool_or(k.ikke_kontakt) AS ikke_kontakt,
      bool_or(k.off) AS off,
      max(k.name) AS navn,
      max(k.main_branch_code) AS vbranche,
      max(k.pcvr) AS pcvr,
      array_agg(k.id) FILTER (WHERE k.ct = 'nyt_emne') AS emne_ids
    FROM konti k GROUP BY k.cvr
  ),
  pen AS MATERIALIZED (
    SELECT p.*, coalesce(p.ansatte_praecis, p.ansatte_estimat) AS ans,
           left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS pz
    FROM public.cvr_penheder p WHERE p.is_active
  ),
  -- Samme regel som kundetjekket: en sælger arbejder med emnet (åben salgsmulighed, aktivitet 90 dage, egen liste) eller det står på en ringeliste.
  tjek AS MATERIALIZED (
    SELECT * FROM public._kundetjek_firmaer(ARRAY(
      SELECT unnest(c.emne_ids) FROM pr_cvr c
      WHERE NOT c.kunde AND NOT c.tidligere AND c.emne_ids IS NOT NULL
        AND EXISTS (SELECT 1 FROM pen p WHERE p.cvr = c.cvr AND p.ans >= 25)))
  ),
  tjek_cvr AS MATERIALIZED (
    SELECT k.cvr, bool_or(t.status = 'saelger_arbejder') AS dialog, max(t.liste_navn) AS ringeliste
    FROM tjek t JOIN konti k ON k.id = t.company_id GROUP BY k.cvr
  ),
  nej AS MATERIALIZED (
    SELECT DISTINCT k.cvr FROM public.contact_list_assignments a JOIN konti k ON k.id = a.company_id
     WHERE a.status::text IN ('ikke_interesseret','oensker_ikke_kontakt','ikke_relevant','tabt')
    UNION
    SELECT DISTINCT k.cvr FROM public.sales_opportunities o JOIN konti k ON k.id = o.company_id
     WHERE coalesce(o.status_v2::text, o.status::text) = 'tabt'
  ),
  tilbud AS MATERIALIZED (
    SELECT DISTINCT k.cvr FROM public.quotes q JOIN konti k ON k.id = q.company_id
     WHERE q.status::text IN ('kladde','sendt','under_opfølgning')
  ),
  opp_p AS MATERIALIZED (
    SELECT DISTINCT o.p_nummer FROM public.sales_opportunities o
     WHERE o.p_nummer IS NOT NULL AND coalesce(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt')
  ),
  alle AS MATERIALIZED (
    SELECT p.p_number, p.cvr, coalesce(nullif(btrim(p.name), ''), c.navn, 'Ukendt navn') AS navn, c.navn AS vnavn,
      p.address, p.pz, p.city, p.ans, p.ansatte_praecis, p.ansatte_interval, p.beskaeftigelse_periode, p.ansatte_serie,
      p.ansatte_foer, p.ansatte_foer_interval, p.ansatte_foer_periode, p.startdato, p.flyttet_dato, p.branch_code,
      p.reklamebeskyttet AS rp, s.reklamebeskyttet AS rv,
      coalesce(s.branchekode, e.branchekode, c.vbranche) AS vbranche,
      c.pcvr, t.ringeliste,
      CASE
        WHEN c.cvr IS NULL THEN 'ikke_i_crm'
        WHEN c.kunde THEN 'kunde'
        WHEN c.tidligere THEN 'tidligere_kunde'
        WHEN c.ikke_kontakt OR bl.cvr IS NOT NULL THEN 'ikke_kontakt'
        WHEN n.cvr IS NOT NULL THEN 'sagt_nej'
        WHEN coalesce(t.dialog, false) OR tb.cvr IS NOT NULL OR op.p_nummer IS NOT NULL THEN 'i_dialog'
        WHEN coalesce(s.cvr_status, e.cvr_status) IS NOT NULL AND upper(coalesce(s.cvr_status, e.cvr_status)) NOT IN ('NORMAL','AKTIV') THEN 'ophoert'
        WHEN c.off THEN 'offentlig'
        WHEN p.ans IS NULL THEN 'ukendt_ansatte'
        WHEN p.ans < 25 THEN 'under_25'
      END AS frafald
    FROM pen p
    LEFT JOIN pr_cvr c ON c.cvr = p.cvr
    LEFT JOIN public.cvr_penhed_sync_status s ON s.cvr = p.cvr
    LEFT JOIN public.cvr_enhed e ON e.cvr = p.cvr
    LEFT JOIN public.cvr_blocklist bl ON bl.cvr = p.cvr
    LEFT JOIN nej n ON n.cvr = p.cvr
    LEFT JOIN tilbud tb ON tb.cvr = p.cvr
    LEFT JOIN opp_p op ON op.p_nummer = p.p_number
    LEFT JOIN tjek_cvr t ON t.cvr = p.cvr
  ),
  kundeadr AS MATERIALIZED (
    SELECT x.z, x.v, x.h, min(x.navn) AS navn FROM (
      SELECT left(regexp_replace(coalesce(l.zip_norm::text, l.zip, ''), '\D', '', 'g'), 4) AS z,
             public.addr_n_vej(l.address) AS v, public.addr_n_husnr(l.address) AS h, c.name AS navn
        FROM public.locations l JOIN public.companies c ON c.id = l.company_id
       WHERE c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')
      UNION ALL
      SELECT left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4), public.addr_n_vej(c.address), public.addr_n_husnr(c.address), c.name
        FROM public.companies c WHERE c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')
    ) x WHERE x.z <> '' AND x.v IS NOT NULL AND x.h IS NOT NULL GROUP BY x.z, x.v, x.h
  ),
  kand AS MATERIALIZED (
    SELECT a.*, d.distrikt_id, d.distrikt_navn, d.saelger_user_id,
      (SELECT ka.navn FROM kundeadr ka WHERE ka.z = a.pz AND ka.v = public.addr_n_vej(a.address) AND ka.h = public.addr_n_husnr(a.address) LIMIT 1) AS deler_adresse,
      (SELECT pk.navn FROM pr_cvr pk WHERE pk.cvr = a.pcvr AND pk.kunde LIMIT 1) AS parent_kunde
    FROM alle a
    LEFT JOIN LATERAL public._distrikt_saelger(a.pz) d ON true
    WHERE a.frafald IS NULL
  )
  SELECT jsonb_build_object(
    'vurderet', (SELECT count(*) FROM alle),
    'frafald', coalesce((SELECT jsonb_object_agg(x.f, x.n) FROM (
        SELECT a.frafald AS f, count(*) AS n FROM alle a WHERE a.frafald IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT 'uden_distrikt', count(*) FROM kand k WHERE k.distrikt_id IS NULL OR k.saelger_user_id IS NULL HAVING count(*) > 0
      ) x), '{}'::jsonb),
    'kandidater', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'p', k.p_number, 'cvr', k.cvr, 'navn', k.navn, 'vnavn', k.vnavn, 'adresse', k.address, 'postnr', k.pz, 'by', k.city,
        'ansatte', k.ans, 'praecis', k.ansatte_praecis IS NOT NULL, 'interval', k.ansatte_interval, 'periode', k.beskaeftigelse_periode,
        'serie', k.ansatte_serie, 'foer', k.ansatte_foer, 'foer_interval', k.ansatte_foer_interval, 'foer_periode', k.ansatte_foer_periode,
        'startdato', k.startdato, 'flyttet', k.flyttet_dato, 'branche', k.branch_code, 'vbranche', k.vbranche,
        'reklame_p', k.rp, 'reklame_v', k.rv,
        'distrikt_id', k.distrikt_id, 'distrikt_navn', k.distrikt_navn, 'saelger', k.saelger_user_id,
        'ringeliste', k.ringeliste, 'deler_adresse', k.deler_adresse, 'parent_kunde', k.parent_kunde))
      FROM kand k WHERE k.distrikt_id IS NOT NULL AND k.saelger_user_id IS NOT NULL), '[]'::jsonb),
    'afvisninger', coalesce((SELECT jsonb_agg(jsonb_build_object('p', f.p_nummer, 'cvr', f.cvr, 'aarsag', f.aarsag, 'at', f.behandlet_at))
      FROM public.salesbot_emneforslag f WHERE f.status = 'afvist'), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.ugens_emner_grundlag() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ugens_emner_grundlag() TO authenticated, service_role;

-- Gemmer forslag uden dubletter. _erstat: ikke-behandlede forslag erstattes. Højst _maks åbne + godkendte pr. distrikt i ugen.
CREATE OR REPLACE FUNCTION public.ugens_emner_gem(_uge date, _raekker jsonb, _erstat boolean, _maks integer, _koersel jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r jsonb; v_n integer := 0; v_i integer; v_d uuid;
BEGIN
  PERFORM public._ugens_emner_adgang();
  PERFORM pg_advisory_xact_lock(hashtextextended('ugens_emner', 0));
  IF _erstat THEN
    DELETE FROM public.salesbot_emneforslag WHERE status = 'foreslaaet';
  END IF;
  FOR r IN SELECT x FROM jsonb_array_elements(coalesce(_raekker, '[]'::jsonb)) x ORDER BY (x->>'raekke')::int LOOP
    v_d := (r->>'distrikt_id')::uuid;
    CONTINUE WHEN (SELECT count(*) FROM public.salesbot_emneforslag f
                    WHERE f.uge = _uge AND f.distrikt_id = v_d AND f.status IN ('foreslaaet','godkendt')) >= _maks;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.salesbot_emneforslag f
                    WHERE f.uge = _uge AND f.distrikt_id = v_d AND f.cvr = r->>'cvr' AND f.status IN ('foreslaaet','godkendt'));
    INSERT INTO public.salesbot_emneforslag
      (uge, distrikt_id, distrikt_navn, saelger_user_id, p_nummer, cvr, navn, adresse, postnr, by, ansatte, ansatte_tekst,
       branchekode, trin, begrundelse, maerker, advarsler, reklame, ringeliste, raekke)
    VALUES (_uge, v_d, r->>'distrikt_navn', nullif(r->>'saelger_user_id','')::uuid, r->>'p_nummer', r->>'cvr', r->>'navn',
       r->>'adresse', r->>'postnr', r->>'by', nullif(r->>'ansatte','')::int, coalesce(r->>'ansatte_tekst',''),
       r->>'branchekode', (r->>'trin')::int, r->>'begrundelse',
       ARRAY(SELECT jsonb_array_elements_text(coalesce(r->'maerker','[]'::jsonb))),
       ARRAY(SELECT jsonb_array_elements_text(coalesce(r->'advarsler','[]'::jsonb))),
       coalesce(r->>'reklame','ikke_tjekket'), r->>'ringeliste', (r->>'raekke')::int)
    ON CONFLICT (p_nummer) WHERE status = 'foreslaaet' DO NOTHING;
    GET DIAGNOSTICS v_i = ROW_COUNT;
    v_n := v_n + v_i;
  END LOOP;
  IF _koersel IS NOT NULL THEN
    INSERT INTO public.salesbot_emnekoersel (uge, kilde, startet_af, vurderet, foreslaaet, frafald, regler)
    VALUES (_uge, _koersel->>'kilde', auth.uid(), coalesce((_koersel->>'vurderet')::int, 0), v_n,
            coalesce(_koersel->'frafald', '{}'::jsonb), coalesce(_koersel->'regler', '[]'::jsonb));
  END IF;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.ugens_emner_gem(date, jsonb, boolean, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ugens_emner_gem(date, jsonb, boolean, integer, jsonb) TO authenticated, service_role;

-- Virksomhedskort til et forslag: genbrug et emne-kort på præcis samme adresse, ellers opret et nyt med P-enhedens adresse.
CREATE OR REPLACE FUNCTION public.ugens_emner_virksomhed(_forslag uuid, _opret boolean)
RETURNS TABLE(company_id uuid, soester_id uuid, oprettet boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f public.salesbot_emneforslag; v_id uuid; v_s uuid;
BEGIN
  PERFORM public._ugens_emner_adgang();
  SELECT * INTO f FROM public.salesbot_emneforslag x WHERE x.id = _forslag;
  IF f.id IS NULL THEN RAISE EXCEPTION 'Ukendt forslag'; END IF;
  SELECT c.id INTO v_id FROM public.companies c
   WHERE public.cvr_norm(c.cvr) = f.cvr AND c.customer_type = 'nyt_emne' AND NOT coalesce(c.ikke_kontakt, false)
     AND left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = f.postnr
     AND public.addr_n_vej(c.address) = public.addr_n_vej(f.adresse)
     AND public.addr_n_husnr(c.address) = public.addr_n_husnr(f.adresse)
   ORDER BY c.created_at LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN QUERY SELECT v_id, NULL::uuid, false; RETURN; END IF;
  -- "Samme virksomhed" i listereglen er samme CVR og postnr.: bruges til konflikttjek, før et nyt kort oprettes.
  SELECT c.id INTO v_s FROM public.companies c WHERE c.cvr = f.cvr AND c.zip = f.postnr ORDER BY c.created_at LIMIT 1;
  IF NOT _opret THEN RETURN QUERY SELECT NULL::uuid, v_s, false; RETURN; END IF;
  IF f.status <> 'foreslaaet' THEN RAISE EXCEPTION 'Forslaget er allerede behandlet'; END IF;
  IF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = f.cvr
              AND (c.customer_type <> 'nyt_emne' OR coalesce(c.ikke_kontakt, false))) THEN
    RAISE EXCEPTION 'Virksomheden er kunde eller ønsker ikke kontakt';
  END IF;
  INSERT INTO public.companies (cvr, name, address, zip, city, main_branch_code, employees, customer_type, sources,
                                source_created_by, source_updated_at, assigned_to)
  VALUES (f.cvr, f.navn, f.adresse, f.postnr, f.by, f.branchekode, f.ansatte, 'nyt_emne', ARRAY['cvr'],
          auth.uid(), now(), f.saelger_user_id)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_s, true;
END $$;
REVOKE ALL ON FUNCTION public.ugens_emner_virksomhed(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ugens_emner_virksomhed(uuid, boolean) TO authenticated, service_role;

-- CVR-køen: emner (nyt_emne) genopfriskes efter kunderne, få ad gangen, men først når emne_sync_fra er sat.
CREATE OR REPLACE FUNCTION public.queue_penhed_sync_naeste()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cvrs text[];
  v_fra timestamptz;
  v_emner text[];
BEGIN
  IF EXISTS (SELECT 1 FROM public.cvr_penhed_sync_jobs WHERE status IN ('pending','processing')) THEN
    RETURN 0;
  END IF;

  WITH k AS (
    SELECT c.cvr,
           min(CASE c.customer_type
                 WHEN 'aktiv_kunde' THEN 1
                 WHEN 'sovende_kunde' THEN 2
                 WHEN 'servicekunde' THEN 3
                 WHEN 'tidligere_kunde' THEN 4
               END) AS rang
    FROM public.companies c
    WHERE c.cvr ~ '^\d{8}$'
      AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde','tidligere_kunde')
      AND public.kundetype(c.customer_segment_3) NOT IN ('intern','offentlig')
      AND NOT EXISTS (SELECT 1 FROM public.cvr_blocklist b WHERE b.cvr = c.cvr)
    GROUP BY c.cvr
  ),
  valgt AS (
    SELECT k.cvr
    FROM k
    LEFT JOIN public.cvr_penhed_sync_status s ON s.cvr = k.cvr
    WHERE NOT (s.last_status = 'fejl' AND coalesce(s.last_synced_at, '-infinity'::timestamptz) > now() - interval '24 hours')
      AND (
        s.prioritet_override_at IS NOT NULL
        OR s.cvr IS NULL
        OR (k.rang = 1 AND s.last_synced_at < now() - interval '30 days')
        OR (k.rang > 1 AND s.last_synced_at < now() - interval '90 days')
      )
    ORDER BY
      CASE WHEN s.prioritet_override_at IS NOT NULL THEN 0
           WHEN s.cvr IS NULL THEN 1
           ELSE 2 END,
      s.prioritet_override_at NULLS LAST,
      k.rang,
      s.last_synced_at NULLS FIRST
    LIMIT 25
  )
  SELECT array_agg(cvr) INTO v_cvrs FROM valgt;

  SELECT i.emne_sync_fra INTO v_fra FROM public.salesbot_indstillinger i WHERE i.id;
  IF v_fra IS NOT NULL AND coalesce(array_length(v_cvrs, 1), 0) < 25 THEN
    WITH e AS (
      SELECT c.cvr
      FROM public.companies c
      WHERE c.cvr ~ '^\d{8}$'
        AND c.customer_type = 'nyt_emne'
        AND public.kundetype(c.customer_segment_3) NOT IN ('intern','offentlig')
        AND NOT coalesce(c.is_public, false)
        AND NOT coalesce(c.ikke_kontakt, false)
        AND NOT EXISTS (SELECT 1 FROM public.cvr_blocklist b WHERE b.cvr = c.cvr)
        AND NOT EXISTS (SELECT 1 FROM public.companies k WHERE k.cvr = c.cvr AND k.customer_type <> 'nyt_emne')
      GROUP BY c.cvr
    ),
    due AS (
      SELECT e.cvr
      FROM e LEFT JOIN public.cvr_penhed_sync_status s ON s.cvr = e.cvr
      WHERE NOT (s.last_status = 'fejl' AND coalesce(s.last_synced_at, '-infinity'::timestamptz) > now() - interval '24 hours')
        AND (s.cvr IS NULL OR s.last_synced_at IS NULL OR s.last_synced_at < greatest(v_fra, now() - interval '30 days'))
      ORDER BY s.last_synced_at NULLS FIRST, e.cvr
      -- Jævn fordeling: 144 job i døgnet; mindst 2 emner pr. job rækker til ca. 8.600 emner på 30 dage.
      LIMIT least(25 - coalesce(array_length(v_cvrs, 1), 0), greatest(2, ceil((SELECT count(*) FROM e) / 3400.0)::int))
    )
    SELECT array_agg(cvr) INTO v_emner FROM due;
    IF v_emner IS NOT NULL THEN v_cvrs := coalesce(v_cvrs, '{}'::text[]) || v_emner; END IF;
  END IF;

  IF v_cvrs IS NULL THEN RETURN 0; END IF;

  INSERT INTO public.cvr_penhed_sync_jobs (cvrs) VALUES (v_cvrs);
  UPDATE public.cvr_penhed_sync_status SET prioritet_override_at = NULL WHERE cvr = ANY(v_cvrs);
  RETURN 1;
END
$function$;