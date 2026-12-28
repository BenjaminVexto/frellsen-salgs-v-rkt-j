ALTER TABLE public.machine_agreement_status
  ADD COLUMN IF NOT EXISTS binding_ophor date;

COMMENT ON COLUMN public.machine_agreement_status.binding_ophor IS
  'Den bindingsdato, statussen blev sat på. Statussen gælder kun, så længe maskinens binding_ophor er den samme (NULL = gælder den nuværende dato).';

-- Stempler den aktuelle bindingsdato, når en status oprettes eller ændres uden
-- at datoen er angivet (fx fra en ældre frontend).
CREATE OR REPLACE FUNCTION public._mas_binding_stempel()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  _dato date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.binding_ophor IS NOT NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.binding_ophor IS DISTINCT FROM OLD.binding_ophor
     OR (NEW.status IS NOT DISTINCT FROM OLD.status
         AND NEW.updated_by IS NOT DISTINCT FROM OLD.updated_by) THEN
    RETURN NEW;
  END IF;

  SELECT e.binding_ophor INTO _dato
  FROM public.machine_enrichment e
  WHERE e.serienr = NEW.serienr AND e.record_status = 'aktiv' AND e.kilde = 'sn'
  ORDER BY e.updated_at DESC
  LIMIT 1;

  IF _dato IS NOT NULL THEN
    NEW.binding_ophor := _dato;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS machine_agreement_status_binding_stempel ON public.machine_agreement_status;
CREATE TRIGGER machine_agreement_status_binding_stempel
  BEFORE INSERT OR UPDATE ON public.machine_agreement_status
  FOR EACH ROW EXECUTE FUNCTION public._mas_binding_stempel();

-- Eksisterende statusser gælder maskinens nuværende bindingsdato.
UPDATE public.machine_agreement_status s
SET binding_ophor = e.binding_ophor
FROM public.machine_enrichment e
WHERE s.binding_ophor IS NULL
  AND e.serienr = s.serienr
  AND e.record_status = 'aktiv'
  AND e.kilde = 'sn'
  AND e.binding_ophor IS NOT NULL;

-- Rå maskinrækker til "Aftaler der skal forlænges". Regler (sælger, periode,
-- status pr. bindingsdato, hovedaftale) afgøres i src/lib/aftale-forlaengelse.ts.
CREATE OR REPLACE FUNCTION public.forlaengelse_maskiner(_til date, _serienrs text[] DEFAULT NULL)
RETURNS TABLE(
  serienr text,
  binding_ophor date,
  machine_type text,
  agreement_type text,
  location_id uuid,
  lok_adresse text,
  lok_zip text,
  lok_by text,
  lok_saelger uuid,
  afdeling_nr integer,
  company_id uuid,
  company_navn text,
  company_by text,
  company_saelger uuid,
  segment_1 text,
  segment_2 text,
  status text,
  status_binding date
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT DISTINCT ON (e.serienr)
    e.serienr,
    e.binding_ophor,
    u.machine_type,
    u.agreement_type,
    l.id,
    l.address,
    l.zip,
    l.city,
    l.saelger_user_id,
    COALESCE(l.afdeling_nr, c.afdeling_nr),
    c.id,
    c.name,
    c.city,
    c.assigned_to,
    c.customer_segment_1,
    c.customer_segment_2,
    s.status,
    s.binding_ophor
  FROM public.machine_enrichment e
  JOIN public.location_equipment_units u
    ON u.serial_no = e.serienr AND u.is_filter = false
  JOIN public.locations l ON l.id = u.location_id
  JOIN public.companies c ON c.id = l.company_id
  LEFT JOIN public.machine_agreement_status s ON s.serienr = e.serienr
  WHERE e.record_status = 'aktiv'
    AND e.kilde = 'sn'
    AND e.binding_ophor IS NOT NULL
    AND e.binding_ophor <= _til
    AND (_serienrs IS NULL OR e.serienr = ANY(_serienrs))
  ORDER BY e.serienr, u.created_at DESC, u.id
$$;

REVOKE ALL ON FUNCTION public.forlaengelse_maskiner(date, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forlaengelse_maskiner(date, text[]) TO service_role;

-- Omsætning seneste 12 hele måneder pr. kunde (samme kilde og periode som
-- kundekortet). Med _saelger tælles kun de afdelinger, sælgeren står på.
CREATE OR REPLACE FUNCTION public.forlaengelse_omsaetning(_company_ids uuid[], _saelger uuid DEFAULT NULL)
RETURNS TABLE(company_id uuid, omsaetning numeric)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT sm.company_id, COALESCE(SUM(sm.revenue), 0)
  FROM public.sales_monthly sm
  JOIN public.companies c ON c.id = sm.company_id
  LEFT JOIN public.locations l ON l.id = sm.location_id
  WHERE sm.company_id = ANY(_company_ids)
    AND sm.period >= (date_trunc('month', now())::date - INTERVAL '12 months')::date
    AND sm.period < date_trunc('month', now())::date
    AND (_saelger IS NULL OR COALESCE(l.saelger_user_id, c.assigned_to) = _saelger)
  GROUP BY sm.company_id
$$;

REVOKE ALL ON FUNCTION public.forlaengelse_omsaetning(uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forlaengelse_omsaetning(uuid[], uuid) TO service_role;