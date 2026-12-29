-- SalesBot: løs selv og aflever færdige emner. Kun tilføjelser, så den publicerede kode kan køre videre.
ALTER TABLE public.salesbot_indstillinger
  ADD COLUMN IF NOT EXISTS aflever_direkte boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handl_maaneder integer NOT NULL DEFAULT 9 CHECK (handl_maaneder BETWEEN 1 AND 24);

CREATE TABLE public.salesbot_distriktsliste (
  distrikt_id uuid PRIMARY KEY REFERENCES public.distrikter(id) ON DELETE CASCADE,
  liste_id uuid NOT NULL UNIQUE REFERENCES public.contact_lists(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.salesbot_distriktsliste TO authenticated;
GRANT ALL ON public.salesbot_distriktsliste TO service_role;
ALTER TABLE public.salesbot_distriktsliste ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_distriktsliste_kun_admin ON public.salesbot_distriktsliste FOR SELECT TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_distriktsliste AS RESTRICTIVE FOR ALL TO public USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Loggen over afleveringer: hvem/hvad/hvornår. "ville" = kontakten "Aflever direkte" er slukket, og intet er oprettet.
CREATE TABLE public.salesbot_aflevering (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  noegle text NOT NULL UNIQUE,
  slags text NOT NULL CHECK (slags IN ('emne','kunde')),
  tilstand text NOT NULL CHECK (tilstand IN ('ville','venter','afleveret','sprunget')),
  navn text NOT NULL,
  cvr text,
  p_nummer text,
  company_id uuid,
  signal_ids uuid[] NOT NULL DEFAULT '{}',
  modtager_id uuid,
  modtager_navn text,
  distrikt_navn text,
  grund text,
  forklaring text,
  tidspunkt text,
  assignment_id uuid,
  udfoert_af text NOT NULL DEFAULT 'Planlagt kørsel',
  oprettet_at timestamptz NOT NULL DEFAULT now(),
  opdateret_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX salesbot_aflevering_tilstand_idx ON public.salesbot_aflevering (tilstand, opdateret_at DESC);
GRANT SELECT ON public.salesbot_aflevering TO authenticated;
GRANT ALL ON public.salesbot_aflevering TO service_role;
ALTER TABLE public.salesbot_aflevering ENABLE ROW LEVEL SECURITY;
CREATE POLICY salesbot_aflevering_kun_admin ON public.salesbot_aflevering FOR SELECT TO authenticated USING ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.salesbot_aflevering AS RESTRICTIVE FOR ALL TO public USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Den nuværende liste bliver Sønderjylland/Fyns liste; emnerne på den røres ikke.
INSERT INTO public.salesbot_distriktsliste (distrikt_id, liste_id)
SELECT d.id, i.liste_id FROM public.salesbot_indstillinger i JOIN public.distrikter d ON d.navn = 'Sønderjylland/Fyn'
 WHERE i.liste_id IS NOT NULL ON CONFLICT DO NOTHING;
UPDATE public.contact_lists l SET name = 'Oplagte emner – Sønderjylland/Fyn'
 WHERE l.id IN (SELECT x.liste_id FROM public.salesbot_distriktsliste x) AND l.name = 'Oplagte emner';

/** Kun serveren (den planlagte kørsel) – aldrig en indlogget bruger. */
CREATE OR REPLACE FUNCTION public._kun_server() RETURNS void LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NOT NULL OR coalesce(auth.role(), 'service_role') <> 'service_role' THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
END $$;

/** Alle lister til oplagte emner: distrikternes og den fra indstillingerne. */
CREATE OR REPLACE FUNCTION public._oplagte_lister() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT x.liste_id FROM public.salesbot_distriktsliste x
  UNION SELECT i.liste_id FROM public.salesbot_indstillinger i WHERE i.liste_id IS NOT NULL
$$;

/** Distriktets egen liste "Oplagte emner – <distrikt>"; oprettes første gang der er brug for den. */
CREATE OR REPLACE FUNCTION public._oplagte_liste(_distrikt uuid, _af uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v uuid; d public.distrikter;
BEGIN
  IF _distrikt IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('oplagte_liste:' || _distrikt::text, 0));
  SELECT x.liste_id INTO v FROM public.salesbot_distriktsliste x WHERE x.distrikt_id = _distrikt;
  IF v IS NOT NULL THEN RETURN v; END IF;
  SELECT * INTO d FROM public.distrikter x WHERE x.id = _distrikt AND x.aktiv;
  IF d.id IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.contact_lists (name, description, liste_type, is_active, created_by, moede_saelger_user_id)
  VALUES ('Oplagte emner – ' || d.navn, 'Emner med en aktuel grund til at ringe i ' || d.navn, 'intern', true,
          coalesce(_af, d.saelger_user_id, d.daekkes_af_user_id), coalesce(d.saelger_user_id, d.daekkes_af_user_id))
  RETURNING id INTO v;
  INSERT INTO public.salesbot_distriktsliste (distrikt_id, liste_id) VALUES (_distrikt, v);
  RETURN v;
END $$;
CREATE OR REPLACE FUNCTION public._oplagte_emner_godkend(_emner jsonb, _af uuid)
 RETURNS TABLE(p_nummer text, navn text, godkendt boolean, grund text, company_id uuid, oprettet boolean, sat_paa_pause integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  e jsonb; pe public.cvr_penheder;
  v_liste uuid; v_id uuid; v_ny boolean; v_grund text; v_pause integer; v_ass uuid;
  v_modtager uuid; v_klasse text; v_navn text; v_pz text; v_url text; v_dato date; v_tekst text;
  k record; s record; v_tidl boolean; v_std uuid;
BEGIN
  SELECT i.liste_id INTO v_std FROM public.salesbot_indstillinger i LIMIT 1;

  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(_emner, '[]'::jsonb)) x LOOP
    v_id := NULL; v_ny := false; v_grund := NULL; v_pause := 0; v_ass := NULL; v_navn := coalesce(e->>'p', '');
    -- Hvert emne i sin egen delblok: fejler noget, rulles også et nyoprettet kort tilbage, og de øvrige emner fortsætter.
    BEGIN
      SELECT x.* INTO pe FROM public.cvr_penheder x WHERE x.p_number = e->>'p';
      -- Én egen liste pr. distrikt, oprettet første gang der er brug for den; uden distrikt bruges listen fra indstillingerne.
      v_liste := coalesce(public._oplagte_liste(nullif(e->>'distrikt_id', '')::uuid, coalesce(_af, nullif(e->>'modtager', '')::uuid)), v_std);
      IF pe.p_number IS NULL THEN
        v_grund := 'adressen findes ikke i CVR-data';
      ELSIF v_liste IS NULL OR NOT EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = v_liste AND l.liste_type = 'intern' AND l.is_active) THEN
        v_grund := 'distriktets liste til oplagte emner findes ikke eller er lukket';
      ELSE
        v_modtager := nullif(e->>'modtager', '')::uuid;
        v_klasse := e->>'klasse';
        v_tekst := left(coalesce(nullif(btrim(e->>'grund'), ''), ''), 500);
        v_url := CASE WHEN (e->>'kilde_url') ~* '^https?://' THEN left(e->>'kilde_url', 500) END;
        v_dato := nullif(e->>'kilde_dato', '')::date;
        v_pz := left(regexp_replace(coalesce(pe.zip, ''), '\D', '', 'g'), 4);
        v_navn := coalesce(nullif(btrim(pe.name), ''), (SELECT max(c.name) FROM public.companies c WHERE public.cvr_norm(c.cvr) = pe.cvr), 'Ukendt navn');
        -- Låsen gør et dobbeltklik ufarligt: det andet kald venter og ser derefter, at emnet ligger på listen.
        PERFORM pg_advisory_xact_lock(hashtextextended('ugens_emner_kort:' || pe.cvr, 0));

        IF v_klasse IS NULL OR v_klasse NOT IN ('A','B') OR v_tekst = '' THEN
          v_grund := 'mangler en grund til at ringe';
        ELSIF v_modtager IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = v_modtager AND pr.is_active)
           OR NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_modtager AND r.role IN ('saelger','admin'))
           OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_modtager AND r.role = 'telemarketing') THEN
          v_grund := 'der skal vælges en aktiv modtager';
        ELSIF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = pe.cvr AND coalesce(c.ikke_kontakt, false))
           OR EXISTS (SELECT 1 FROM public.cvr_blocklist b WHERE b.cvr = pe.cvr) THEN
          v_grund := 'ønsker ikke kontakt';
        ELSIF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = pe.cvr
                       AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')) THEN
          v_grund := 'er blevet kunde i mellemtiden';
        -- Tidligere kunde: kun når serveren har beregnet et stærkt signal (klasse A og mærket fra serveren), OG der findes
        -- et dateret nyhedssignal om stedet på virksomheden. Vækst fra CVR eller middelsignaler alene er aldrig nok.
        ELSIF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = pe.cvr AND c.customer_type = 'tidligere_kunde')
          AND NOT (v_klasse = 'A' AND coalesce((e->>'tidligere_kunde')::boolean, false)
                   AND EXISTS (SELECT 1 FROM public.salesbot_signal sg
                                WHERE sg.cvr = pe.cvr AND sg.kilde = 'nyhed' AND sg.vurdering = 'god' AND sg.kilde_dato IS NOT NULL
                                  AND sg.type IN ('flytning','nyt_domicil','ombygning','ny_afdeling','sammenlaegning'))) THEN
          v_grund := 'er tidligere kunde, og der er ikke en stærk grund til at ringe';
        ELSE
          v_tidl := EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = pe.cvr AND c.customer_type = 'tidligere_kunde');
          -- 1) Emnekort på præcis samme adresse genbruges.
          SELECT c.id INTO v_id FROM public.companies c
           WHERE public.cvr_norm(c.cvr) = pe.cvr AND c.customer_type = 'nyt_emne'
             AND left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = v_pz
             AND public.addr_n_vej(c.address) = public.addr_n_vej(pe.address)
             AND public.addr_n_husnr(c.address) = public.addr_n_husnr(pe.address)
           ORDER BY c.created_at LIMIT 1;
          -- Tidligere kunde: det eksisterende virksomhedskort bruges (samme adresse, dernæst samme postnummer, dernæst
          -- seneste køb). Der oprettes aldrig et nyt kort, og kundetype og tildelt sælger på kortet røres ikke.
          IF v_id IS NULL AND v_tidl THEN
            SELECT c.id INTO v_id FROM public.companies c
             WHERE public.cvr_norm(c.cvr) = pe.cvr AND c.customer_type = 'tidligere_kunde'
             ORDER BY (left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = v_pz
                       AND public.addr_n_vej(c.address) = public.addr_n_vej(pe.address)
                       AND public.addr_n_husnr(c.address) = public.addr_n_husnr(pe.address)) DESC NULLS LAST,
                      (left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = v_pz) DESC NULLS LAST,
                      greatest(c.last_purchase_date, c.last_sales_date) DESC NULLS LAST, c.created_at
             LIMIT 1;
          END IF;

          -- 2) Reglen om én aktiv liste tjekkes, FØR der oprettes et kort: på kortet selv, eller på søsterkort med samme
          --    CVR og postnummer, når adressen ikke har sit eget kort.
          FOR s IN
            SELECT c.id FROM public.companies c
             WHERE c.id = v_id
                OR (v_id IS NULL AND public.cvr_norm(c.cvr) = pe.cvr
                    AND left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = v_pz)
          LOOP
            IF EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id IN (SELECT public._oplagte_lister()) AND a.company_id = s.id) THEN
              v_grund := 'lå allerede på listen'; EXIT;
            END IF;
            SELECT x.aarsag, x.liste_navn, x.status INTO k FROM public._liste_konflikt(v_liste, s.id) x WHERE x.aarsag <> 'pause' LIMIT 1;
            IF FOUND THEN
              v_grund := CASE k.aarsag
                WHEN 'ikke_kontakt' THEN 'ønsker ikke kontakt'
                WHEN 'intern_liste' THEN 'står på den egne liste "' || coalesce(k.liste_navn, '') || '"'
                WHEN 'dialog_ringeliste' THEN 'er i dialog på ringelisten "' || coalesce(k.liste_navn, '') || '"'
                ELSE 'står allerede på en anden liste' END;
              EXIT;
            END IF;
            -- Kun A-emner må overtages fra bureauets ringeliste; B-emner bliver hos bureauet.
            IF v_klasse = 'B' AND EXISTS (
                 SELECT 1 FROM public.contact_list_assignments a JOIN public.contact_lists l ON l.id = a.contact_list_id
                  WHERE a.company_id IN (SELECT public._samme_virksomhed(s.id)) AND l.is_active AND l.liste_type = 'ringeliste'
                    AND a.overtaget_at IS NULL AND public._liste_status_klasse(a.status::text) <> 'afsluttet') THEN
              v_grund := 'står på en ringeliste og bliver dér, fordi der kun er én grund til at ringe'; EXIT;
            END IF;
          END LOOP;

          IF v_grund IS NULL THEN
            -- 3) Adresse uden eget kort: nyt emnekort med adressens egen adresse.
            IF v_id IS NULL AND v_tidl THEN
              RAISE EXCEPTION 'den tidligere kundes virksomhedskort blev ikke fundet';
            END IF;
            IF v_id IS NULL THEN
              INSERT INTO public.companies (cvr, name, address, zip, city, main_branch_code, employees, customer_type, sources,
                                            source_created_by, source_updated_at, assigned_to)
              VALUES (pe.cvr, v_navn, pe.address, v_pz, pe.city, pe.branch_code, coalesce(pe.ansatte_praecis, pe.ansatte_estimat), 'nyt_emne', ARRAY['cvr'],
                      coalesce(_af, v_modtager), now(), v_modtager)
              RETURNING id INTO v_id;
              v_ny := true;
            END IF;
            -- 4) Den eksisterende vej: rækken indsættes, og listens egne vagter sætter bureauets række på pause.
            INSERT INTO public.contact_list_assignments (contact_list_id, company_id, assigned_to, anledning, anledning_url, anledning_dato)
            VALUES (v_liste, v_id, v_modtager, v_tekst, v_url, coalesce(v_dato, (now() AT TIME ZONE 'Europe/Copenhagen')::date))
            RETURNING id INTO v_ass;
            SELECT count(*) INTO v_pause FROM public.contact_list_assignments a
             WHERE a.overtaget_af_liste_id = v_liste AND a.company_id IN (SELECT public._samme_virksomhed(v_id));
            INSERT INTO public.salesbot_emne (p_nummer, cvr, navn, adresse, postnr, bynavn, distrikt_id, distrikt_navn, klasse, grund, kilde_url, kilde_dato,
                                              status, modtager_id, company_id, liste_id, assignment_id, fra_ringeliste, behandlet_af)
            VALUES (pe.p_number, pe.cvr, v_navn, pe.address, v_pz, pe.city, nullif(e->>'distrikt_id', '')::uuid, e->>'distrikt_navn', v_klasse, v_tekst, v_url, v_dato,
                    'godkendt', v_modtager, v_id, v_liste, v_ass, v_pause > 0, _af);
          END IF;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_grund := SQLERRM; v_ny := false; v_pause := 0; v_id := NULL;
    END;
    p_nummer := e->>'p'; navn := v_navn; godkendt := v_grund IS NULL; grund := v_grund;
    company_id := CASE WHEN v_grund IS NULL THEN v_id END; oprettet := v_ny; sat_paa_pause := v_pause;
    RETURN NEXT;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public._kunde_paa_vej_besked(_signal uuid, _company uuid, _modtager uuid, _tekst text, _dato date, _af uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.salesbot_signal; c public.companies; v_akt uuid;
  v_tekst text := btrim(coalesce(_tekst, ''));
  v_idag date := (now() AT TIME ZONE 'Europe/Copenhagen')::date;
BEGIN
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
  VALUES (_modtager, coalesce(_af, _modtager), c.id, v_akt, v_tekst);
  UPDATE public.salesbot_signal
     SET behandling = 'besked', behandlet_at = now(), behandlet_af = _af, modtager_id = _modtager, company_id = c.id, activity_id = v_akt
   WHERE id = s.id;
  RETURN jsonb_build_object('ok', true, 'activity_id', v_akt, 'company_id', c.id);
END $function$;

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
    -- Kun den nye søgekørsel: omfang ligger på planen. Den gamle publicerede kode har intet omfang og berøres ikke.
    -- Låsen på indstillingerne ovenfor gør reservationen fælles og atomisk for alle kørslens job.
    IF v_grund IS NULL AND j.agent_kode = '1B' AND j.koersel_type = 'nat' AND j.koersel_id IS NOT NULL
       AND j.resultat->>'omfang' IN ('by','land','loes') AND v_model LIKE 'claude-haiku-%' THEN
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

CREATE OR REPLACE FUNCTION public.oplagte_emner_godkend(_emner jsonb)
 RETURNS TABLE(p_nummer text, navn text, godkendt boolean, grund text, company_id uuid, oprettet boolean, sat_paa_pause integer)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public._ugens_emner_adgang();
  RETURN QUERY SELECT * FROM public._oplagte_emner_godkend(_emner, auth.uid());
END $$;

CREATE OR REPLACE FUNCTION public.kunde_paa_vej_besked(_signal uuid, _company uuid, _modtager uuid, _tekst text, _dato date)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public._ugens_emner_adgang();
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501'; END IF;
  RETURN public._kunde_paa_vej_besked(_signal, _company, _modtager, _tekst, _dato, auth.uid());
END $$;

/** Virksomhedskortet for et CVR-nummer: nuværende kunde, dernæst tidligere kunde, dernæst emne; seneste køb først. */
CREATE OR REPLACE FUNCTION public.salesbot_kort(_cvr text) RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v uuid;
BEGIN
  PERFORM public._ugens_emner_adgang();
  SELECT c.id INTO v FROM public.companies c
   WHERE _cvr ~ '^\d{8}$' AND public.cvr_norm(c.cvr) = _cvr
   ORDER BY CASE WHEN c.customer_type::text IN ('aktiv_kunde','sovende_kunde','servicekunde') THEN 0 WHEN c.customer_type::text = 'tidligere_kunde' THEN 1 ELSE 2 END,
            greatest(c.last_purchase_date, c.last_sales_date) DESC NULLS LAST, c.created_at
   LIMIT 1;
  RETURN v;
END $$;

/** Kandidater til et fundet navn. Korte navne (2 tegn) matcher kun hele navnet eller dets første ord. Adressen følger med. */
CREATE OR REPLACE FUNCTION public.signal_match_kandidater(_kerne text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH k AS (SELECT lower(btrim(replace(replace(coalesce(_kerne, ''), '%', ''), '_', ''))) AS q),
  c AS (
    SELECT public.cvr_norm(c.cvr) AS cvr, c.name AS navn, c.city AS bynavn, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS postnr,
           NULL::text AS p, 'crm'::text AS kilde,
           c.customer_type::text IN ('aktiv_kunde','sovende_kunde','servicekunde') AS kunde, c.id AS id, c.address AS adresse
      FROM public.companies c, k
     WHERE (length(k.q) >= 3 AND lower(c.name) LIKE '%' || k.q || '%')
        OR (length(k.q) = 2 AND (lower(c.name) = k.q OR lower(c.name) LIKE k.q || ' %'))
     ORDER BY length(c.name) LIMIT 40
  ),
  p AS (
    SELECT p.cvr, p.name AS navn, p.city AS bynavn, left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS postnr,
           p.p_number AS p, 'penhed'::text AS kilde, false AS kunde, NULL::uuid AS id, p.address AS adresse
      FROM public.cvr_penheder p, k
     WHERE p.is_active AND ((length(k.q) >= 3 AND lower(p.name) LIKE '%' || k.q || '%')
        OR (length(k.q) = 2 AND (lower(p.name) = k.q OR lower(p.name) LIKE k.q || ' %')))
     ORDER BY length(p.name) LIMIT 40
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('cvr', x.cvr, 'navn', x.navn, 'by', x.bynavn, 'postnr', x.postnr, 'p', x.p, 'kilde', x.kilde, 'kunde', x.kunde, 'id', x.id, 'adresse', x.adresse)), '[]'::jsonb)
    FROM (SELECT * FROM c UNION ALL SELECT * FROM p) x;
$$;

/** Opretter ét job, der finder virksomheden bag uløste fund. Deler nattens prisgrænse med nattens søgning. */
CREATE OR REPLACE FUNCTION public.salesbot_loes_opret(_type text, _bestilt_af uuid, _plan jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_koersel uuid; v_id uuid;
  v_dag timestamptz := date_trunc('day', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen';
BEGIN
  PERFORM public._kun_server();
  IF _type NOT IN ('nat','manuel') THEN RAISE EXCEPTION 'Ugyldig kørsel'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('salesbot_loes_opret'));
  IF EXISTS (SELECT 1 FROM public.salesbot_job j WHERE j.agent_kode = '1B' AND j.resultat->>'omfang' = 'loes' AND j.status IN ('koe','koerer') AND j.oprettet_at > now() - interval '30 minutes') THEN
    RETURN jsonb_build_object('fejl', 'Fundene behandles allerede');
  END IF;
  IF _type = 'nat' THEN
    SELECT j.koersel_id INTO v_koersel FROM public.salesbot_job j
     WHERE j.agent_kode = '1B' AND j.koersel_type = 'nat' AND j.koersel_id IS NOT NULL AND j.oprettet_at >= v_dag ORDER BY j.oprettet_at DESC LIMIT 1;
  END IF;
  INSERT INTO public.salesbot_job (agent_kode, assignment_id, koersel_id, koersel_type, bestilt_af, status, resultat)
  VALUES ('1B', NULL, coalesce(v_koersel, gen_random_uuid()), _type, _bestilt_af, 'koe',
          coalesce(_plan, '{}'::jsonb) || jsonb_build_object('type', 'loes', 'omfang', 'loes', 'distrikt_navn', 'Find virksomheden bag fundene'))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END $$;

/** Afviser sælgeren et afleveret emne som ikke relevant, gemmes det som læring: samme hændelse kommer ikke igen. */
CREATE OR REPLACE FUNCTION public.salesbot_laer_afvisninger() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  PERFORM public._kun_server();
  WITH x AS (
    UPDATE public.salesbot_emne e SET lukket_at = now(), lukket_grund = 'fjernet'
      FROM public.contact_list_assignments a
     WHERE a.id = e.assignment_id AND e.status = 'godkendt' AND e.lukket_at IS NULL AND a.status::text = 'ikke_relevant'
    RETURNING e.cvr, a.status_aarsag
  ), s AS (
    UPDATE public.salesbot_signal g
       SET vurdering = 'stoej', vurderet_at = now(),
           vurdering_aarsag = left('Sælgeren: ' || coalesce(nullif(btrim(x.status_aarsag), ''), 'ikke relevant'), 200)
      FROM x WHERE g.cvr = x.cvr AND g.vurdering = 'god'
    RETURNING g.id
  )
  SELECT count(*) INTO n FROM s;
  RETURN n;
END $$;

/**
 * Afleverer nattens beslutninger i ét trin. Er kontakten "Aflever direkte til sælgerne" slukket (eller er det en prøve),
 * oprettes, sendes og pauses intet: beslutningen gemmes kun som "ville". Kun serveren må kalde den.
 */
CREATE OR REPLACE FUNCTION public.salesbot_aflever(_plan jsonb, _kun_proeve boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s public.salesbot_indstillinger; x jsonb; r record; l public.salesbot_aflevering;
  v_ud jsonb := '[]'::jsonb; v_til text; v_fork text; v_ass uuid; v_job uuid; v_company uuid; v_rest integer; v_direkte boolean; v_res jsonb;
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
  -- Beslutninger, der ikke længere gælder (fx fordi en administrator selv har godkendt emnet), vises ikke mere.
  DELETE FROM public.salesbot_aflevering a WHERE a.tilstand IN ('ville','venter') AND a.noegle <> ALL (v_noegler);

  FOR x IN SELECT y FROM jsonb_array_elements(coalesce(_plan, '[]'::jsonb)) y LOOP
    v_til := NULL; v_fork := NULL; v_ass := NULL; v_job := NULL; v_company := nullif(x->>'company_id', '')::uuid;
    IF coalesce(x->>'noegle', '') = '' OR coalesce(x->>'slags', '') NOT IN ('emne','kunde') THEN CONTINUE; END IF;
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
    ELSE
      v_res := public._kunde_paa_vej_besked(nullif(x->>'signal_id', '')::uuid, v_company, nullif(x->>'modtager', '')::uuid, x->>'tekst', nullif(x->>'dato', '')::date, NULL);
      IF v_res ? 'fejl' THEN v_til := 'sprunget'; v_fork := v_res->>'fejl'; ELSE v_til := 'afleveret'; END IF;
    END IF;

    INSERT INTO public.salesbot_aflevering (noegle, slags, tilstand, navn, cvr, p_nummer, company_id, signal_ids, modtager_id, modtager_navn, distrikt_navn, grund, forklaring, tidspunkt, assignment_id, udfoert_af)
    VALUES (x->>'noegle', x->>'slags', v_til, left(coalesce(x->>'navn', 'Ukendt'), 200), x->>'cvr', x->>'p', v_company,
            coalesce((SELECT array_agg((z #>> '{}')::uuid) FROM jsonb_array_elements(coalesce(x->'signal_ids', '[]'::jsonb)) z), '{}'),
            nullif(x->>'modtager', '')::uuid, x->>'modtager_navn', x->>'distrikt_navn', left(x->>'grund', 600), left(v_fork, 300), x->>'tidspunkt', v_ass,
            CASE WHEN coalesce(_kun_proeve, false) THEN 'Behandl kendte fund igen' ELSE 'Planlagt kørsel' END)
    ON CONFLICT (noegle) DO UPDATE SET tilstand = excluded.tilstand, navn = excluded.navn, company_id = excluded.company_id, signal_ids = excluded.signal_ids,
      modtager_id = excluded.modtager_id, modtager_navn = excluded.modtager_navn, distrikt_navn = excluded.distrikt_navn, grund = excluded.grund,
      forklaring = excluded.forklaring, tidspunkt = excluded.tidspunkt, assignment_id = excluded.assignment_id, udfoert_af = excluded.udfoert_af, opdateret_at = now();
    v_ud := v_ud || jsonb_build_object('noegle', x->>'noegle', 'tilstand', v_til, 'forklaring', v_fork, 'job_id', v_job);
  END LOOP;
  RETURN jsonb_build_object('direkte', v_direkte, 'raekker', v_ud);
END $$;

REVOKE ALL ON FUNCTION public._kun_server(), public._oplagte_lister(), public._oplagte_liste(uuid, uuid), public._oplagte_emner_godkend(jsonb, uuid),
  public._kunde_paa_vej_besked(uuid, uuid, uuid, text, date, uuid), public.salesbot_loes_opret(text, uuid, jsonb), public.salesbot_laer_afvisninger(),
  public.salesbot_aflever(jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._kun_server(), public._oplagte_lister(), public._oplagte_liste(uuid, uuid), public._oplagte_emner_godkend(jsonb, uuid),
  public._kunde_paa_vej_besked(uuid, uuid, uuid, text, date, uuid), public.salesbot_loes_opret(text, uuid, jsonb), public.salesbot_laer_afvisninger(),
  public.salesbot_aflever(jsonb, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.salesbot_kort(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesbot_kort(text) TO authenticated, service_role;
