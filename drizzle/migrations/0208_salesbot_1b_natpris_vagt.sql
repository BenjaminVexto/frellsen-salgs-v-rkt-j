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
      SELECT count(DISTINCT x.assignment_id) INTO v_emner
        FROM public.salesbot_job x
       WHERE x.startet_at >= v_dag AND x.assignment_id IS NOT NULL AND x.assignment_id <> j.assignment_id AND (x.kald > 0 OR x.reserveret_usd > 0);
      IF v_emner >= s.max_emner_pr_doegn THEN
        v_grund := 'Døgnkvoten på ' || s.max_emner_pr_doegn || ' emner er brugt';
      END IF;
    END IF;
    -- Kun den nye søgekørsel: omfang ligger på planen. Den gamle publicerede kode har intet omfang og berøres ikke.
    -- Låsen på indstillingerne ovenfor gør reservationen fælles og atomisk for alle kørslens job.
    IF v_grund IS NULL AND j.agent_kode = '1B' AND j.koersel_type = 'nat' AND j.koersel_id IS NOT NULL
       AND j.resultat->>'omfang' IN ('by','land') AND v_model LIKE 'claude-haiku-%' THEN
      SELECT coalesce(sum(x.pris_usd + x.reserveret_usd), 0) INTO v_brugt
        FROM public.salesbot_job x WHERE x.koersel_id = j.koersel_id AND x.id <> _job;
      IF v_brugt + j.pris_usd + _reserver > 0.3999 THEN
        v_grund := 'Nattens prisgrænse på under 0,40 USD er nået';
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