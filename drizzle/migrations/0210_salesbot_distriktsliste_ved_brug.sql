-- Distriktets liste oprettes først, når et emne faktisk lægges på den (ikke når emnet springes over).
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
      -- Til kontrollerne bruges distriktets liste, hvis den findes; den oprettes først, når emnet faktisk lægges på den.
      v_liste := coalesce((SELECT x.liste_id FROM public.salesbot_distriktsliste x WHERE x.distrikt_id = nullif(e->>'distrikt_id', '')::uuid), v_std);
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
            v_liste := coalesce(public._oplagte_liste(nullif(e->>'distrikt_id', '')::uuid, coalesce(_af, v_modtager)), v_liste);
            IF NOT EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = v_liste AND l.liste_type = 'intern' AND l.is_active) THEN
              RAISE EXCEPTION 'distriktets liste til oplagte emner findes ikke eller er lukket';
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
