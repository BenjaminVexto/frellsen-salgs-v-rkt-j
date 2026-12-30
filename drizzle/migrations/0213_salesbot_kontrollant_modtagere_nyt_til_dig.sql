-- SalesBot: kontrollant (agent 1C), rigtige modtagere, "Nyt til dig" og "Det ved vi". Kun tilføjelser.

-- 1) Agent 1C. Reglen for, hvilke agenter der må tændes, følger koden (BYGGEDE_AGENTER).
ALTER TABLE public.salesbot_agenter DROP CONSTRAINT salesbot_agenter_kode_check;
ALTER TABLE public.salesbot_agenter ADD CONSTRAINT salesbot_agenter_kode_check CHECK (kode IN ('1A','1B','1C','2','3','4'));
ALTER TABLE public.salesbot_agenter DROP CONSTRAINT salesbot_agenter_kun_byggede;
ALTER TABLE public.salesbot_agenter ADD CONSTRAINT salesbot_agenter_kun_byggede CHECK (NOT aktiv OR kode IN ('1B','1C','2','3'));

INSERT INTO public.salesbot_agenter (kode, navn, instruks, model, max_soegninger, max_hentninger, max_tokens, aktiv, max_soegninger_nat)
VALUES ('1C', 'Kontrollant: tjekker nye fund',
'Du er kontrollant. Du får ét fund fra en nyhedssøgning ad gangen og holder det op mod kildens egen tekst.

Du afleverer kun det, teksten selv oplyser: virksomhedens fulde navn, hvad der sker, hvorfra og hvortil, antal medarbejdere, tidspunktet med tekstens egne ord, artiklens dato, og om det allerede er sket. Står noget ikke i teksten, lader du feltet stå tomt.

Du gætter aldrig, du citerer ikke teksten, og du vurderer ikke, om fundet er godt eller vigtigt. Du kontakter ingen.',
'claude-sonnet-5-6', 1, 1, 1000, true, 12)
ON CONFLICT (kode) DO NOTHING;

-- 2) Budgetvagten: nattens prisgrænse er 0,60 USD og omfatter også kontrollen.
CREATE OR REPLACE FUNCTION public.salesbot_foer_kald(_job uuid, _reserver numeric)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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
    -- Nattens kørsel: søgning (1B på Haiku), løsning af fund og kontrollen (1C) deler én prisgrænse. Omfanget ligger på
    -- planen; den gamle publicerede kode har intet omfang og berøres ikke. Låsen på indstillingerne ovenfor gør
    -- reservationen fælles og atomisk for alle kørslens job.
    IF v_grund IS NULL AND j.koersel_type = 'nat' AND j.koersel_id IS NOT NULL
       AND ((j.agent_kode = '1B' AND j.resultat->>'omfang' IN ('by','land','loes') AND v_model LIKE 'claude-haiku-%')
         OR (j.agent_kode = '1C' AND j.resultat->>'omfang' = 'kontrol')) THEN
      SELECT coalesce(sum(x.pris_usd + x.reserveret_usd), 0) INTO v_brugt
        FROM public.salesbot_job x WHERE x.koersel_id = j.koersel_id AND x.id <> _job;
      IF v_brugt + j.pris_usd + _reserver > 0.5999 THEN
        v_grund := 'Nattens prisgrænse på 0,60 USD er nået';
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

-- 3) Kontrollens job gemmer sit resultat ad samme vej som søgningen.
CREATE OR REPLACE FUNCTION public.salesbot_gem_soegning(_job uuid, _r jsonb, _rotation jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE j public.salesbot_job;
BEGIN
  UPDATE public.salesbot_job
     SET status = 'faerdig', afsluttet_at = now(), reserveret_usd = 0, fejltekst = NULL,
         resultat = coalesce(resultat, '{}'::jsonb) || coalesce(_r, '{}'::jsonb)
   WHERE id = _job AND status = 'koerer' AND agent_kode IN ('1B','1C')
   RETURNING * INTO j;
  IF j.id IS NULL THEN RETURN false; END IF;
  IF NOT j.proeve THEN
    INSERT INTO public.salesbot_soegerotation (omraade_id, emne_id, sidst_soegt_at)
    SELECT (x->>'omraade_id')::uuid, (x->>'emne_id')::uuid, now()
      FROM jsonb_array_elements(coalesce(_rotation, '[]'::jsonb)) x
     WHERE nullif(x->>'omraade_id', '') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeomraade o WHERE o.id = (x->>'omraade_id')::uuid)
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeemne e WHERE e.id = (x->>'emne_id')::uuid)
    ON CONFLICT (omraade_id, emne_id) DO UPDATE SET sidst_soegt_at = excluded.sidst_soegt_at;
    INSERT INTO public.salesbot_landsrotation (kildegruppe_id, emne_id, sidst_soegt_at)
    SELECT (x->>'kildegruppe_id')::uuid, (x->>'emne_id')::uuid, now()
      FROM jsonb_array_elements(coalesce(_rotation, '[]'::jsonb)) x
     WHERE nullif(x->>'kildegruppe_id', '') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.salesbot_kildegruppe g WHERE g.id = (x->>'kildegruppe_id')::uuid)
       AND EXISTS (SELECT 1 FROM public.salesbot_soegeemne e WHERE e.id = (x->>'emne_id')::uuid)
    ON CONFLICT (kildegruppe_id, emne_id) DO UPDATE SET sidst_soegt_at = excluded.sidst_soegt_at;
  END IF;
  RETURN true;
END $function$;

/** Opretter ét job, der kontrollerer nye fund. Deler nattens prisgrænse med nattens søgning. Kun serveren. */
CREATE OR REPLACE FUNCTION public.salesbot_kontrol_opret(_type text, _bestilt_af uuid, _plan jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_koersel uuid; v_id uuid;
  v_dag timestamptz := date_trunc('day', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen';
BEGIN
  PERFORM public._kun_server();
  IF _type NOT IN ('nat','manuel') THEN RAISE EXCEPTION 'Ugyldig kørsel'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('salesbot_kontrol_opret'));
  IF EXISTS (SELECT 1 FROM public.salesbot_job j WHERE j.agent_kode = '1C' AND j.status IN ('koe','koerer') AND j.oprettet_at > now() - interval '30 minutes') THEN
    RETURN jsonb_build_object('fejl', 'Fundene kontrolleres allerede');
  END IF;
  IF _type = 'nat' THEN
    SELECT j.koersel_id INTO v_koersel FROM public.salesbot_job j
     WHERE j.agent_kode = '1B' AND j.koersel_type = 'nat' AND j.koersel_id IS NOT NULL AND j.oprettet_at >= v_dag ORDER BY j.oprettet_at DESC LIMIT 1;
  END IF;
  INSERT INTO public.salesbot_job (agent_kode, assignment_id, koersel_id, koersel_type, bestilt_af, status, resultat)
  VALUES ('1C', NULL, coalesce(v_koersel, gen_random_uuid()), _type, _bestilt_af, 'koe',
          coalesce(_plan, '{}'::jsonb) || jsonb_build_object('type', 'kontrol', 'omfang', 'kontrol', 'distrikt_navn', 'Kontrollér nye fund'))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END $$;

-- 4) Kandidater til et fundet navn: også navne skrevet med punktum og andre tegn ("Alm. Brand") findes.
CREATE OR REPLACE FUNCTION public.signal_match_kandidater(_kerne text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH k AS (SELECT lower(btrim(replace(replace(coalesce(_kerne, ''), '%', ''), '_', ''))) AS q),
  c AS (
    SELECT public.cvr_norm(c.cvr) AS cvr, c.name AS navn, c.city AS bynavn, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS postnr,
           NULL::text AS p, 'crm'::text AS kilde,
           c.customer_type::text IN ('aktiv_kunde','sovende_kunde','servicekunde') AS kunde, c.id AS id, c.address AS adresse
      FROM public.companies c
      CROSS JOIN k
      CROSS JOIN LATERAL (SELECT btrim(regexp_replace(lower(c.name), '[^a-z0-9æøåäöüé]+', ' ', 'g')) AS n) x
     WHERE (length(k.q) >= 3 AND (lower(c.name) LIKE '%' || k.q || '%' OR x.n LIKE '%' || k.q || '%'))
        OR (length(k.q) = 2 AND (lower(c.name) = k.q OR lower(c.name) LIKE k.q || ' %'))
     ORDER BY length(c.name) LIMIT 40
  ),
  p AS (
    SELECT p.cvr, p.name AS navn, p.city AS bynavn, left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS postnr,
           p.p_number AS p, 'penhed'::text AS kilde, false AS kunde, NULL::uuid AS id, p.address AS adresse
      FROM public.cvr_penheder p
      CROSS JOIN k
      CROSS JOIN LATERAL (SELECT btrim(regexp_replace(lower(p.name), '[^a-z0-9æøåäöüé]+', ' ', 'g')) AS n) x
     WHERE p.is_active AND ((length(k.q) >= 3 AND (lower(p.name) LIKE '%' || k.q || '%' OR x.n LIKE '%' || k.q || '%'))
        OR (length(k.q) = 2 AND (lower(p.name) = k.q OR lower(p.name) LIKE k.q || ' %')))
     ORDER BY length(p.name) LIMIT 40
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('cvr', x.cvr, 'navn', x.navn, 'by', x.bynavn, 'postnr', x.postnr, 'p', x.p, 'kilde', x.kilde, 'kunde', x.kunde, 'id', x.id, 'adresse', x.adresse)), '[]'::jsonb)
    FROM (SELECT * FROM c UNION ALL SELECT * FROM p) x;
$$;

-- 5) Afleveringer: en besked uden opgave til den lokale sælger, og "set" på forsiden.
ALTER TABLE public.salesbot_aflevering DROP CONSTRAINT salesbot_aflevering_slags_check;
ALTER TABLE public.salesbot_aflevering ADD CONSTRAINT salesbot_aflevering_slags_check CHECK (slags IN ('emne','kunde','besked'));
ALTER TABLE public.salesbot_aflevering ADD COLUMN IF NOT EXISTS set_at timestamptz;
CREATE INDEX IF NOT EXISTS salesbot_aflevering_modtager_idx ON public.salesbot_aflevering (modtager_id, opdateret_at DESC) WHERE tilstand = 'afleveret';

/**
 * Afleverer nattens beslutninger i ét trin. Er kontakten "Aflever direkte til sælgerne" slukket (eller er det en prøve),
 * oprettes, sendes og pauses intet: beslutningen gemmes kun som "ville". Kun serveren må kalde den.
 * Emne: på distriktets liste hos sælgeren + en notifikation. Kunde: opgave og besked til den ansvarlige. Besked: kun en
 * notifikation til den lokale sælger, og først når opgaven er afleveret. Samme nøgle afleveres aldrig to gange.
 */
CREATE OR REPLACE FUNCTION public.salesbot_aflever(_plan jsonb, _kun_proeve boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s public.salesbot_indstillinger; x jsonb; r record; l public.salesbot_aflevering;
  v_ud jsonb := '[]'::jsonb; v_til text; v_fork text; v_ass uuid; v_job uuid; v_company uuid; v_rest integer; v_direkte boolean; v_res jsonb;
  v_modtager uuid; v_tekst text;
  v_dag timestamptz := date_trunc('day', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen';
  v_noegler text[];
BEGIN
  PERFORM public._kun_server();
  -- Låsen gør en dobbelt kørsel ufarlig: den anden venter og ser, hvad den første har afleveret.
  SELECT * INTO s FROM public.salesbot_indstillinger WHERE id FOR UPDATE;
  v_direkte := coalesce(s.aktiv, false) AND coalesce(s.aflever_direkte, false) AND NOT coalesce(_kun_proeve, false);
  SELECT coalesce(s.max_emner_pr_doegn, 0) - count(*) INTO v_rest FROM public.salesbot_aflevering a
   WHERE a.slags = 'emne' AND a.tilstand = 'afleveret' AND a.opdateret_at >= v_dag;
  SELECT coalesce(array_agg(y->>'noegle'), '{}') INTO v_noegler FROM jsonb_array_elements(coalesce(_plan, '[]'::jsonb)) y;
  -- Beslutninger, der ikke længere gælder, vises ikke mere.
  DELETE FROM public.salesbot_aflevering a WHERE a.tilstand IN ('ville','venter') AND a.noegle <> ALL (v_noegler);

  FOR x IN SELECT y FROM jsonb_array_elements(coalesce(_plan, '[]'::jsonb)) y LOOP
    v_til := NULL; v_fork := NULL; v_ass := NULL; v_job := NULL; v_company := nullif(x->>'company_id', '')::uuid;
    v_modtager := nullif(x->>'modtager', '')::uuid;
    IF coalesce(x->>'noegle', '') = '' OR coalesce(x->>'slags', '') NOT IN ('emne','kunde','besked') THEN CONTINUE; END IF;
    SELECT * INTO l FROM public.salesbot_aflevering a WHERE a.noegle = x->>'noegle';
    IF l.tilstand = 'afleveret' THEN
      v_ud := v_ud || jsonb_build_object('noegle', l.noegle, 'tilstand', 'afleveret', 'gentaget', true);
      CONTINUE;
    END IF;
    IF NOT v_direkte THEN
      v_til := 'ville'; v_fork := nullif(x->>'venter', '');
    ELSIF nullif(x->>'venter', '') IS NOT NULL THEN
      v_til := 'venter'; v_fork := x->>'venter';
    ELSIF x->>'slags' = 'emne' THEN
      IF v_rest <= 0 THEN
        v_til := 'venter'; v_fork := 'Dagens loft på ' || s.max_emner_pr_doegn || ' emner er nået; afleveres næste nat';
      ELSE
        SELECT * INTO r FROM public._oplagte_emner_godkend(jsonb_build_array(x->'emne'), NULL) LIMIT 1;
        IF r.godkendt THEN
          v_til := 'afleveret'; v_rest := v_rest - 1; v_company := r.company_id;
          SELECT e.assignment_id INTO v_ass FROM public.salesbot_emne e
           WHERE e.p_nummer = r.p_nummer AND e.company_id = r.company_id AND e.status = 'godkendt' ORDER BY e.behandlet_at DESC LIMIT 1;
          UPDATE public.salesbot_signal g SET vurderet_at = now()
           WHERE g.id IN (SELECT (z #>> '{}')::uuid FROM jsonb_array_elements(coalesce(x->'signal_ids', '[]'::jsonb)) z);
          -- Sælgeren får besked i klokken; teksten bruger ingen interne ord.
          IF v_modtager IS NOT NULL AND r.company_id IS NOT NULL THEN
            INSERT INTO public.notifications (recipient_id, sender_id, company_id, message, notification_type)
            VALUES (v_modtager, v_modtager, r.company_id, left('Nyt emne til dig: ' || coalesce(x->>'navn', '') || '. ' || coalesce(x->>'grund', ''), 500), 'nyt_til_dig');
          END IF;
          -- Kontaktperson først, oplægget følger efter i samme kørsel. Er agenten slukket, afleveres emnet alligevel.
          IF v_ass IS NOT NULL AND EXISTS (SELECT 1 FROM public.salesbot_agenter a WHERE a.kode = '2' AND a.aktiv) THEN
            v_job := public._salesbot_koe('2', v_ass, false, NULL);
          ELSIF v_ass IS NOT NULL AND EXISTS (SELECT 1 FROM public.salesbot_agenter a WHERE a.kode = '3' AND a.aktiv) THEN
            v_job := public._salesbot_koe('3', v_ass, false, NULL);
          END IF;
        ELSE
          v_til := 'sprunget'; v_fork := r.grund;
        END IF;
      END IF;
    ELSIF x->>'slags' = 'kunde' THEN
      v_res := public._kunde_paa_vej_besked(nullif(x->>'signal_id', '')::uuid, v_company, v_modtager, x->>'tekst', nullif(x->>'dato', '')::date, NULL);
      IF v_res ? 'fejl' THEN v_til := 'sprunget'; v_fork := v_res->>'fejl'; ELSE v_til := 'afleveret'; END IF;
    ELSE
      -- Besked uden opgave til den lokale sælger: kun når opgaven til den ansvarlige er afleveret.
      v_tekst := btrim(coalesce(x->>'tekst', ''));
      IF NOT EXISTS (SELECT 1 FROM public.salesbot_aflevering a WHERE a.noegle = 'kunde|' || coalesce(x->>'signal_id', '') AND a.tilstand = 'afleveret') THEN
        v_til := 'venter'; v_fork := 'Opgaven til den ansvarlige er ikke afleveret endnu';
      ELSIF v_modtager IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = v_modtager AND pr.is_active)
         OR NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_modtager AND ur.role IN ('saelger','admin'))
         OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_modtager AND ur.role = 'telemarketing') THEN
        v_til := 'sprunget'; v_fork := 'Modtageren er ikke en aktiv bruger';
      ELSIF v_company IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = v_company) OR length(v_tekst) < 10 THEN
        v_til := 'sprunget'; v_fork := 'Kundekortet eller beskeden mangler';
      ELSE
        INSERT INTO public.notifications (recipient_id, sender_id, company_id, message, notification_type)
        VALUES (v_modtager, v_modtager, v_company, left(v_tekst, 500), 'nyt_til_dig');
        v_til := 'afleveret'; v_fork := nullif(x->>'note', '');
      END IF;
    END IF;

    INSERT INTO public.salesbot_aflevering (noegle, slags, tilstand, navn, cvr, p_nummer, company_id, signal_ids, modtager_id, modtager_navn, distrikt_navn, grund, forklaring, tidspunkt, assignment_id, udfoert_af)
    VALUES (x->>'noegle', x->>'slags', v_til, left(coalesce(x->>'navn', 'Ukendt'), 200), x->>'cvr', x->>'p', v_company,
            coalesce((SELECT array_agg((z #>> '{}')::uuid) FROM jsonb_array_elements(coalesce(x->'signal_ids', '[]'::jsonb)) z), '{}'),
            v_modtager, x->>'modtager_navn', x->>'distrikt_navn', left(x->>'grund', 600), left(v_fork, 300), x->>'tidspunkt', v_ass,
            CASE WHEN coalesce(_kun_proeve, false) THEN 'Behandl kendte fund igen' ELSE 'Planlagt kørsel' END)
    ON CONFLICT (noegle) DO UPDATE SET tilstand = excluded.tilstand, navn = excluded.navn, company_id = excluded.company_id, signal_ids = excluded.signal_ids,
      modtager_id = excluded.modtager_id, modtager_navn = excluded.modtager_navn, distrikt_navn = excluded.distrikt_navn, grund = excluded.grund,
      forklaring = excluded.forklaring, tidspunkt = excluded.tidspunkt, assignment_id = excluded.assignment_id, udfoert_af = excluded.udfoert_af, opdateret_at = now();
    v_ud := v_ud || jsonb_build_object('noegle', x->>'noegle', 'tilstand', v_til, 'forklaring', v_fork, 'job_id', v_job);
  END LOOP;
  RETURN jsonb_build_object('direkte', v_direkte, 'raekker', v_ud);
END $$;

/**
 * "Nyt til dig" på forsiden: brugerens egne afleverede opgaver og beskeder. Opgaver bliver, til de er behandlet (emnet er
 * kontaktet, eller der er en nyere aktivitet på kundekortet); rene beskeder forsvinder, når de er set. En administrator
 * kan se en anden brugers liste ("Se som"). Bureauet har ingen adgang.
 */
CREATE OR REPLACE FUNCTION public.nyt_til_dig(_bruger uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := auth.uid(); v_hvem uuid; v jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.er_crm_bruger() OR public.er_telemarketing() THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
  v_hvem := CASE WHEN _bruger IS NOT NULL AND _bruger <> v_uid AND public.is_admin(v_uid) THEN _bruger ELSE v_uid END;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'slags', CASE WHEN a.slags = 'besked' THEN 'besked' ELSE 'opgave' END, 'emne', a.slags = 'emne',
           'navn', a.navn, 'tekst', a.grund, 'note', CASE WHEN a.slags = 'besked' THEN a.forklaring END, 'tidspunkt', a.tidspunkt,
           'company_id', a.company_id, 'liste_id', e.liste_id, 'set', a.set_at IS NOT NULL, 'at', a.opdateret_at)
           ORDER BY (a.set_at IS NOT NULL), a.opdateret_at DESC, a.id), '[]'::jsonb) INTO v
    FROM public.salesbot_aflevering a
    LEFT JOIN LATERAL (
      SELECT em.id, em.liste_id, em.lukket_at FROM public.salesbot_emne em
       WHERE a.slags = 'emne' AND a.assignment_id IS NOT NULL AND em.assignment_id = a.assignment_id
       ORDER BY em.behandlet_at DESC LIMIT 1) e ON true
   WHERE a.modtager_id = v_hvem AND a.tilstand = 'afleveret' AND a.opdateret_at > now() - interval '120 days'
     AND CASE a.slags
           WHEN 'besked' THEN a.set_at IS NULL
           WHEN 'emne' THEN e.id IS NOT NULL AND e.lukket_at IS NULL AND public._oplagt_emne_tilstand(e.id) = 'aaben'
           ELSE NOT EXISTS (SELECT 1 FROM public.activities akt
                             WHERE akt.company_id = a.company_id AND akt.created_at > a.opdateret_at AND akt.created_by = a.modtager_id)
         END;
  RETURN v;
END $$;

/** "Set": kun ens egne poster. En besked forsvinder; en opgave bliver stående, til den er behandlet. */
CREATE OR REPLACE FUNCTION public.nyt_til_dig_set(_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.er_crm_bruger() OR public.er_telemarketing() THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
  UPDATE public.salesbot_aflevering a SET set_at = now()
   WHERE a.id = _id AND a.modtager_id = auth.uid() AND a.tilstand = 'afleveret' AND a.set_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

/**
 * "Det ved vi" på kunde- og emnekortet: de bekræftede (kontrollerede) fund om virksomheden, nyeste først – også dem, der
 * ligger langt ude i fremtiden. For alle interne CRM-brugere; bureauet har ingen adgang.
 */
CREATE OR REPLACE FUNCTION public.det_ved_vi(_company uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb; v_cvr text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.er_crm_bruger() OR public.er_telemarketing() THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
  SELECT nullif(public.cvr_norm(c.cvr), '') INTO v_cvr FROM public.companies c WHERE c.id = _company;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id, 'dato', coalesce(g.kilde_dato, (g.oprettet_at AT TIME ZONE 'Europe/Copenhagen')::date), 'tekst', g.tekst,
           'haendelse_dato', g.haendelse_dato, 'periode', g.data->>'periode',
           'kilde_url', CASE WHEN g.kilde_url ~* '^https?://' THEN g.kilde_url END)
           ORDER BY coalesce(g.kilde_dato, (g.oprettet_at AT TIME ZONE 'Europe/Copenhagen')::date) DESC, g.oprettet_at DESC), '[]'::jsonb) INTO v
    FROM public.salesbot_signal g
   WHERE g.kilde = 'nyhed' AND g.vurdering = 'god' AND coalesce(g.behandling, '') <> 'fjernet'
     AND coalesce(g.data->'kontrol'->>'sikker', '') = 'true'
     AND (g.company_id = _company OR (v_cvr IS NOT NULL AND g.cvr = v_cvr));
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public.salesbot_kontrol_opret(text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salesbot_kontrol_opret(text, uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.nyt_til_dig(uuid), public.nyt_til_dig_set(uuid), public.det_ved_vi(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nyt_til_dig(uuid), public.nyt_til_dig_set(uuid), public.det_ved_vi(uuid) TO authenticated, service_role;