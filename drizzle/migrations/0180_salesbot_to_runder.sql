ALTER TABLE public.salesbot_job ADD COLUMN IF NOT EXISTS proeve boolean NOT NULL DEFAULT false;

-- Fastlåst kø: ikke startet efter 2 minutter, og køen står stille (intet job er startet i samme tidsrum).
CREATE OR REPLACE FUNCTION public._salesbot_ryd_koe()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v integer;
BEGIN
  UPDATE public.salesbot_job
     SET status = 'fejl', fejltekst = 'Jobbet startede ikke. Prøv igen', reserveret_usd = 0, afsluttet_at = now()
   WHERE status = 'koe' AND startet_at IS NULL AND oprettet_at <= now() - interval '2 minutes'
     AND NOT EXISTS (SELECT 1 FROM public.salesbot_job x WHERE x.startet_at > now() - interval '2 minutes');
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.salesbot_ryd_koe()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  RETURN public._salesbot_ryd_koe();
END $function$;

CREATE OR REPLACE FUNCTION public._salesbot_bestil(_agent text, _assignment_ids uuid[], _nyt_oplaeg boolean, _proeve boolean)
 RETURNS TABLE(job_id uuid, assignment_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r record; v uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  IF _agent NOT IN ('2','3') THEN RAISE EXCEPTION 'Agenten er ikke bygget endnu'; END IF;
  IF coalesce(_proeve, false) AND _agent <> '2' THEN RAISE EXCEPTION 'Prøvekørsel findes kun for kontaktperson'; END IF;
  IF coalesce(array_length(_assignment_ids, 1), 0) = 0 THEN RETURN; END IF;
  IF array_length(_assignment_ids, 1) > 200 THEN RAISE EXCEPTION 'Højst 200 emner ad gangen'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.salesbot_indstillinger s WHERE s.id AND s.aktiv) THEN RAISE EXCEPTION 'SalesBot er slukket'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.salesbot_agenter a WHERE a.kode = _agent AND a.aktiv) THEN RAISE EXCEPTION 'Agenten er slukket'; END IF;
  PERFORM public._salesbot_ryd(NULL);
  PERFORM public._salesbot_ryd_koe();
  FOR r IN
    SELECT a.id
    FROM public.contact_list_assignments a
    JOIN public.contact_lists l ON l.id = a.contact_list_id AND l.liste_type = 'intern'
    WHERE a.id = ANY (_assignment_ids)
      AND (_agent <> '3' OR coalesce(_nyt_oplaeg, false) OR nullif(btrim(a.oplaeg), '') IS NULL)
    ORDER BY a.id
  LOOP
    v := public._salesbot_koe(_agent, r.id, _agent = '3' AND coalesce(_nyt_oplaeg, false), auth.uid());
    IF v IS NOT NULL THEN
      IF coalesce(_proeve, false) THEN UPDATE public.salesbot_job SET proeve = true WHERE id = v; END IF;
      job_id := v; assignment_id := r.id; RETURN NEXT;
    END IF;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.salesbot_bestil(_agent text, _assignment_ids uuid[], _nyt_oplaeg boolean DEFAULT false)
 RETURNS TABLE(job_id uuid, assignment_id uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT * FROM public._salesbot_bestil(_agent, _assignment_ids, _nyt_oplaeg, false);
$function$;

CREATE OR REPLACE FUNCTION public.salesbot_bestil_proeve(_assignment_ids uuid[])
 RETURNS TABLE(job_id uuid, assignment_id uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT * FROM public._salesbot_bestil('2', _assignment_ids, false, true);
$function$;

-- Prøvekørsel: resultatet gemmes kun i jobloggen sammen med den kendte primære kontakt.
CREATE OR REPLACE FUNCTION public.salesbot_gem_proeve(_job uuid, _r jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE j public.salesbot_job; v_company uuid; v_kendt jsonb;
BEGIN
  SELECT * INTO j FROM public.salesbot_job WHERE id = _job AND status = 'koerer' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Jobbet kører ikke'; END IF;
  SELECT a.company_id INTO v_company FROM public.contact_list_assignments a WHERE a.id = j.assignment_id;
  SELECT jsonb_build_object('navn', c.name, 'titel', c.title, 'telefon', c.phone, 'mail', c.email) INTO v_kendt
    FROM public.contacts c WHERE c.company_id = v_company AND c.is_primary LIMIT 1;
  UPDATE public.salesbot_job
     SET status = 'faerdig', afsluttet_at = now(), reserveret_usd = 0, fejltekst = NULL,
         resultat = coalesce(_r, '{}'::jsonb) || jsonb_build_object('proeve', true, 'kendt_kontakt', v_kendt)
   WHERE id = _job;
END $function$;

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
              'Fundet af SalesBot ' || to_char(now() AT TIME ZONE 'Europe/Copenhagen', 'DD.MM.YYYY')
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

REVOKE ALL ON FUNCTION public._salesbot_ryd_koe() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._salesbot_bestil(text, uuid[], boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salesbot_gem_proeve(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salesbot_gem_kontakt(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salesbot_ryd_koe() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.salesbot_bestil(text, uuid[], boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.salesbot_bestil_proeve(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._salesbot_ryd_koe() TO service_role;
GRANT EXECUTE ON FUNCTION public._salesbot_bestil(text, uuid[], boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_gem_proeve(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_gem_kontakt(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_ryd_koe() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_bestil(text, uuid[], boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.salesbot_bestil_proeve(uuid[]) TO authenticated, service_role;