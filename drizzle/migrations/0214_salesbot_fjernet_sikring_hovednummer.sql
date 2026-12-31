-- SalesBot 31/12-2026: fjernede fund afleveres aldrig (ekstra sikring), og agent 2's hovednummer gemmes på nye emner.
-- Kun funktioner; ingen data og ingen ændring af agenternes indstillinger (max_tokens røres ikke).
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
    -- Ekstra sikring: et fund, der er fjernet, frafaldet eller vurderet som støj, afleveres aldrig – uanset planen.
    IF EXISTS (SELECT 1 FROM public.salesbot_signal g
                WHERE (g.id IN (SELECT (z #>> '{}')::uuid FROM jsonb_array_elements(coalesce(x->'signal_ids', '[]'::jsonb)) z)
                       OR g.id = nullif(x->>'signal_id', '')::uuid)
                  AND (g.behandling = 'fjernet' OR g.vurdering = 'stoej' OR nullif(g.data->>'frafald', '') IS NOT NULL)) THEN
      v_til := 'sprunget'; v_fork := 'Fundet er fjernet eller frafaldet og afleveres ikke';
    ELSIF NOT v_direkte THEN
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
  -- Hovednummeret uden +45, mellemrum og tegn; kun 8 cifre godtages.
  v_tlf text := regexp_replace(regexp_replace(coalesce(_r->>'hovednummer', ''), '[\s().-]', '', 'g'), '^(\+|00)45', '');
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

  -- Hovednummeret gemmes under samme betingelser som hjemmesiden: siden er bekræftet, feltet er tomt, og virksomheden
  -- er et nyt emne. Et nummer overskrives aldrig.
  IF v_tlf ~ '^[2-9][0-9]{7}$' AND (_r->'hjemmeside_bekraeftet') = 'true'::jsonb THEN
    UPDATE public.companies SET phone = v_tlf
     WHERE id = a.company_id AND nullif(btrim(phone), '') IS NULL AND customer_type = 'nyt_emne';
    IF FOUND THEN v_res := v_res || jsonb_build_object('hovednummer_gemt', true); END IF;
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
