ALTER TABLE public.agreements ADD COLUMN IF NOT EXISTS maskinudloeb_afgjort boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.agreements.maskinudloeb_afgjort IS 'Har administratoren selv taget stilling til "Kontakt ikke kunden ved maskinudløb"? false = rækken er oprettet automatisk (fx ved upload af dokument) og indgår ikke i reglen om maskinudløb; kunderne følger deres øvrige aftale. Det gemte hak på en ikke-afgjort række er kun en kopi af den gældende regel, så ældre kode giver samme udløbslister.';

CREATE UNIQUE INDEX IF NOT EXISTS agreements_koder_unik
  ON public.agreements ((coalesce(nullif(btrim(kp1_code), ''), '')), (coalesce(nullif(btrim(kp2_code), ''), '')))
  WHERE nullif(btrim(kp1_code), '') IS NOT NULL OR nullif(btrim(kp2_code), '') IS NOT NULL;

CREATE OR REPLACE FUNCTION public.aftale_lejemaskiner(_ids uuid[])
 RETURNS TABLE(agreement_id uuid, antal bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH a AS (
    SELECT id,
           nullif(btrim(kp1_code), '') AS k1,
           nullif(btrim(kp2_code), '') AS k2
    FROM public.agreements
    -- Rækker, hvor der ikke er taget stilling til hakket, afgør ikke reglen (samme regel som afgoerendeAftale).
    WHERE maskinudloeb_afgjort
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
$function$;