
CREATE FUNCTION public._salesbot_ryd(_undtagen uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.salesbot_job
     SET status = 'fejl', fejltekst = 'Jobbet hang og blev afbrudt', reserveret_usd = 0, afsluttet_at = now()
   WHERE id IS DISTINCT FROM _undtagen
     AND ((status = 'koerer' AND startet_at <= now() - interval '20 minutes')
       OR (status = 'koe' AND coalesce(startet_at, oprettet_at) <= now() - interval '60 minutes'));
$$;
REVOKE ALL ON FUNCTION public._salesbot_ryd(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._salesbot_ryd(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.salesbot_claim(_job uuid) RETURNS SETOF public.salesbot_job
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE j public.salesbot_job;
BEGIN
  PERFORM public._salesbot_ryd(_job);
  -- Dette job har hængt i over 10 minutter: frigiv det, så det kan prøves igen (højst 2 forsøg).
  UPDATE public.salesbot_job
     SET status = CASE WHEN forsoeg >= 2 THEN 'fejl' ELSE 'koe' END,
         fejltekst = 'Jobbet hang i over 10 minutter',
         reserveret_usd = 0,
         afsluttet_at = CASE WHEN forsoeg >= 2 THEN now() END
   WHERE id = _job AND status = 'koerer' AND startet_at <= now() - interval '10 minutes';

  SELECT * INTO j FROM public.salesbot_job WHERE id = _job AND status = 'koe' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  IF j.forsoeg >= 2 THEN
    UPDATE public.salesbot_job SET status = 'fejl', fejltekst = coalesce(fejltekst, 'Højst 2 forsøg'), afsluttet_at = now() WHERE id = _job;
    RETURN;
  END IF;
  RETURN QUERY
    UPDATE public.salesbot_job SET status = 'koerer', startet_at = now(), forsoeg = forsoeg + 1, afsluttet_at = NULL, reserveret_usd = 0
     WHERE id = _job RETURNING *;
END $$;

CREATE OR REPLACE FUNCTION public.salesbot_bestil(_agent text, _assignment_ids uuid[], _nyt_oplaeg boolean DEFAULT false)
RETURNS TABLE (job_id uuid, assignment_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; v uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  IF _agent NOT IN ('2','3') THEN RAISE EXCEPTION 'Agenten er ikke bygget endnu'; END IF;
  IF coalesce(array_length(_assignment_ids, 1), 0) = 0 THEN RETURN; END IF;
  IF array_length(_assignment_ids, 1) > 200 THEN RAISE EXCEPTION 'Højst 200 emner ad gangen'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.salesbot_indstillinger s WHERE s.id AND s.aktiv) THEN RAISE EXCEPTION 'SalesBot er slukket'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.salesbot_agenter a WHERE a.kode = _agent AND a.aktiv) THEN RAISE EXCEPTION 'Agenten er slukket'; END IF;
  PERFORM public._salesbot_ryd(NULL);
  FOR r IN
    SELECT a.id
    FROM public.contact_list_assignments a
    JOIN public.contact_lists l ON l.id = a.contact_list_id AND l.liste_type = 'intern'
    WHERE a.id = ANY (_assignment_ids)
      AND (_agent <> '3' OR coalesce(_nyt_oplaeg, false) OR nullif(btrim(a.oplaeg), '') IS NULL)
    ORDER BY a.id
  LOOP
    v := public._salesbot_koe(_agent, r.id, _agent = '3' AND coalesce(_nyt_oplaeg, false), auth.uid());
    IF v IS NOT NULL THEN job_id := v; assignment_id := r.id; RETURN NEXT; END IF;
  END LOOP;
END $$;
