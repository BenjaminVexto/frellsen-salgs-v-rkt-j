
CREATE TABLE public.forlaengelse_ugens_fem (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  saelger_id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  uge_start date NOT NULL,
  runde integer NOT NULL DEFAULT 1 CHECK (runde >= 1),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 5),
  valgt_at timestamptz NOT NULL DEFAULT now(),
  klaret_at timestamptz,
  klaret_type text CHECK (klaret_type IN ('talt','booket')),
  resultat text,
  opfoelgning_dato date,
  activity_id uuid REFERENCES public.activities(id) ON DELETE SET NULL,
  status_foer jsonb,
  CONSTRAINT forlaengelse_ugens_fem_klaret CHECK ((klaret_at IS NULL) = (klaret_type IS NULL)),
  CONSTRAINT forlaengelse_ugens_fem_plads UNIQUE (saelger_id, uge_start, runde, position)
);
CREATE UNIQUE INDEX forlaengelse_ugens_fem_en_aaben ON public.forlaengelse_ugens_fem (saelger_id, company_id) WHERE klaret_at IS NULL;
CREATE INDEX forlaengelse_ugens_fem_company_idx ON public.forlaengelse_ugens_fem (company_id);
CREATE INDEX forlaengelse_ugens_fem_activity_idx ON public.forlaengelse_ugens_fem (activity_id);
CREATE INDEX forlaengelse_ugens_fem_uge_idx ON public.forlaengelse_ugens_fem (uge_start);

GRANT SELECT ON public.forlaengelse_ugens_fem TO authenticated;
GRANT ALL ON public.forlaengelse_ugens_fem TO service_role;
ALTER TABLE public.forlaengelse_ugens_fem ENABLE ROW LEVEL SECURITY;

CREATE POLICY forlaengelse_ugens_fem_laes ON public.forlaengelse_ugens_fem FOR SELECT TO authenticated
USING (
  saelger_id = (SELECT auth.uid())
  OR (SELECT public.has_role((SELECT auth.uid()), 'admin'))
  OR (SELECT public.has_role((SELECT auth.uid()), 'salgssupport'))
);
CREATE POLICY tm_spaerret ON public.forlaengelse_ugens_fem AS RESTRICTIVE FOR ALL
USING (NOT (SELECT public.er_telemarketing())) WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Sælgerens rækker + en version, læst i ét øjebliksbillede.
CREATE FUNCTION public._ugens_fem_version(_saelger uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT md5(coalesce(string_agg(id::text || ':' || uge_start || ':' || runde || ':' || position || ':' || (klaret_at IS NULL)::text, ',' ORDER BY id), ''))
  FROM public.forlaengelse_ugens_fem WHERE saelger_id = _saelger;
$$;

CREATE FUNCTION public.ugens_fem_laes(_saelger uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
    'version', public._ugens_fem_version(_saelger),
    'raekker', coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.uge_start, r.runde, r.position)
                         FROM public.forlaengelse_ugens_fem r WHERE r.saelger_id = _saelger), '[]'::jsonb));
$$;

-- Anvender en plan atomisk. Returnerer false, hvis rækkerne er ændret, siden planen blev lagt.
CREATE FUNCTION public.ugens_fem_anvend(_saelger uuid, _forventet text, _plan jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ugens_fem:' || _saelger::text));
  IF public._ugens_fem_version(_saelger) IS DISTINCT FROM _forventet THEN RETURN false; END IF;

  DELETE FROM public.forlaengelse_ugens_fem
   WHERE saelger_id = _saelger AND klaret_at IS NULL
     AND id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(coalesce(_plan->'slet', '[]'::jsonb)) x);

  UPDATE public.forlaengelse_ugens_fem r
     SET uge_start = (f->>'uge_start')::date, runde = (f->>'runde')::integer, position = (f->>'position')::integer
    FROM jsonb_array_elements(coalesce(_plan->'flyt', '[]'::jsonb)) f
   WHERE r.id = (f->>'id')::uuid AND r.saelger_id = _saelger AND r.klaret_at IS NULL;

  INSERT INTO public.forlaengelse_ugens_fem (saelger_id, company_id, uge_start, runde, position)
  SELECT _saelger, (i->>'company_id')::uuid, (i->>'uge_start')::date, (i->>'runde')::integer, (i->>'position')::integer
    FROM jsonb_array_elements(coalesce(_plan->'indsaet', '[]'::jsonb)) i;
  RETURN true;
END $$;

-- Leje eller kundeejet (serviceaftale) pr. maskine – samme udvalg som forlaengelse_maskiner.
CREATE FUNCTION public.forlaengelse_udstyrstyper(_til date) RETURNS TABLE (serienr text, udstyr_type text)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT DISTINCT ON (e.serienr) e.serienr, u.udstyr_type
  FROM public.machine_enrichment e
  JOIN public.location_equipment_units u ON u.serial_no = e.serienr AND u.is_filter = false
  WHERE e.record_status = 'aktiv' AND e.kilde = 'sn' AND e.binding_ophor IS NOT NULL AND e.binding_ophor <= _til
  ORDER BY e.serienr, u.created_at DESC, u.id
$$;

REVOKE ALL ON FUNCTION public._ugens_fem_version(uuid), public.ugens_fem_laes(uuid), public.ugens_fem_anvend(uuid, text, jsonb), public.forlaengelse_udstyrstyper(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ugens_fem_version(uuid), public.ugens_fem_laes(uuid), public.ugens_fem_anvend(uuid, text, jsonb), public.forlaengelse_udstyrstyper(date) TO service_role;
