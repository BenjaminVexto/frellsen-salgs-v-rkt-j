-- Kundesøgningen på /virksomheder: hele søgegrundlaget i ét kald (konti + afdelinger + koblede P-enheder).
-- SECURITY INVOKER: brugerens egne RLS-regler gælder (my_afdelinger, tm_spaerret) præcis som ved de gamle enkeltkald.
-- Kun tilføjelser; den gamle kode bruger ikke funktionerne.
CREATE OR REPLACE FUNCTION public.virksomhed_soegegrundlag(_afdeling integer DEFAULT NULL, _ids uuid[] DEFAULT NULL, _kendt text DEFAULT NULL)
RETURNS json
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $fn$
  WITH k AS MATERIALIZED (
    SELECT c.id, c.name, c.visma_enhed, c.cvr, c.address, c.city, c.zip, c.municipality, c.customer_type, c.sources,
           c.customer_segment_1, c.customer_segment_2, c.afdeling_nr, c.last_purchase_date, c.last_sales_date,
           c.last_consumable_sales_date, c.has_active_equipment, c.employees, c.is_public, c.binding_status,
           c.customer_segment_3, c.customer_category, c.afloest_af_company_id, c.assigned_to, c.visma_id,
           c.visma_delivery_id, c.koeber_paa_konto, c.phone,
           row_number() OVER (ORDER BY c.name, c.id) - 1 AS ix
    FROM public.companies c
    WHERE (_afdeling IS NULL OR c.afdeling_nr = _afdeling)
      AND (_ids IS NULL OR c.id = ANY (_ids))
      AND NOT (SELECT public.er_telemarketing())
  ), lp AS (
    SELECT x.location_id,
           array_agg(x.p_nummer ORDER BY x.p_nummer) AS p,
           array_agg(p.name ORDER BY x.p_nummer) FILTER (WHERE coalesce(p.name, '') <> '') AS n
    FROM public.location_pnr_link x
    LEFT JOIN public.cvr_penheder p ON p.p_number = x.p_nummer
    WHERE x.kilde IN ('auto', 'manuel') AND x.location_id IS NOT NULL
    GROUP BY x.location_id
  ), kj AS (
    SELECT coalesce(json_agg(json_build_array(
      k.id, k.name, k.visma_enhed, k.cvr, k.address, k.city, k.zip, k.municipality, k.customer_type, k.sources,
      k.customer_segment_1, k.customer_segment_2, k.afdeling_nr, k.last_purchase_date, k.last_sales_date,
      k.last_consumable_sales_date, k.has_active_equipment, k.employees, k.is_public, k.binding_status,
      k.customer_segment_3, k.customer_category, k.afloest_af_company_id, k.assigned_to, k.visma_id,
      k.visma_delivery_id, k.koeber_paa_konto, k.phone) ORDER BY k.ix), '[]'::json) AS j
    FROM k
  ), lj AS (
    SELECT coalesce(json_agg(json_build_array(k.ix, l.city, l.address, l.zip, l.visma_delivery_no, l.saelger_user_id, lp.p, lp.n) ORDER BY k.ix, l.id), '[]'::json) AS j
    FROM public.locations l
    JOIN k ON k.id = l.company_id
    LEFT JOIN lp ON lp.location_id = l.id
  ), t AS MATERIALIZED (
    SELECT json_build_object('k', (SELECT j FROM kj), 'l', (SELECT j FROM lj))::text AS t
  ), h AS MATERIALIZED (
    SELECT t.t, md5(t.t) AS v FROM t
  )
  -- Er udtrækket uændret siden sidst (samme fingeraftryk), sendes kun fingeraftrykket.
  SELECT CASE WHEN h.v = _kendt THEN json_build_object('v', h.v, 'u', true)
              ELSE ('{"v":"' || h.v || '","g":' || h.t || '}')::json END
  FROM h
$fn$;

REVOKE ALL ON FUNCTION public.virksomhed_soegegrundlag(integer, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.virksomhed_soegegrundlag(integer, uuid[], text) TO authenticated, service_role;

-- Maskinfiltrene: ét samlet udtræk pr. virksomhed, hentes først når et maskinfilter bruges.
CREATE OR REPLACE FUNCTION public.virksomhed_udstyr_oversigt()
RETURNS json
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $fn$
  SELECT coalesce(json_agg(json_build_array(x.company_id, x.laan, x.service, x.leje, x.typer)), '[]'::json)
  FROM (
    SELECT l.company_id,
           coalesce(bool_or(u.is_free_loan), false) AS laan,
           coalesce(bool_or(u.has_service_contract), false) AS service,
           coalesce(bool_or(NOT coalesce(u.is_free_loan, false) AND lower(coalesce(u.agreement_type, '')) LIKE '%leje%'), false) AS leje,
           array_agg(DISTINCT u.machine_type) FILTER (WHERE coalesce(u.machine_type, '') <> '') AS typer
    FROM public.location_equipment_units u
    JOIN public.locations l ON l.id = u.location_id
    WHERE NOT (SELECT public.er_telemarketing())
    GROUP BY l.company_id
  ) x
$fn$;

REVOKE ALL ON FUNCTION public.virksomhed_udstyr_oversigt() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.virksomhed_udstyr_oversigt() TO authenticated, service_role;
