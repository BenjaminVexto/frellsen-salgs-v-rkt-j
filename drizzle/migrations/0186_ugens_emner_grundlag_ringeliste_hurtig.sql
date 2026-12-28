CREATE OR REPLACE FUNCTION public.ugens_emner_grundlag() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  PERFORM public._ugens_emner_adgang();
  WITH konti AS MATERIALIZED (
    SELECT c.id, public.cvr_norm(c.cvr) AS cvr, public.cvr_norm(c.parent_cvr) AS pcvr, c.customer_type::text AS ct, c.name,
           coalesce(c.ikke_kontakt, false) AS ikke_kontakt,
           (public.kundetype(c.customer_segment_3) = 'offentlig' OR coalesce(c.is_public, false) OR c.institution_type IS NOT NULL) AS off,
           c.main_branch_code
    FROM public.companies c
    WHERE public.cvr_norm(c.cvr) IS NOT NULL
  ),
  pr_cvr AS MATERIALIZED (
    SELECT k.cvr,
      bool_or(k.ct IN ('aktiv_kunde','sovende_kunde','servicekunde')) AS kunde,
      bool_or(k.ct = 'tidligere_kunde') AS tidligere,
      bool_or(k.ikke_kontakt) AS ikke_kontakt,
      bool_or(k.off) AS off,
      max(k.name) AS navn,
      max(k.main_branch_code) AS vbranche,
      max(k.pcvr) AS pcvr,
      array_agg(k.id) FILTER (WHERE k.ct = 'nyt_emne') AS emne_ids
    FROM konti k GROUP BY k.cvr
  ),
  pen AS MATERIALIZED (
    SELECT p.*, coalesce(p.ansatte_praecis, p.ansatte_estimat) AS ans,
           left(regexp_replace(coalesce(p.zip, ''), '\D', '', 'g'), 4) AS pz
    FROM public.cvr_penheder p WHERE p.is_active
  ),
  relevante AS MATERIALIZED (SELECT DISTINCT p.cvr FROM pen p WHERE p.ans >= 25),
  -- Samme regel som kundetjekket (_kundetjek_firmaer: "saelger_arbejder" og "paa_ringeliste"), regnet samlet pr. CVR i stedet for
  -- ét kald pr. virksomhed (det tog 15 sekunder): åben salgsmulighed, sælgeraktivitet inden for 90 dage, åben egen liste eller
  -- ringeliste-række på pause. Ændres reglen dér, skal den ændres her.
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
    FROM konti k JOIN relevante r ON r.cvr = k.cvr
    WHERE k.ct = 'nyt_emne' GROUP BY k.cvr
  ),
  ring AS MATERIALIZED (
    SELECT public.cvr_norm(c.cvr) AS cvr, max(l.name) AS navn FROM public.contact_list_assignments x
      JOIN public.contact_lists l ON l.id = x.contact_list_id AND l.is_active AND l.liste_type = 'ringeliste'
      JOIN public.companies c ON c.id = x.company_id AND c.customer_type = 'nyt_emne'
     WHERE x.overtaget_at IS NULL AND public.cvr_norm(c.cvr) IS NOT NULL GROUP BY 1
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
     WHERE o.p_nummer IS NOT NULL AND coalesce(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt')
  ),
  alle AS MATERIALIZED (
    SELECT p.p_number, p.cvr, coalesce(nullif(btrim(p.name), ''), c.navn, 'Ukendt navn') AS navn, c.navn AS vnavn,
      p.address, p.pz, p.city, p.ans, p.ansatte_praecis, p.ansatte_interval, p.beskaeftigelse_periode, p.ansatte_serie,
      p.ansatte_foer, p.ansatte_foer_interval, p.ansatte_foer_periode, p.startdato, p.flyttet_dato, p.branch_code,
      p.reklamebeskyttet AS rp, s.reklamebeskyttet AS rv,
      coalesce(s.branchekode, e.branchekode, c.vbranche) AS vbranche,
      c.pcvr, rg.navn AS ringeliste,
      CASE
        WHEN c.cvr IS NULL THEN 'ikke_i_crm'
        WHEN c.kunde THEN 'kunde'
        WHEN c.tidligere THEN 'tidligere_kunde'
        WHEN c.ikke_kontakt OR bl.cvr IS NOT NULL THEN 'ikke_kontakt'
        WHEN n.cvr IS NOT NULL THEN 'sagt_nej'
        WHEN coalesce(t.dialog, false) OR tb.cvr IS NOT NULL OR op.p_nummer IS NOT NULL THEN 'i_dialog'
        WHEN coalesce(s.cvr_status, e.cvr_status) IS NOT NULL AND upper(coalesce(s.cvr_status, e.cvr_status)) NOT IN ('NORMAL','AKTIV') THEN 'ophoert'
        WHEN c.off THEN 'offentlig'
        WHEN p.ans IS NULL THEN 'ukendt_ansatte'
        WHEN p.ans < 25 THEN 'under_25'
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
    LEFT JOIN ring rg ON rg.cvr = p.cvr
  ),
  rest AS MATERIALIZED (SELECT a.* FROM alle a WHERE a.frafald IS NULL),
  -- Distriktet slås op med CRM'ets egen regel, én gang pr. postnummer.
  zips AS MATERIALIZED (
    SELECT z.pz, d.distrikt_id, d.distrikt_navn, d.saelger_user_id
    FROM (SELECT DISTINCT r.pz FROM rest r) z LEFT JOIN LATERAL public._distrikt_saelger(z.pz) d ON true
  ),
  kand AS MATERIALIZED (
    SELECT a.*, d.distrikt_id, d.distrikt_navn, d.saelger_user_id, ka.navn AS deler_adresse, pk.navn AS parent_kunde
    FROM rest a
    LEFT JOIN zips d ON d.pz = a.pz
    -- Deler adressen med en nuværende kunde? Samme adressematch (og indeks) som koblingen af P-enheder til afdelinger.
    LEFT JOIN LATERAL (
      SELECT c.name AS navn FROM public.locations l JOIN public.companies c ON c.id = l.company_id
       WHERE l.zip = a.pz AND public.addr_vej(l.address) = public.addr_vej(a.address) AND public.addr_husnr(l.address) = public.addr_husnr(a.address)
         AND c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde')
       ORDER BY c.name LIMIT 1) ka ON true
    LEFT JOIN pr_cvr pk ON pk.cvr = a.pcvr AND pk.kunde
  )
  SELECT jsonb_build_object(
    'vurderet', (SELECT count(*) FROM alle),
    'frafald', coalesce((SELECT jsonb_object_agg(x.f, x.n) FROM (
        SELECT a.frafald AS f, count(*) AS n FROM alle a WHERE a.frafald IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT 'uden_distrikt', count(*) FROM kand k WHERE k.distrikt_id IS NULL OR k.saelger_user_id IS NULL HAVING count(*) > 0
      ) x), '{}'::jsonb),
    'kandidater', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'p', k.p_number, 'cvr', k.cvr, 'navn', k.navn, 'vnavn', k.vnavn, 'adresse', k.address, 'postnr', k.pz, 'by', k.city,
        'ansatte', k.ans, 'praecis', k.ansatte_praecis IS NOT NULL, 'interval', k.ansatte_interval, 'periode', k.beskaeftigelse_periode,
        'serie', k.ansatte_serie, 'foer', k.ansatte_foer, 'foer_interval', k.ansatte_foer_interval, 'foer_periode', k.ansatte_foer_periode,
        'startdato', k.startdato, 'flyttet', k.flyttet_dato, 'branche', k.branch_code, 'vbranche', k.vbranche,
        'reklame_p', k.rp, 'reklame_v', k.rv,
        'distrikt_id', k.distrikt_id, 'distrikt_navn', k.distrikt_navn, 'saelger', k.saelger_user_id,
        'ringeliste', k.ringeliste, 'deler_adresse', k.deler_adresse, 'parent_kunde', k.parent_kunde))
      FROM kand k WHERE k.distrikt_id IS NOT NULL AND k.saelger_user_id IS NOT NULL), '[]'::jsonb),
    'afvisninger', coalesce((SELECT jsonb_agg(jsonb_build_object('p', f.p_nummer, 'cvr', f.cvr, 'aarsag', f.aarsag, 'at', f.behandlet_at))
      FROM public.salesbot_emneforslag f WHERE f.status = 'afvist'), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;
ALTER FUNCTION public.ugens_emner_grundlag() SET statement_timeout TO '45s';

ALTER FUNCTION public.ugens_emner_grundlag() SET statement_timeout TO '45s';
