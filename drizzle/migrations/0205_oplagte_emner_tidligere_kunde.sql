CREATE OR REPLACE FUNCTION public.emne_filter(_cvr text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '45s'
AS $function$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  IF _cvr IS NULL OR cardinality(_cvr) = 0 THEN RETURN '[]'::jsonb; END IF;
  WITH konti AS MATERIALIZED (
    SELECT c.id, public.cvr_norm(c.cvr) AS cvr, public.cvr_norm(c.parent_cvr) AS pcvr, c.customer_type::text AS ct, c.name,
           coalesce(c.ikke_kontakt, false) AS ikke_kontakt,
           (public.kundetype(c.customer_segment_3) = 'offentlig' OR coalesce(c.is_public, false) OR c.institution_type IS NOT NULL) AS off,
           c.main_branch_code, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS pz,
           greatest(c.last_purchase_date, c.last_sales_date) AS koeb
    FROM public.companies c
    WHERE public.cvr_norm(c.cvr) = ANY(_cvr)
  ),
  pr_cvr AS MATERIALIZED (
    SELECT k.cvr,
      bool_or(k.ct IN ('aktiv_kunde','sovende_kunde','servicekunde')) AS kunde,
      bool_or(k.ct = 'tidligere_kunde') AS tidligere,
      max(k.koeb) FILTER (WHERE k.ct = 'tidligere_kunde') AS seneste_koeb,
      bool_or(k.ikke_kontakt) AS ikke_kontakt,
      bool_or(k.off) AS off,
      max(k.name) AS navn,
      max(k.main_branch_code) AS vbranche,
      max(k.pcvr) AS pcvr
    FROM konti k GROUP BY k.cvr
  ),
  pen AS MATERIALIZED (
    SELECT p.*, coalesce(p.ansatte_praecis, p.ansatte_estimat) AS ans,
           left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS pz
    FROM public.cvr_penheder p WHERE p.is_active AND p.cvr = ANY(_cvr)
  ),
  -- Samme regel som kundetjekket (_kundetjek_firmaer) og ugens_emner_grundlag; ændres den dér, skal den ændres her.
  tjek_cvr AS MATERIALIZED (
    SELECT k.cvr,
      bool_or(
        EXISTS (SELECT 1 FROM public.sales_opportunities o WHERE o.company_id = k.id
                 AND coalesce(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt'))
        OR EXISTS (SELECT 1 FROM public.activities a WHERE a.company_id = k.id AND a.udfoert_at > now() - interval '90 days'
                 AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = a.created_by AND r.role = 'telemarketing'))
        OR EXISTS (SELECT 1 FROM public.contact_list_assignments x JOIN public.contact_lists l ON l.id = x.contact_list_id
                 WHERE x.company_id = k.id
                   AND ((l.liste_type = 'intern' AND l.is_active AND public._liste_status_klasse(x.status::text) <> 'afsluttet')
                     OR (l.liste_type = 'ringeliste' AND x.overtaget_at IS NOT NULL)))
      ) AS dialog
    FROM konti k WHERE k.ct IN ('nyt_emne','tidligere_kunde') GROUP BY k.cvr
  ),
  ring AS MATERIALIZED (
    SELECT k.cvr, k.pz, max(l.name) AS navn FROM public.contact_list_assignments x
      JOIN public.contact_lists l ON l.id = x.contact_list_id AND l.is_active AND l.liste_type = 'ringeliste'
      JOIN konti k ON k.id = x.company_id AND k.ct = 'nyt_emne'
     WHERE x.overtaget_at IS NULL AND public._liste_status_klasse(x.status::text) <> 'afsluttet' GROUP BY 1, 2
  ),
  nej AS MATERIALIZED (
    SELECT DISTINCT k.cvr FROM public.contact_list_assignments a JOIN konti k ON k.id = a.company_id
     WHERE a.status::text IN ('ikke_interesseret','oensker_ikke_kontakt','ikke_relevant','tabt')
    UNION
    SELECT DISTINCT k.cvr FROM public.sales_opportunities o JOIN konti k ON k.id = o.company_id
     WHERE coalesce(o.status_v2::text, o.status::text) = 'tabt'
  ),
  tilbud AS MATERIALIZED (
    SELECT DISTINCT k.cvr FROM public.quotes q JOIN konti k ON k.id = q.company_id
     WHERE q.status::text IN ('kladde','sendt','under_opfølgning')
  ),
  opp_p AS MATERIALIZED (
    SELECT DISTINCT o.p_nummer FROM public.sales_opportunities o
     WHERE o.p_nummer IN (SELECT p.p_number FROM pen p) AND coalesce(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt')
  ),
  alle AS MATERIALIZED (
    SELECT p.p_number, p.cvr, coalesce(nullif(btrim(p.name), ''), c.navn, 'Ukendt navn') AS navn, c.navn AS vnavn,
      p.address, p.pz, p.city, p.ans, p.ansatte_praecis, p.ansatte_interval, p.beskaeftigelse_periode, p.ansatte_serie,
      p.ansatte_foer, p.ansatte_foer_interval, p.ansatte_foer_periode, p.startdato, p.flyttet_dato, p.branch_code,
      p.reklamebeskyttet AS rp, s.reklamebeskyttet AS rv,
      coalesce(s.branchekode, e.branchekode, c.vbranche) AS vbranche,
      c.pcvr, rg.navn AS ringeliste,
      CASE
        WHEN c.kunde THEN 'kunde'
        WHEN c.tidligere THEN 'tidligere_kunde'
        WHEN c.ikke_kontakt OR bl.cvr IS NOT NULL THEN 'ikke_kontakt'
        WHEN n.cvr IS NOT NULL THEN 'sagt_nej'
        WHEN coalesce(t.dialog, false) OR tb.cvr IS NOT NULL OR op.p_nummer IS NOT NULL THEN 'i_dialog'
        WHEN coalesce(s.cvr_status, e.cvr_status) IS NOT NULL AND upper(coalesce(s.cvr_status, e.cvr_status)) NOT IN ('NORMAL','AKTIV') THEN 'ophoert'
        WHEN c.off THEN 'offentlig'
      END AS frafald,
      -- Tidligere kunde (og ikke kunde på nogen konto): må blive et emne, men kun med et stærkt signal. Det afgør koden
      -- (relevans i salesbot/emner.ts) ud fra 'tidligere' og den årsag, der gælder uanset signal ('frafald_ellers').
      (coalesce(c.tidligere, false) AND NOT coalesce(c.kunde, false)) AS tidl, c.seneste_koeb,
      CASE
        WHEN c.kunde THEN 'kunde'
        WHEN c.ikke_kontakt OR bl.cvr IS NOT NULL THEN 'ikke_kontakt'
        WHEN n.cvr IS NOT NULL THEN 'sagt_nej'
        WHEN coalesce(t.dialog, false) OR tb.cvr IS NOT NULL OR op.p_nummer IS NOT NULL THEN 'i_dialog'
        WHEN coalesce(s.cvr_status, e.cvr_status) IS NOT NULL AND upper(coalesce(s.cvr_status, e.cvr_status)) NOT IN ('NORMAL','AKTIV') THEN 'ophoert'
        WHEN c.off THEN 'offentlig'
      END AS frafald_ellers
    FROM pen p
    LEFT JOIN pr_cvr c ON c.cvr = p.cvr
    LEFT JOIN public.cvr_penhed_sync_status s ON s.cvr = p.cvr
    LEFT JOIN public.cvr_enhed e ON e.cvr = p.cvr
    LEFT JOIN public.cvr_blocklist bl ON bl.cvr = p.cvr
    LEFT JOIN nej n ON n.cvr = p.cvr
    LEFT JOIN tilbud tb ON tb.cvr = p.cvr
    LEFT JOIN opp_p op ON op.p_nummer = p.p_number
    LEFT JOIN tjek_cvr t ON t.cvr = p.cvr
    LEFT JOIN ring rg ON rg.cvr = p.cvr AND rg.pz = p.pz
  ),
  zips AS MATERIALIZED (
    SELECT z.pz, d.distrikt_id, d.distrikt_navn, d.saelger_user_id
    FROM (SELECT DISTINCT a.pz FROM alle a) z LEFT JOIN LATERAL public._distrikt_saelger(z.pz) d ON true
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'p', a.p_number, 'cvr', a.cvr, 'navn', a.navn, 'vnavn', a.vnavn, 'adresse', a.address, 'postnr', a.pz, 'by', a.city,
      'ansatte', a.ans, 'praecis', a.ansatte_praecis IS NOT NULL, 'interval', a.ansatte_interval, 'periode', a.beskaeftigelse_periode,
      'serie', a.ansatte_serie, 'foer', a.ansatte_foer, 'foer_interval', a.ansatte_foer_interval, 'foer_periode', a.ansatte_foer_periode,
      'startdato', a.startdato, 'flyttet', a.flyttet_dato, 'branche', a.branch_code, 'vbranche', a.vbranche,
      'reklame_p', a.rp, 'reklame_v', a.rv,
      'distrikt_id', d.distrikt_id, 'distrikt_navn', d.distrikt_navn, 'saelger', d.saelger_user_id,
      'saelger_navn', pr.full_name, 'saelger_aktiv', coalesce(pr.is_active, false),
      'ringeliste', a.ringeliste, 'frafald', a.frafald,
      'tidligere', a.tidl, 'seneste_koeb', a.seneste_koeb, 'frafald_ellers', a.frafald_ellers,
      'deler_adresse', (SELECT c.name FROM public.locations l JOIN public.companies c ON c.id = l.company_id
         WHERE l.zip = a.pz AND public.addr_vej(l.address) = public.addr_vej(a.address) AND public.addr_husnr(l.address) = public.addr_husnr(a.address)
           AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde') ORDER BY c.name LIMIT 1),
      'parent_kunde', (SELECT max(c.name) FROM public.companies c WHERE a.pcvr IS NOT NULL AND public.cvr_norm(c.cvr) = a.pcvr
           AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde'))
    )), '[]'::jsonb) INTO v
  FROM alle a
  LEFT JOIN zips d ON d.pz = a.pz
  LEFT JOIN public.profiles pr ON pr.id = d.saelger_user_id;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.oplagte_emner_godkend(_emner jsonb)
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
  k record; s record; v_tidl boolean;
BEGIN
  PERFORM public._ugens_emner_adgang();
  SELECT i.liste_id INTO v_liste FROM public.salesbot_indstillinger i LIMIT 1;
  IF v_liste IS NULL OR NOT EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = v_liste AND l.liste_type = 'intern' AND l.is_active) THEN
    RAISE EXCEPTION 'Listen til oplagte emner er ikke valgt i indstillingerne';
  END IF;

  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(_emner, '[]'::jsonb)) x LOOP
    v_id := NULL; v_ny := false; v_grund := NULL; v_pause := 0; v_ass := NULL; v_navn := coalesce(e->>'p', '');
    -- Hvert emne i sin egen delblok: fejler noget, rulles også et nyoprettet kort tilbage, og de øvrige emner fortsætter.
    BEGIN
      SELECT x.* INTO pe FROM public.cvr_penheder x WHERE x.p_number = e->>'p';
      IF NOT FOUND THEN
        v_grund := 'adressen findes ikke i CVR-data';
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
                      auth.uid(), now(), v_modtager)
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
                    'godkendt', v_modtager, v_id, v_liste, v_ass, v_pause > 0, auth.uid());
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
