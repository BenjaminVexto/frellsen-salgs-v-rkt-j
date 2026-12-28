CREATE OR REPLACE FUNCTION public.salesbot_gem_kontakt(_job uuid, _r jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  j public.salesbot_job; a public.contact_list_assignments;
  v_navn text := nullif(btrim(_r->>'navn'), '');
  v_opl text := nullif(btrim(_r->>'oplysning'), '');
  v_side text := lower(nullif(btrim(_r->>'hjemmeside'), ''));
  v_indgang boolean := coalesce((_r->'indgang') = 'true'::jsonb, false);
  v_res jsonb := coalesce(_r, '{}'::jsonb);
  v_kontakt uuid; v_primaer boolean; v_naeste uuid;
BEGIN
  SELECT * INTO j FROM public.salesbot_job WHERE id = _job AND status = 'koerer' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Jobbet kører ikke'; END IF;
  -- En prøvekørsel skriver aldrig andet end jobloggen, uanset hvem der kalder.
  IF j.proeve THEN
    PERFORM public.salesbot_gem_proeve(_job, _r);
    RETURN NULL;
  END IF;
  SELECT * INTO a FROM public.contact_list_assignments WHERE id = j.assignment_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('salesbot_kontakt:' || a.company_id::text));

  IF v_navn IS NOT NULL AND (_r->>'sikkerhed') IN ('hoej','middel') THEN
    IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.company_id = a.company_id AND lower(btrim(c.name)) = lower(v_navn)) THEN
      v_res := v_res || jsonb_build_object('kontakt', 'fandtes');
    ELSE
      v_primaer := NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.company_id = a.company_id AND c.is_primary AND c.kilde <> 'cvr');
      IF v_primaer THEN
        UPDATE public.contacts SET is_primary = false WHERE company_id = a.company_id AND is_primary;
      END IF;
      INSERT INTO public.contacts (company_id, name, title, phone, email, is_primary, notes, kilde)
      VALUES (a.company_id, v_navn, nullif(btrim(_r->>'titel'), ''), nullif(btrim(_r->>'telefon'), ''), nullif(btrim(_r->>'mail'), ''), v_primaer,
              'Fundet ved søgning ' || to_char(now() AT TIME ZONE 'Europe/Copenhagen', 'DD.MM.YYYY')
                || CASE WHEN v_indgang THEN '. Indgang, ikke nødvendigvis ansvarlig' ELSE '' END
                || coalesce(', ' || nullif(btrim(_r->>'kilde_url'), ''), ''),
              'crm')
      RETURNING id INTO v_kontakt;
      v_res := v_res || jsonb_build_object('kontakt', 'oprettet', 'kontakt_id', v_kontakt, 'primaer', v_primaer);
    END IF;
  END IF;

  -- Hjemmesiden gemmes kun, når feltet er tomt, virksomheden er et nyt emne, og adresse/telefon/CVR matchede.
  IF v_side IS NOT NULL AND (_r->'hjemmeside_bekraeftet') = 'true'::jsonb
     AND length(v_side) <= 200 AND v_side ~ '^[a-z0-9æøå-]+(\.[a-z0-9æøå-]+)+$' THEN
    UPDATE public.companies SET website = v_side
     WHERE id = a.company_id AND nullif(btrim(website), '') IS NULL AND customer_type = 'nyt_emne';
    IF FOUND THEN v_res := v_res || jsonb_build_object('hjemmeside_gemt', true); END IF;
  END IF;

  IF v_opl IS NOT NULL AND nullif(btrim(a.anledning), '') IS NULL THEN
    UPDATE public.contact_list_assignments
       SET anledning = v_opl,
           anledning_url = nullif(btrim(_r->>'oplysning_url'), ''),
           anledning_dato = nullif(btrim(_r->>'oplysning_dato'), '')::date
     WHERE id = a.id;
    v_res := v_res || jsonb_build_object('anledning_udfyldt', true);
  END IF;

  UPDATE public.salesbot_job SET status = 'faerdig', afsluttet_at = now(), resultat = v_res, reserveret_usd = 0, fejltekst = NULL WHERE id = _job;

  IF nullif(btrim(a.oplaeg), '') IS NULL
     AND EXISTS (SELECT 1 FROM public.salesbot_indstillinger s WHERE s.id AND s.aktiv)
     AND EXISTS (SELECT 1 FROM public.salesbot_agenter g WHERE g.kode = '3' AND g.aktiv) THEN
    v_naeste := public._salesbot_koe('3', a.id, false, j.bestilt_af);
  END IF;
  RETURN v_naeste;
END $function$;
