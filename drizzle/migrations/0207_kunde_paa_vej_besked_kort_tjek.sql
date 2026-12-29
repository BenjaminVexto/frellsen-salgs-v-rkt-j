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
  -- Kortet skal være en nuværende kunde og høre til fundet: samme CVR-nummer, eller netop det kort fundet hænger på.
  -- coalesce: et kort uden CVR-nummer må aldrig slippe igennem på en ukendt sammenligning.
  IF c.id IS NULL
     OR coalesce(c.customer_type::text NOT IN ('aktiv_kunde','sovende_kunde','servicekunde'), true)
     OR NOT (coalesce(s.cvr IS NOT NULL AND public.cvr_norm(c.cvr) = s.cvr, false) OR coalesce(c.id = s.company_id, false)) THEN
    RETURN jsonb_build_object('fejl', 'Kundekortet hører ikke til fundet');
  END IF;
  IF coalesce(c.ikke_kontakt, false) THEN RETURN jsonb_build_object('fejl', 'Kunden ønsker ikke kontakt'); END IF;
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