ALTER TABLE public.agreements
  ADD COLUMN IF NOT EXISTS ansvarlig_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.agreements.ansvarlig_id IS 'Valgfri ansvarlig for aftalen. Ser aftalens udløbslinje på forsiden. Udfyldes aldrig automatisk.';

CREATE INDEX IF NOT EXISTS agreements_ansvarlig_id_idx ON public.agreements (ansvarlig_id);

-- Antal lejemaskiner hos de kunder, hvor aftalen er den afgørende aftale.
-- Samme regel som src/lib/master-agreement.ts (afgoerendeAftale): KP2-aftale slår KP1-aftale;
-- har aftalen begge koder, skal begge passe.
CREATE OR REPLACE FUNCTION public.aftale_lejemaskiner(_ids uuid[])
RETURNS TABLE(agreement_id uuid, antal bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH a AS (
    SELECT id,
           nullif(btrim(kp1_code), '') AS k1,
           nullif(btrim(kp2_code), '') AS k2
    FROM public.agreements
  ),
  c AS (
    SELECT id,
           substring(customer_segment_1 from '^\s*(\d+)') AS k1,
           substring(customer_segment_2 from '^\s*(\d+)') AS k2
    FROM public.companies
  ),
  g AS (
    SELECT c.id AS company_id,
           (SELECT a.id
              FROM a
             WHERE (a.k2 IS NOT NULL AND a.k2 = c.k2 AND (a.k1 IS NULL OR a.k1 = c.k1))
                OR (a.k2 IS NULL AND a.k1 IS NOT NULL AND a.k1 = c.k1)
             ORDER BY (a.k2 IS NOT NULL) DESC, (a.k1 IS NOT NULL) DESC, a.id
             LIMIT 1) AS agreement_id
    FROM c
    WHERE c.k1 IS NOT NULL OR c.k2 IS NOT NULL
  )
  SELECT g.agreement_id, count(*)::bigint
  FROM g
  JOIN public.locations l ON l.company_id = g.company_id
  JOIN public.location_equipment_units u ON u.location_id = l.id
  WHERE g.agreement_id = ANY(_ids)
    AND u.is_filter = false
    AND u.udstyr_type IN ('leje_binding', 'leje_ub')
  GROUP BY g.agreement_id
$$;

REVOKE ALL ON FUNCTION public.aftale_lejemaskiner(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aftale_lejemaskiner(uuid[]) TO service_role;