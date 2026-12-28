-- "Hos bureauet" afgøres nu pr. adresse (samme CVR og postnummer), præcis som reglen om én aktiv liste, og ikke pr. CVR-nummer.
CREATE OR REPLACE FUNCTION public.emne_filter(_cvr text[])
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '45s'
AS $fn$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  IF _cvr IS NULL OR cardinality(_cvr) = 0 THEN RETURN '[]'::jsonb; END IF;
  WITH konti AS MATERIALIZED (
    SELECT c.id, public.cvr_norm(c.cvr) AS cvr, public.cvr_norm(c.parent_cvr) AS pcvr, c.customer_type::text AS ct, c.name,
           coalesce(c.ikke_kontakt, false) AS ikke_kontakt,
           (public.kundetype(c.customer_segment_3) = 'offentlig' OR coalesce(c.is_public, false) OR c.institution_type IS NOT NULL) AS off,
           c.main_branch_code, left(regexp_replace(coalesce(c.zip, ''), '\D', '', 'g'), 4) AS pz
    FROM public.companies c
    WHERE public.cvr_norm(c.cvr) = ANY(_cvr)
  ),
  pr_cvr AS MATERIALIZED (
    SELECT k.cvr,
      bool_or(k.ct IN ('aktiv_kunde','sovende_kunde','servicekunde')) AS kunde,
      bool_or(k.ct = 'tidligere_kunde') AS tidligere,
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
    FROM konti k WHERE k.ct = 'nyt_emne' GROUP BY k.cvr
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
      END AS frafald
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
END $fn$;
