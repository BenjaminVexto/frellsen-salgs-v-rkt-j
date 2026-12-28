ALTER TABLE public.cvr_direktoer_job
  ADD COLUMN IF NOT EXISTS forsoeg integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS laast_til timestamptz,
  ADD COLUMN IF NOT EXISTS kilde text NOT NULL DEFAULT 'manuel';
COMMENT ON COLUMN public.cvr_direktoer_job.forsoeg IS 'Forsøg på det aktuelle trin uden fremdrift; nulstilles, når et trin er gemt. Ved 3 stoppes jobbet med status fejl.';
COMMENT ON COLUMN public.cvr_direktoer_job.laast_til IS 'Serverens lås på det aktuelle trin (cvr_direktoer_tag_trin); et trin tages kun, når låsen er udløbet.';
COMMENT ON COLUMN public.cvr_direktoer_job.kilde IS 'manuel = startet af en administrator eller "Opret liste fra CVR"; auto = nye CVR-emner lagt i kø af cvr_direktoer_koe_naeste.';
CREATE INDEX IF NOT EXISTS cvr_direktoer_job_koerer_idx ON public.cvr_direktoer_job (created_at) WHERE status = 'koerer';

CREATE TABLE IF NOT EXISTS public.cvr_direktoer_status (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  fundet boolean NOT NULL,
  tjekket_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.cvr_direktoer_status IS 'Seneste CVR-opslag af direktør pr. CVR-emne. fundet = false prøves tidligst igen efter 90 dage (cvr_direktoer_koe_naeste).';
GRANT SELECT ON public.cvr_direktoer_status TO authenticated;
GRANT ALL ON public.cvr_direktoer_status TO service_role;
ALTER TABLE public.cvr_direktoer_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY cvr_direktoer_status_laes ON public.cvr_direktoer_status FOR SELECT TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.cvr_direktoer_status AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

CREATE TABLE IF NOT EXISTS public.cvr_direktoer_tilstand (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  arbejder_set_at timestamptz
);
COMMENT ON TABLE public.cvr_direktoer_tilstand IS 'Én række. arbejder_set_at sættes af serverens baggrundskørsel (process-penhed-sync); før den er sat, oprettes ingen automatiske direktør-job, så den ældre udgave ikke får job, den ikke kan køre.';
INSERT INTO public.cvr_direktoer_tilstand (id) VALUES (true) ON CONFLICT DO NOTHING;
GRANT SELECT ON public.cvr_direktoer_tilstand TO authenticated;
GRANT ALL ON public.cvr_direktoer_tilstand TO service_role;
ALTER TABLE public.cvr_direktoer_tilstand ENABLE ROW LEVEL SECURITY;
CREATE POLICY cvr_direktoer_tilstand_laes ON public.cvr_direktoer_tilstand FOR SELECT TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.cvr_direktoer_tilstand AS RESTRICTIVE FOR ALL TO public
  USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Tager næste trin: ældste kørende job, hvis lås er udløbet. Ét kald = ét trin, og to kørsler får aldrig det samme.
CREATE OR REPLACE FUNCTION public.cvr_direktoer_tag_trin(_trin integer DEFAULT 200)
RETURNS TABLE(job_id uuid, naeste integer, total integer, ids uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j public.cvr_direktoer_job;
BEGIN
  UPDATE public.cvr_direktoer_tilstand SET arbejder_set_at = now() WHERE id;
  LOOP
    SELECT * INTO j FROM public.cvr_direktoer_job x
     WHERE x.status = 'koerer' AND (x.laast_til IS NULL OR x.laast_til < now())
     ORDER BY x.created_at, x.id
     LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF j.forsoeg >= 3 THEN
      -- Tre forsøg uden fremdrift: stop jobbet tydeligt, og gå videre til det næste.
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

-- Gemmer et trin. Fremdriften flyttes kun, hvis jobbet stadig står, hvor trinnet blev taget (ingen dobbelt optælling).
CREATE OR REPLACE FUNCTION public.cvr_direktoer_gem_trin(_job uuid, _naeste_foer integer, _antal integer, _fundet integer, _oprettet integer, _resultat jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  INSERT INTO public.cvr_direktoer_status (company_id, fundet, tjekket_at)
  SELECT (r->>'company_id')::uuid, (r->>'fundet')::boolean, now()
    FROM jsonb_array_elements(coalesce(_resultat, '[]'::jsonb)) r
   WHERE EXISTS (SELECT 1 FROM public.companies c WHERE c.id = (r->>'company_id')::uuid)
  ON CONFLICT (company_id) DO UPDATE SET fundet = EXCLUDED.fundet, tjekket_at = EXCLUDED.tjekket_at;

  UPDATE public.cvr_direktoer_job
     SET naeste = naeste + _antal,
         fundet = fundet + _fundet,
         oprettet = oprettet + _oprettet,
         status = CASE WHEN naeste + _antal >= coalesce(array_length(company_ids, 1), 0) THEN 'faerdig' ELSE 'koerer' END,
         forsoeg = 0, laast_til = NULL, fejl = NULL, opdateret_at = now()
   WHERE id = _job AND status = 'koerer' AND naeste = _naeste_foer;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- Et trin fejlede: gem fejlen, vent 2 minutter, og stop jobbet efter 3 forsøg, så de næste job ikke blokeres.
CREATE OR REPLACE FUNCTION public.cvr_direktoer_trin_fejl(_job uuid, _fejl text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s text;
BEGIN
  UPDATE public.cvr_direktoer_job
     SET fejl = left(coalesce(_fejl, 'Ukendt fejl'), 500), opdateret_at = now(),
         status = CASE WHEN forsoeg >= 3 THEN 'fejl' ELSE status END,
         laast_til = CASE WHEN forsoeg >= 3 THEN NULL ELSE now() + interval '2 minutes' END
   WHERE id = _job AND status = 'koerer'
  RETURNING status INTO s;
  RETURN s;
END $$;

-- Nye CVR-emner lægges i kø, ét job ad gangen. Emner uden direktør i CVR prøves tidligst igen efter 90 dage.
CREATE OR REPLACE FUNCTION public.cvr_direktoer_koe_naeste()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_ids uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cvr_direktoer_tilstand WHERE id AND arbejder_set_at IS NOT NULL) THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM public.cvr_direktoer_job WHERE status = 'koerer') THEN RETURN 0; END IF;
  SELECT array_agg(x.id) INTO v_ids FROM (
    SELECT c.id
      FROM public.companies c
      LEFT JOIN public.cvr_direktoer_status s ON s.company_id = c.id
     WHERE c.customer_type = 'nyt_emne' AND c.sources @> ARRAY['cvr'] AND btrim(c.cvr) ~ '^\d{8}$'
       AND (s.company_id IS NULL OR (NOT s.fundet AND s.tjekket_at < now() - interval '90 days'))
       AND NOT EXISTS (SELECT 1 FROM public.contacts k WHERE k.company_id = c.id AND k.title = 'Direktør (CVR)')
     ORDER BY s.tjekket_at NULLS FIRST, c.created_at DESC, c.id
     LIMIT 200
  ) x;
  IF v_ids IS NULL THEN RETURN 0; END IF;
  INSERT INTO public.cvr_direktoer_job (company_ids, beskrivelse, kilde) VALUES (v_ids, 'Nye CVR-emner', 'auto');
  RETURN coalesce(array_length(v_ids, 1), 0);
END $$;

-- Tal til afsnittet under Admin > Import.
CREATE OR REPLACE FUNCTION public.cvr_direktoer_overblik()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'emner', count(*),
    'med_direktoer', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.contacts k WHERE k.company_id = c.id AND k.title = 'Direktør (CVR)')),
    'server', (SELECT arbejder_set_at FROM public.cvr_direktoer_tilstand WHERE id)
  )
  FROM public.companies c
  WHERE c.customer_type = 'nyt_emne' AND c.sources @> ARRAY['cvr']
$$;

REVOKE ALL ON FUNCTION public.cvr_direktoer_tag_trin(integer), public.cvr_direktoer_gem_trin(uuid, integer, integer, integer, integer, jsonb),
  public.cvr_direktoer_trin_fejl(uuid, text), public.cvr_direktoer_koe_naeste(), public.cvr_direktoer_overblik() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cvr_direktoer_tag_trin(integer), public.cvr_direktoer_gem_trin(uuid, integer, integer, integer, integer, jsonb),
  public.cvr_direktoer_trin_fejl(uuid, text), public.cvr_direktoer_koe_naeste(), public.cvr_direktoer_overblik() TO service_role;

-- Den eksisterende minutkørsel vækker også arbejderen, når et direktør-job venter (samme arbejder, så tempoet mod CVR er samlet).
CREATE OR REPLACE FUNCTION public.tick_penhed_sync(_url text, _apikey text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  _has_work boolean;
begin
  update public.cvr_penhed_sync_jobs
  set status = 'failed',
      last_error = 'Kørslen er tidsudløbet (ingen fremdrift i over 6 timer)',
      finished_at = coalesce(finished_at, now())
  where coalesce(status,'') not in ('done','failed','cancelled')
    and coalesce(started_at, created_at) < now() - interval '6 hours';

  select exists (
    select 1 from public.cvr_penhed_sync_jobs
    where coalesce(status,'') not in ('done','failed','cancelled')
      and coalesce(started_at, created_at) >= now() - interval '6 hours'
  ) or exists (
    select 1 from public.cvr_direktoer_job
    where status = 'koerer' and (laast_til is null or laast_til < now())
  ) into _has_work;
  if not _has_work then
    return false;
  end if;
  perform net.http_post(
    url := _url,
    headers := jsonb_build_object('Content-Type','application/json','apikey',_apikey),
    body := '{}'::jsonb
  );
  return true;
end;
$function$;