CREATE OR REPLACE FUNCTION public.cvr_direktoer_tag_trin(_trin integer DEFAULT 200)
RETURNS TABLE(job_id uuid, naeste integer, total integer, ids uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j public.cvr_direktoer_job;
BEGIN
  UPDATE public.cvr_direktoer_tilstand SET arbejder_set_at = now() WHERE id;
  -- Nye CVR-emner lægges i kø her (kun når intet job kører), så det kun sker, hvor baggrundskørslen findes.
  PERFORM public.cvr_direktoer_koe_naeste();
  LOOP
    SELECT * INTO j FROM public.cvr_direktoer_job x
     WHERE x.status = 'koerer' AND (x.laast_til IS NULL OR x.laast_til < now())
     ORDER BY x.created_at, x.id
     LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF j.forsoeg >= 3 THEN
      UPDATE public.cvr_direktoer_job SET status = 'fejl', laast_til = NULL, opdateret_at = now(),
             fejl = coalesce(fejl, 'Ingen fremdrift efter 3 forsøg') WHERE id = j.id;
      CONTINUE;
    END IF;
    IF j.naeste >= coalesce(array_length(j.company_ids, 1), 0) THEN
      UPDATE public.cvr_direktoer_job SET status = 'faerdig', laast_til = NULL, opdateret_at = now() WHERE id = j.id;
      CONTINUE;
    END IF;
    UPDATE public.cvr_direktoer_job SET forsoeg = forsoeg + 1, laast_til = now() + interval '5 minutes' WHERE id = j.id;
    RETURN QUERY SELECT j.id, j.naeste, array_length(j.company_ids, 1), j.company_ids[j.naeste + 1 : j.naeste + _trin];
    RETURN;
  END LOOP;
END $$;