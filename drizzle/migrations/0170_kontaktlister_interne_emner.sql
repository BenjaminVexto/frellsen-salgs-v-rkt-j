ALTER TABLE public.contact_lists
  ADD COLUMN IF NOT EXISTS liste_type text NOT NULL DEFAULT 'ringeliste'
  CONSTRAINT contact_lists_liste_type_check CHECK (liste_type IN ('ringeliste','intern'));

ALTER TABLE public.contact_list_assignments
  ADD COLUMN IF NOT EXISTS anledning text,
  ADD COLUMN IF NOT EXISTS anledning_url text,
  ADD COLUMN IF NOT EXISTS anledning_dato date,
  ADD COLUMN IF NOT EXISTS oplaeg text;

-- En intern liste må aldrig have ringere
CREATE OR REPLACE FUNCTION public._intern_liste_ingen_ringer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = NEW.contact_list_id AND l.liste_type = 'intern') THEN
    RAISE EXCEPTION 'En egen liste kan ikke have ringere';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public._intern_liste_ingen_ringer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS intern_liste_ingen_ringer ON public.kontaktliste_ringer;
CREATE TRIGGER intern_liste_ingen_ringer
  BEFORE INSERT OR UPDATE ON public.kontaktliste_ringer
  FOR EACH ROW EXECUTE FUNCTION public._intern_liste_ingen_ringer();

CREATE OR REPLACE FUNCTION public._liste_type_vagt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.liste_type = 'intern' AND EXISTS (SELECT 1 FROM public.kontaktliste_ringer r WHERE r.contact_list_id = NEW.id) THEN
    RAISE EXCEPTION 'Listen har ringere og kan ikke gøres til egen liste';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public._liste_type_vagt() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS liste_type_vagt ON public.contact_lists;
CREATE TRIGGER liste_type_vagt
  BEFORE UPDATE OF liste_type ON public.contact_lists
  FOR EACH ROW EXECUTE FUNCTION public._liste_type_vagt();

-- Eksisterende liste med egne emner
UPDATE public.contact_lists SET liste_type = 'intern'
 WHERE name = 'Leads fra LinkedIn' AND liste_type <> 'intern';

-- Ny tom liste til SalesBot-emner (idempotent)
INSERT INTO public.contact_lists (name, description, is_active, liste_type, created_by)
SELECT 'SalesBot-emner', 'Egne udvalgte emner med anledning og oplæg', true, 'intern',
       (SELECT l.created_by FROM public.contact_lists l WHERE l.name = 'Leads fra LinkedIn' ORDER BY l.created_at LIMIT 1)
WHERE NOT EXISTS (SELECT 1 FROM public.contact_lists WHERE name = 'SalesBot-emner');

-- Overlap mellem en intern liste og aktive ringelister
CREATE OR REPLACE FUNCTION public.interne_emner_overlap(_list uuid)
RETURNS TABLE(company_id uuid, liste_navn text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _admin boolean;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'Ikke logget ind'; END IF;
  IF public.er_telemarketing() THEN RAISE EXCEPTION 'Ingen adgang'; END IF;
  _admin := public.is_admin(_uid);
  RETURN QUERY
  WITH egne AS (
    SELECT a.company_id, c.cvr, c.zip
    FROM public.contact_list_assignments a
    JOIN public.companies c ON c.id = a.company_id
    WHERE a.contact_list_id = _list AND (_admin OR a.assigned_to = _uid)
  ), andre AS (
    SELECT a2.company_id, l2.name, a2.status::text AS status, a2.updated_at, c2.cvr, c2.zip
    FROM public.contact_list_assignments a2
    JOIN public.contact_lists l2 ON l2.id = a2.contact_list_id
    JOIN public.companies c2 ON c2.id = a2.company_id
    WHERE a2.contact_list_id <> _list AND l2.is_active AND l2.liste_type = 'ringeliste'
  ), hits AS (
    SELECT e.company_id, x.name, x.status, x.updated_at
    FROM egne e JOIN andre x ON x.company_id = e.company_id
    UNION ALL
    SELECT e.company_id, x.name, x.status, x.updated_at
    FROM egne e JOIN andre x ON x.cvr = e.cvr AND x.zip = e.zip
    WHERE nullif(btrim(e.cvr), '') IS NOT NULL AND x.company_id <> e.company_id
  )
  SELECT DISTINCT ON (h.company_id) h.company_id, h.name, h.status
  FROM hits h
  ORDER BY h.company_id, h.updated_at DESC;
END $$;
REVOKE EXECUTE ON FUNCTION public.interne_emner_overlap(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.interne_emner_overlap(uuid) TO authenticated;