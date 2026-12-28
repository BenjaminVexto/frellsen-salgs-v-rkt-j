CREATE OR REPLACE FUNCTION public.ugens_emner_godkend(_ids uuid[])
RETURNS TABLE(forslag_id uuid, navn text, godkendt boolean, grund text, company_id uuid, oprettet boolean, sat_paa_pause integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
#variable_conflict use_column
DECLARE
  f public.salesbot_emneforslag;
  v_liste uuid; v_id uuid; v_ny boolean; v_grund text; v_pause integer;
  k record; s record;
BEGIN
  PERFORM public._ugens_emner_adgang();
  SELECT i.liste_id INTO v_liste FROM public.salesbot_indstillinger i LIMIT 1;
  IF v_liste IS NULL OR NOT EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = v_liste AND l.liste_type = 'intern' AND l.is_active) THEN
    RAISE EXCEPTION 'Listen SalesBot-emner er ikke valgt i SalesBots indstillinger';
  END IF;

  -- Rækkelåsen gør et dobbeltklik ufarligt: det andet kald venter og ser derefter, at forslaget er behandlet.
  FOR f IN
    SELECT x.* FROM public.salesbot_emneforslag x
     WHERE x.id = ANY(_ids) AND x.status = 'foreslaaet'
     ORDER BY x.raekke, x.id
     FOR UPDATE
  LOOP
    v_id := NULL; v_ny := false; v_grund := NULL; v_pause := 0;
    -- Hvert emne i sin egen delblok: fejler noget, rulles også et nyoprettet kort tilbage, og de øvrige emner fortsætter.
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('ugens_emner_kort:' || f.cvr, 0));

      -- Tjekkes igen ved godkendelsen, for forslaget kan være flere dage gammelt. Gælder hele CVR-nummeret, som i udvælgelsen.
      IF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = f.cvr AND coalesce(c.ikke_kontakt, false))
         OR EXISTS (SELECT 1 FROM public.cvr_blocklist b WHERE b.cvr = f.cvr) THEN
        v_grund := 'ønsker ikke kontakt';
      ELSIF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = f.cvr
                     AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')) THEN
        v_grund := 'er blevet kunde i mellemtiden';
      ELSIF EXISTS (SELECT 1 FROM public.companies c WHERE public.cvr_norm(c.cvr) = f.cvr AND c.customer_type = 'tidligere_kunde') THEN
        v_grund := 'er tidligere kunde';
      ELSE
        -- 1) Emnekort på præcis samme adresse genbruges.
        SELECT c.id INTO v_id FROM public.companies c
         WHERE public.cvr_norm(c.cvr) = f.cvr AND c.customer_type = 'nyt_emne'
           AND left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = f.postnr
           AND public.addr_n_vej(c.address) = public.addr_n_vej(f.adresse)
           AND public.addr_n_husnr(c.address) = public.addr_n_husnr(f.adresse)
         ORDER BY c.created_at LIMIT 1;

        -- 2) Reglen om én aktiv liste (samme funktion som databasens vagt bruger) tjekkes, FØR der oprettes et kort:
        --    på kortet selv, eller på søsterkort med samme CVR og postnummer, når P-enheden ikke har sit eget kort.
        FOR s IN
          SELECT c.id FROM public.companies c
           WHERE c.id = v_id
              OR (v_id IS NULL AND public.cvr_norm(c.cvr) = f.cvr
                  AND left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) = f.postnr)
        LOOP
          IF EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id = v_liste AND a.company_id = s.id) THEN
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
        END LOOP;

        IF v_grund IS NULL THEN
          -- 3) P-enhed uden eget kort: nyt emnekort med P-enhedens egen adresse.
          IF v_id IS NULL THEN
            INSERT INTO public.companies (cvr, name, address, zip, city, main_branch_code, employees, customer_type, sources,
                                          source_created_by, source_updated_at, assigned_to)
            VALUES (f.cvr, f.navn, f.adresse, f.postnr, f.by, f.branchekode, f.ansatte, 'nyt_emne', ARRAY['cvr'],
                    auth.uid(), now(), f.saelger_user_id)
            RETURNING id INTO v_id;
            v_ny := true;
          END IF;
          -- 4) Den eksisterende vej: rækken indsættes, og listens egne vagter sætter bureauets række på pause.
          INSERT INTO public.contact_list_assignments (contact_list_id, company_id, assigned_to, anledning, anledning_dato)
          VALUES (v_liste, v_id, f.saelger_user_id, f.begrundelse, (now() AT TIME ZONE 'Europe/Copenhagen')::date);
          SELECT count(*) INTO v_pause FROM public.contact_list_assignments a
           WHERE a.overtaget_af_liste_id = v_liste AND a.company_id IN (SELECT public._samme_virksomhed(v_id));
          UPDATE public.salesbot_emneforslag
             SET status = 'godkendt', company_id = v_id, behandlet_at = now(), behandlet_af = auth.uid()
           WHERE id = f.id;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_grund := SQLERRM; v_ny := false; v_pause := 0;
    END;
    forslag_id := f.id; navn := f.navn; godkendt := v_grund IS NULL; grund := v_grund;
    company_id := CASE WHEN v_grund IS NULL THEN v_id END; oprettet := v_ny; sat_paa_pause := v_pause;
    RETURN NEXT;
  END LOOP;
END $fn$;

REVOKE ALL ON FUNCTION public.ugens_emner_godkend(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ugens_emner_godkend(uuid[]) TO authenticated, service_role;

COMMENT ON FUNCTION public.ugens_emner_virksomhed(uuid, boolean) IS 'DEPRECATED: erstattet af ugens_emner_godkend, som gør det hele i ét trin';