-- Kolonnevis udtræk til kundesøgningen: én liste pr. felt (alle i samme rækkefølge), så ens værdier står samlet og
-- udtrækket fylder mindre på mobilnet. Afdelingernes felter, der er magen til virksomhedens, sendes som mærket true.
-- SECURITY INVOKER: brugerens egne RLS-regler gælder (my_afdelinger, tm_spaerret).
CREATE OR REPLACE FUNCTION public.virksomhed_soegegrundlag(_afdeling integer DEFAULT NULL, _ids uuid[] DEFAULT NULL, _kendt text DEFAULT NULL)
RETURNS json
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $fn$
  WITH k AS MATERIALIZED (
    SELECT c.id, c.name, c.visma_enhed, c.cvr, c.address, c.city, c.zip, c.municipality, c.customer_type, c.sources, c.customer_segment_1, c.customer_segment_2, c.afdeling_nr, c.last_purchase_date, c.last_sales_date, c.last_consumable_sales_date, c.has_active_equipment, c.employees, c.is_public, c.binding_status, c.customer_segment_3, c.customer_category, c.afloest_af_company_id, c.assigned_to, c.visma_id, c.visma_delivery_id, c.koeber_paa_konto, c.phone,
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
  ), l AS MATERIALIZED (
    SELECT k.ix,
           CASE WHEN l.city = k.city THEN to_json(true) ELSE to_json(l.city) END AS city,
           CASE WHEN l.address = k.address THEN to_json(true) ELSE to_json(l.address) END AS address,
           CASE WHEN l.zip = k.zip THEN to_json(true) ELSE to_json(l.zip) END AS zip,
           CASE WHEN l.visma_delivery_no = k.visma_delivery_id THEN to_json(true) ELSE to_json(l.visma_delivery_no) END AS nr,
           CASE WHEN l.saelger_user_id = k.assigned_to THEN to_json(true) ELSE to_json(l.saelger_user_id) END AS saelger,
           lp.p, lp.n,
           row_number() OVER (ORDER BY k.ix, l.id) - 1 AS li
    FROM public.locations l
    JOIN k ON k.id = l.company_id
    LEFT JOIN lp ON lp.location_id = l.id
  ), kc AS (
    -- Kolonnevis (én liste pr. felt i samme rækkefølge): ens værdier står samlet og fylder langt mindre på nettet.
    SELECT json_build_object('id', json_agg(s.id), 'name', json_agg(s.name), 'visma_enhed', json_agg(s.visma_enhed), 'cvr', json_agg(s.cvr), 'address', json_agg(s.address), 'city', json_agg(s.city), 'zip', json_agg(s.zip), 'municipality', json_agg(s.municipality), 'customer_type', json_agg(s.customer_type), 'sources', json_agg(s.sources), 'customer_segment_1', json_agg(s.customer_segment_1), 'customer_segment_2', json_agg(s.customer_segment_2), 'afdeling_nr', json_agg(s.afdeling_nr), 'last_purchase_date', json_agg(s.last_purchase_date), 'last_sales_date', json_agg(s.last_sales_date), 'last_consumable_sales_date', json_agg(s.last_consumable_sales_date), 'has_active_equipment', json_agg(s.has_active_equipment), 'employees', json_agg(s.employees), 'is_public', json_agg(s.is_public), 'binding_status', json_agg(s.binding_status), 'customer_segment_3', json_agg(s.customer_segment_3), 'customer_category', json_agg(s.customer_category), 'afloest_af_company_id', json_agg(s.afloest_af_company_id), 'assigned_to', json_agg(s.assigned_to), 'visma_id', json_agg(s.visma_id), 'visma_delivery_id', json_agg(CASE WHEN s.visma_delivery_id = s.visma_id THEN to_json(true) ELSE to_json(s.visma_delivery_id) END), 'koeber_paa_konto', json_agg(s.koeber_paa_konto), 'phone', json_agg(s.phone)) AS j
    FROM (SELECT * FROM k ORDER BY k.ix) s
  ), lc AS (
    SELECT json_build_object('ix', json_agg(s.ix), 'city', json_agg(s.city), 'address', json_agg(s.address), 'zip', json_agg(s.zip),
                             'nr', json_agg(s.nr), 'saelger', json_agg(s.saelger),
                             'pn', coalesce(json_agg(json_build_array(s.li, s.p, s.n)) FILTER (WHERE s.p IS NOT NULL), '[]'::json)) AS j
    FROM (SELECT * FROM l ORDER BY l.li) s
  ), t AS MATERIALIZED (
    SELECT json_build_object('k', (SELECT j FROM kc), 'l', (SELECT j FROM lc))::text AS t
  ), h AS MATERIALIZED (
    SELECT t.t, md5(t.t) AS v FROM t
  )
  -- Er udtrækket uændret siden sidst (samme fingeraftryk), sendes kun fingeraftrykket.
  SELECT CASE WHEN h.v = _kendt THEN json_build_object('v', h.v, 'u', true)
              ELSE ('{"v":"' || h.v || '","g":' || h.t || '}')::json END
  FROM h
$fn$;
