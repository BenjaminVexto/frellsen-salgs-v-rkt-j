-- Mindre udtræk til kundesøgningen: afdelingerne ligger nu inde i virksomhedens række, og felter, der er magen til
-- virksomhedens egne (adresse, by, postnr., leveringsnr., sælger), sendes som mærket true i stedet for at blive gentaget.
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
           c.visma_delivery_id, c.koeber_paa_konto, c.phone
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
  ), la AS (
    SELECT l.company_id,
           json_agg(
             CASE WHEN lp.location_id IS NULL THEN json_build_array(
               CASE WHEN l.city = k.city THEN to_json(true) ELSE to_json(l.city) END,
               CASE WHEN l.address = k.address THEN to_json(true) ELSE to_json(l.address) END,
               CASE WHEN l.zip = k.zip THEN to_json(true) ELSE to_json(l.zip) END,
               CASE WHEN l.visma_delivery_no = k.visma_delivery_id THEN to_json(true) ELSE to_json(l.visma_delivery_no) END,
               CASE WHEN l.saelger_user_id = k.assigned_to THEN to_json(true) ELSE to_json(l.saelger_user_id) END)
             ELSE json_build_array(
               CASE WHEN l.city = k.city THEN to_json(true) ELSE to_json(l.city) END,
               CASE WHEN l.address = k.address THEN to_json(true) ELSE to_json(l.address) END,
               CASE WHEN l.zip = k.zip THEN to_json(true) ELSE to_json(l.zip) END,
               CASE WHEN l.visma_delivery_no = k.visma_delivery_id THEN to_json(true) ELSE to_json(l.visma_delivery_no) END,
               CASE WHEN l.saelger_user_id = k.assigned_to THEN to_json(true) ELSE to_json(l.saelger_user_id) END,
               lp.p, lp.n)
             END ORDER BY l.id) AS j
    FROM public.locations l
    JOIN k ON k.id = l.company_id
    LEFT JOIN lp ON lp.location_id = l.id
    GROUP BY l.company_id
  ), t AS MATERIALIZED (
    SELECT coalesce(json_agg(json_build_array(
      k.id, k.name, k.visma_enhed, k.cvr, k.address, k.city, k.zip, k.municipality, k.customer_type, k.sources,
      k.customer_segment_1, k.customer_segment_2, k.afdeling_nr, k.last_purchase_date, k.last_sales_date,
      k.last_consumable_sales_date, k.has_active_equipment, k.employees, k.is_public, k.binding_status,
      k.customer_segment_3, k.customer_category, k.afloest_af_company_id, k.assigned_to, k.visma_id,
      CASE WHEN k.visma_delivery_id = k.visma_id THEN to_json(true) ELSE to_json(k.visma_delivery_id) END,
      k.koeber_paa_konto, k.phone, la.j) ORDER BY k.name, k.id), '[]'::json)::text AS t
    FROM k
    LEFT JOIN la ON la.company_id = k.id
  ), h AS MATERIALIZED (
    SELECT t.t, md5(t.t) AS v FROM t
  )
  -- Er udtrækket uændret siden sidst (samme fingeraftryk), sendes kun fingeraftrykket.
  SELECT CASE WHEN h.v = _kendt THEN json_build_object('v', h.v, 'u', true)
              ELSE ('{"v":"' || h.v || '","k":' || h.t || '}')::json END
  FROM h
$fn$;
