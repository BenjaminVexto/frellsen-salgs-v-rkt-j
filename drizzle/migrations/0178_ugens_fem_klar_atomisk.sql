CREATE FUNCTION public.ugens_fem_klar(
  _saelger uuid, _raekke uuid, _type text, _note text, _resultat text, _opfoelgning date, _afdeling integer, _maskiner jsonb
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  r public.forlaengelse_ugens_fem;
  v_m jsonb := coalesce(_maskiner, '[]'::jsonb);
  v_note text := nullif(btrim(coalesce(_note, '')), '');
  v_status text;
  v_foer jsonb;
  v_akt uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ugens_fem:' || _saelger::text));
  SELECT * INTO r FROM public.forlaengelse_ugens_fem WHERE id = _raekke FOR UPDATE;
  IF NOT FOUND OR r.saelger_id IS DISTINCT FROM _saelger THEN
    RAISE EXCEPTION 'Du kan kun ændre dine egne kunder i Ugens fem.';
  END IF;
  IF r.klaret_at IS NOT NULL THEN
    RAISE EXCEPTION 'Kunden er allerede klaret.';
  END IF;
  IF _type = 'talt' THEN
    IF v_note IS NULL THEN RAISE EXCEPTION 'Skriv en note.'; END IF;
    IF _resultat IS NULL OR _resultat NOT IN ('kontaktet', 'afventer_kunde', 'fornyet', 'tabt') THEN
      RAISE EXCEPTION 'Vælg et resultat.';
    END IF;
    v_status := _resultat;
  ELSIF _type = 'booket' THEN
    IF _opfoelgning IS NULL THEN RAISE EXCEPTION 'Vælg en opfølgningsdato.'; END IF;
    v_status := 'kontaktet';
  ELSE
    RAISE EXCEPTION 'Ukendt handling.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.companies c
    JOIN public.user_afdeling_access a ON a.afdeling_nr = c.afdeling_nr AND a.user_id = _saelger
    WHERE c.id = r.company_id
  ) THEN
    RAISE EXCEPTION 'Du har ikke adgang til kunden.';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v_m)) <> (
    SELECT count(*) FROM jsonb_array_elements(v_m) m
    JOIN public.locations l ON l.id = (m->>'location_id')::uuid AND l.company_id = r.company_id
  ) THEN
    RAISE EXCEPTION 'Maskinerne hører ikke til kunden. Genindlæs siden.';
  END IF;

  INSERT INTO public.activities (company_id, created_by, activity_type, note, next_followup_date, afdeling_nr)
  VALUES (
    r.company_id, _saelger,
    (CASE WHEN _type = 'talt' THEN 'telefonopkald' ELSE 'opfølgning_aftalt' END)::public.activity_type,
    v_note,
    CASE WHEN _type = 'booket' THEN _opfoelgning END,
    coalesce(_afdeling, 11)
  )
  RETURNING id INTO v_akt;

  SELECT coalesce(jsonb_object_agg(m->>'serienr', m->'status_foer'), '{}'::jsonb) INTO v_foer
  FROM jsonb_array_elements(v_m) m;

  INSERT INTO public.machine_agreement_status (serienr, location_id, company_id, afdeling_nr, status, binding_ophor, updated_by)
  SELECT m->>'serienr', l.id, r.company_id, coalesce(l.afdeling_nr, c.afdeling_nr, 11), v_status, (m->>'binding_ophor')::date, _saelger
  FROM jsonb_array_elements(v_m) m
  JOIN public.locations l ON l.id = (m->>'location_id')::uuid AND l.company_id = r.company_id
  JOIN public.companies c ON c.id = l.company_id
  ON CONFLICT (serienr) DO UPDATE SET
    location_id = EXCLUDED.location_id, company_id = EXCLUDED.company_id, afdeling_nr = EXCLUDED.afdeling_nr,
    status = EXCLUDED.status, binding_ophor = EXCLUDED.binding_ophor, updated_by = EXCLUDED.updated_by;

  UPDATE public.forlaengelse_ugens_fem
     SET klaret_at = now(), klaret_type = _type,
         resultat = CASE WHEN _type = 'talt' THEN _resultat END,
         opfoelgning_dato = CASE WHEN _type = 'booket' THEN _opfoelgning END,
         activity_id = v_akt, status_foer = v_foer
   WHERE id = r.id;
  RETURN v_akt;
END $$;

CREATE FUNCTION public.ugens_fem_fortryd(_saelger uuid, _raekke uuid) RETURNS boolean
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  r public.forlaengelse_ugens_fem;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ugens_fem:' || _saelger::text));
  SELECT * INTO r FROM public.forlaengelse_ugens_fem WHERE id = _raekke FOR UPDATE;
  IF NOT FOUND OR r.saelger_id IS DISTINCT FROM _saelger THEN
    RAISE EXCEPTION 'Du kan kun ændre dine egne kunder i Ugens fem.';
  END IF;
  IF r.klaret_at IS NULL THEN
    RAISE EXCEPTION 'Kunden er ikke klaret.';
  END IF;
  IF (r.klaret_at AT TIME ZONE 'Europe/Copenhagen')::date <> (now() AT TIME ZONE 'Europe/Copenhagen')::date THEN
    RAISE EXCEPTION 'Fortryd kan kun bruges samme dag.';
  END IF;

  -- Status tilbage: uden tidligere status fjernes rækken, ellers sættes den gamle status igen.
  DELETE FROM public.machine_agreement_status s
   USING jsonb_each(coalesce(r.status_foer, '{}'::jsonb)) f
   WHERE s.serienr = f.key AND s.company_id = r.company_id AND jsonb_typeof(f.value) = 'null';
  UPDATE public.machine_agreement_status s
     SET status = f.value #>> '{}', updated_by = _saelger
    FROM jsonb_each(coalesce(r.status_foer, '{}'::jsonb)) f
   WHERE s.serienr = f.key AND s.company_id = r.company_id AND jsonb_typeof(f.value) = 'string';

  -- Noten (aktiviteten) bliver på kunden; kun koppen tømmes.
  UPDATE public.forlaengelse_ugens_fem
     SET klaret_at = NULL, klaret_type = NULL, resultat = NULL, opfoelgning_dato = NULL, activity_id = NULL, status_foer = NULL
   WHERE id = r.id;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.ugens_fem_klar(uuid, uuid, text, text, text, date, integer, jsonb), public.ugens_fem_fortryd(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ugens_fem_klar(uuid, uuid, text, text, text, date, integer, jsonb), public.ugens_fem_fortryd(uuid, uuid) TO service_role;