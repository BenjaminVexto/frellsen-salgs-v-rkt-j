
-- Én aktiv kontaktliste pr. virksomhed. Interne lister overtager fra ringelister.
ALTER TABLE public.contact_list_assignments
  ADD COLUMN IF NOT EXISTS overtaget_at timestamptz,
  ADD COLUMN IF NOT EXISTS overtaget_af_liste_id uuid,
  ADD COLUMN IF NOT EXISTS overtag_dialog boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.contact_list_assignments.overtaget_at IS 'Rækken er på pause, når feltet er udfyldt (overtaget af en egen liste). Status bevares.';
COMMENT ON COLUMN public.contact_list_assignments.overtaget_af_liste_id IS 'Den interne liste, der overtog. Bevidst uden FK (en ekstra FK til contact_lists gør eksisterende indlejringer tvetydige); nulstilles af trigger, når listen slettes.';
CREATE INDEX IF NOT EXISTS idx_cla_overtaget_af ON public.contact_list_assignments (overtaget_af_liste_id) WHERE overtaget_af_liste_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public._liste_status_klasse(_status text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN _status IN ('ikke_interesseret','ikke_relevant','forkert_nummer','ikke_opnaaet','oensker_ikke_kontakt','vundet','tabt') THEN 'afsluttet'
    WHEN _status IN ('ring_igen','møde_booket','tilbud_oensket') THEN 'dialog'
    ELSE 'aaben' END
$$;

-- Samme virksomhed = samme company_id, eller samme ikke-tomme cvr og samme postnr.
CREATE OR REPLACE FUNCTION public._samme_virksomhed(_company uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _company
  UNION
  SELECT c2.id FROM public.companies c
  JOIN public.companies c2 ON c2.cvr = c.cvr AND c2.zip = c.zip AND c2.cvr IS NOT NULL AND c2.cvr <> ''
  WHERE c.id = _company AND nullif(btrim(c.cvr), '') IS NOT NULL
$$;

-- Fælles regel for trigger og liste_konflikter. 'pause' blokerer ikke (rækken indsættes på pause).
CREATE OR REPLACE FUNCTION public._liste_konflikt(_list uuid, _company uuid)
RETURNS TABLE(aarsag text, liste_navn text, status text, pause_liste uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_type text; r record;
BEGIN
  SELECT l.liste_type INTO v_type FROM public.contact_lists l WHERE l.id = _list;
  IF v_type IS NULL THEN RETURN; END IF;
  IF v_type = 'intern' THEN
    IF EXISTS (SELECT 1 FROM public.companies c WHERE c.id = _company AND c.ikke_kontakt) THEN
      RETURN QUERY SELECT 'ikke_kontakt'::text, NULL::text, NULL::text, NULL::uuid; RETURN;
    END IF;
    SELECT l.name, a.status::text AS st INTO r FROM public.contact_list_assignments a
      JOIN public.contact_lists l ON l.id = a.contact_list_id
     WHERE a.company_id IN (SELECT public._samme_virksomhed(_company)) AND a.contact_list_id <> _list
       AND l.is_active AND l.liste_type = 'intern' AND public._liste_status_klasse(a.status::text) <> 'afsluttet'
     ORDER BY a.updated_at DESC LIMIT 1;
    IF FOUND THEN RETURN QUERY SELECT 'intern_liste'::text, r.name, r.st, NULL::uuid; RETURN; END IF;
    SELECT l.name, a.status::text AS st INTO r FROM public.contact_list_assignments a
      JOIN public.contact_lists l ON l.id = a.contact_list_id
     WHERE a.company_id IN (SELECT public._samme_virksomhed(_company)) AND a.contact_list_id <> _list
       AND l.is_active AND l.liste_type = 'ringeliste' AND a.overtaget_at IS NULL
       AND public._liste_status_klasse(a.status::text) = 'dialog'
     ORDER BY a.updated_at DESC LIMIT 1;
    IF FOUND THEN RETURN QUERY SELECT 'dialog_ringeliste'::text, r.name, r.st, NULL::uuid; RETURN; END IF;
  ELSE
    SELECT l.id, l.name, a.status::text AS st INTO r FROM public.contact_list_assignments a
      JOIN public.contact_lists l ON l.id = a.contact_list_id
     WHERE a.company_id IN (SELECT public._samme_virksomhed(_company)) AND a.contact_list_id <> _list
       AND l.is_active AND l.liste_type = 'intern' AND public._liste_status_klasse(a.status::text) <> 'afsluttet'
     ORDER BY a.updated_at DESC LIMIT 1;
    IF FOUND THEN RETURN QUERY SELECT 'pause'::text, r.name, r.st, r.id; RETURN; END IF;
    SELECT l.name, a.status::text AS st INTO r FROM public.contact_list_assignments a
      JOIN public.contact_lists l ON l.id = a.contact_list_id
     WHERE a.company_id IN (SELECT public._samme_virksomhed(_company)) AND a.contact_list_id <> _list
       AND l.is_active AND l.liste_type = 'ringeliste' AND a.overtaget_at IS NULL
       AND public._liste_status_klasse(a.status::text) <> 'afsluttet'
     ORDER BY a.updated_at DESC LIMIT 1;
    IF FOUND THEN RETURN QUERY SELECT 'ringeliste'::text, r.name, r.st, NULL::uuid; RETURN; END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public._cla_foer_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k record; v_key text;
BEGIN
  -- Ligger rækken allerede på listen (ON CONFLICT DO NOTHING/upsert), sker der intet.
  IF EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id = NEW.contact_list_id AND a.company_id = NEW.company_id) THEN RETURN NEW; END IF;
  IF NEW.overtag_dialog AND auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Kun admin kan overtage et emne, der er i dialog på en ringeliste' USING ERRCODE = '42501';
  END IF;
  NEW.overtaget_at := NULL; NEW.overtaget_af_liste_id := NULL;
  SELECT coalesce(nullif(btrim(c.cvr), '') || '|' || c.zip, c.id::text) INTO v_key FROM public.companies c WHERE c.id = NEW.company_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('cla:' || coalesce(v_key, NEW.company_id::text), 0));
  IF EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id = NEW.contact_list_id AND a.company_id = NEW.company_id) THEN RETURN NEW; END IF;
  FOR k IN SELECT * FROM public._liste_konflikt(NEW.contact_list_id, NEW.company_id) LOOP
    IF k.aarsag = 'pause' THEN
      NEW.overtaget_at := now(); NEW.overtaget_af_liste_id := k.pause_liste;
    ELSIF k.aarsag = 'dialog_ringeliste' AND NEW.overtag_dialog THEN
      NULL;
    ELSE
      RAISE EXCEPTION '%', CASE k.aarsag
        WHEN 'ikke_kontakt' THEN 'Virksomheden ønsker ikke kontakt'
        WHEN 'intern_liste' THEN 'Virksomheden står allerede på den egne liste "' || k.liste_navn || '"'
        WHEN 'dialog_ringeliste' THEN 'Virksomheden er i dialog på ringelisten "' || k.liste_navn || '" (' || k.status || ')'
        ELSE 'Virksomheden står allerede på ringelisten "' || k.liste_navn || '"' END
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public._cla_efter_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = NEW.contact_list_id AND l.liste_type = 'intern') THEN
    UPDATE public.contact_list_assignments a
       SET overtaget_at = now(), overtaget_af_liste_id = NEW.contact_list_id
      FROM public.contact_lists l
     WHERE l.id = a.contact_list_id AND l.liste_type = 'ringeliste' AND a.overtaget_at IS NULL
       AND a.company_id IN (SELECT public._samme_virksomhed(NEW.company_id));
  END IF;
  RETURN NULL;
END $$;

-- Pause-felterne styres af databasen; pause/frigivelse må ikke flytte updated_at.
CREATE OR REPLACE FUNCTION public._cla_overtag_vagt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF (NEW.overtaget_at, NEW.overtaget_af_liste_id, NEW.overtag_dialog) IS DISTINCT FROM (OLD.overtaget_at, OLD.overtaget_af_liste_id, OLD.overtag_dialog) THEN
    IF pg_trigger_depth() <= 1 AND auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
      RAISE EXCEPTION 'Kun admin kan ændre en overtagelse' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = OLD.status THEN NEW.updated_at := OLD.updated_at; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public._cla_foer_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Intern række uden resultat: frigiv de ringeliste-rækker, netop denne liste overtog.
  IF public._liste_status_klasse(OLD.status::text) = 'aaben'
     AND EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = OLD.contact_list_id AND l.liste_type = 'intern') THEN
    UPDATE public.contact_list_assignments a SET overtaget_at = NULL, overtaget_af_liste_id = NULL
     WHERE a.overtaget_af_liste_id = OLD.contact_list_id
       AND a.company_id IN (SELECT public._samme_virksomhed(OLD.company_id));
  END IF;
  RETURN OLD;
END $$;

-- Sletning af hele listen: frigiv først (mens rækkerne findes), nulstil derefter henvisningen.
CREATE OR REPLACE FUNCTION public._liste_foer_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.liste_type = 'intern' THEN
    UPDATE public.contact_list_assignments r SET overtaget_at = NULL, overtaget_af_liste_id = NULL
     WHERE r.overtaget_af_liste_id = OLD.id
       AND EXISTS (SELECT 1 FROM public.contact_list_assignments i
                    WHERE i.contact_list_id = OLD.id AND public._liste_status_klasse(i.status::text) = 'aaben'
                      AND r.company_id IN (SELECT public._samme_virksomhed(i.company_id)));
  END IF;
  UPDATE public.contact_list_assignments SET overtaget_af_liste_id = NULL WHERE overtaget_af_liste_id = OLD.id;
  RETURN OLD;
END $$;

REVOKE EXECUTE ON FUNCTION public._liste_status_klasse(text), public._samme_virksomhed(uuid), public._liste_konflikt(uuid, uuid),
  public._cla_foer_insert(), public._cla_efter_insert(), public._cla_overtag_vagt(), public._cla_foer_delete(), public._liste_foer_delete()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_cla_en_aktiv_liste ON public.contact_list_assignments;
CREATE TRIGGER trg_cla_en_aktiv_liste BEFORE INSERT ON public.contact_list_assignments FOR EACH ROW EXECUTE FUNCTION public._cla_foer_insert();
DROP TRIGGER IF EXISTS trg_cla_overtag ON public.contact_list_assignments;
CREATE TRIGGER trg_cla_overtag AFTER INSERT ON public.contact_list_assignments FOR EACH ROW EXECUTE FUNCTION public._cla_efter_insert();
-- Navnet sorterer efter trg_cla_updated, så updated_at kan bevares.
DROP TRIGGER IF EXISTS trg_cla_zz_overtag_vagt ON public.contact_list_assignments;
CREATE TRIGGER trg_cla_zz_overtag_vagt BEFORE UPDATE ON public.contact_list_assignments FOR EACH ROW EXECUTE FUNCTION public._cla_overtag_vagt();
DROP TRIGGER IF EXISTS trg_cla_frigiv ON public.contact_list_assignments;
CREATE TRIGGER trg_cla_frigiv BEFORE DELETE ON public.contact_list_assignments FOR EACH ROW EXECUTE FUNCTION public._cla_foer_delete();
DROP TRIGGER IF EXISTS trg_liste_frigiv ON public.contact_lists;
CREATE TRIGGER trg_liste_frigiv BEFORE DELETE ON public.contact_lists FOR EACH ROW EXECUTE FUNCTION public._liste_foer_delete();

-- Bureauet ser aldrig rækker på pause
ALTER POLICY "Ringer ser listens rækker" ON public.contact_list_assignments
  USING (overtaget_at IS NULL AND public.tm_er_ringer(contact_list_id));


CREATE OR REPLACE FUNCTION public.tm_virksomheder(_list uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.tm_er_ringer(_list) OR public.is_admin(auth.uid())) THEN
    RAISE EXCEPTION 'Ingen adgang til listen' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'liste', (SELECT jsonb_build_object('id', l.id, 'navn', l.name, 'manus', coalesce(l.purpose, l.description),
       'moede_saelger', (SELECT p.full_name FROM public.profiles p WHERE p.id = l.moede_saelger_user_id),
       'moede_modtager', l.moede_modtager) FROM public.contact_lists l WHERE l.id = _list),
    'virksomheder', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'assignment_id', a.id, 'status', a.status, 'status_aarsag', a.status_aarsag, 'antal_forsoeg', a.antal_forsoeg, 'next_followup_date', a.next_followup_date,
      'tilfoejet_af_ringer', a.tilfoejet_af_ringer, 'tilfoejet_agent_code', a.tilfoejet_agent_code, 'tilfoejet_at', a.created_at,
      'company_id', c.id, 'navn', c.name, 'cvr', c.cvr, 'adresse', c.address, 'postnr', c.zip, 'by', c.city,
      'telefon', c.phone, 'email', c.email, 'hjemmeside', c.website, 'branche', coalesce(c.main_branch_text, c.industry), 'ansatte', c.employees,
      'moede_saelger', (SELECT p.full_name FROM public.profiles p WHERE p.id = public.tm_moede_saelger(_list, c.id)),
      'kontakter', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'navn', k.name, 'titel', k.title, 'telefon', k.phone, 'email', k.email) ORDER BY k.is_primary DESC NULLS LAST, k.name), '[]'::jsonb) FROM public.contacts k WHERE k.company_id = c.id),
      'opkald', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'at', o.created_at, 'agent_code', o.agent_code, 'udfald', o.udfald, 'aarsag', o.aarsag, 'note', o.note, 'ring_igen_at', o.ring_igen_at, 'moede_at', o.moede_at, 'bruger', (SELECT p.full_name FROM public.profiles p WHERE p.id = o.user_id)) ORDER BY o.created_at DESC, o.id DESC), '[]'::jsonb) FROM public.kontaktliste_opkald o WHERE o.contact_list_id = _list AND o.company_id = c.id)
    ) ORDER BY a.tilfoejet_af_ringer DESC, a.created_at DESC), '[]'::jsonb)
    FROM public.contact_list_assignments a JOIN public.companies c ON c.id = a.company_id
    WHERE a.contact_list_id = _list AND NOT c.ikke_kontakt AND a.overtaget_at IS NULL));
END $function$;

CREATE OR REPLACE FUNCTION public.tm_seneste_aktivitet(_list uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_tm boolean := public.er_telemarketing();
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Ikke logget ind' USING ERRCODE = '42501'; END IF;
  IF v_tm AND NOT public.tm_er_ringer(_list) THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    SELECT jsonb_object_agg(x.company_id, jsonb_build_object('agent_code', (SELECT o.agent_code FROM public.kontaktliste_opkald o WHERE o.contact_list_id=_list AND o.company_id=x.company_id AND o.udfald<>'note' ORDER BY o.created_at DESC,o.id DESC LIMIT 1), 'at', x.udfoert_at, 'bruger', x.bruger, 'type', x.activity_type,
      'note', CASE WHEN NOT v_tm OR x.activity_type IN ('opkald','telefonopkald','ikke_truffet','møde','teams_møde','opfølgning_aftalt') THEN x.note END))
    FROM (
      SELECT DISTINCT ON (a.company_id) a.company_id, a.udfoert_at, p.full_name AS bruger, a.note, a.activity_type
      FROM public.contact_list_assignments cla
      JOIN public.activities a ON a.company_id = cla.company_id
      LEFT JOIN public.profiles p ON p.id = a.created_by
      WHERE cla.contact_list_id = _list AND (cla.overtaget_at IS NULL OR NOT v_tm)
      ORDER BY a.company_id, a.udfoert_at DESC, a.created_at DESC
    ) x), '{}'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.tm_saelger_overblik(_list uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF auth.uid() IS NULL OR (public.er_telemarketing() AND NOT public.tm_er_ringer(_list)) OR (NOT public.er_telemarketing() AND NOT (public.tm_er_ringer(_list) OR public.is_admin(auth.uid()))) THEN
 RAISE EXCEPTION 'Ingen adgang til listen' USING ERRCODE='42501'; END IF;
 RETURN coalesce((SELECT jsonb_object_agg(c.id,jsonb_build_object(
 'seneste_saelger',(SELECT jsonb_build_object('at',e.at,'type',e.type,'bruger',e.bruger) FROM public._tm_company_events(c.id) e
 WHERE e.user_id IS NOT NULL AND e.type IN ('besøg','møde','teams_møde','tilbud_sendt','konkurrentaftale') AND e.at<=now()
 AND NOT EXISTS(SELECT 1 FROM public.user_roles ur WHERE ur.user_id=e.user_id AND ur.role='telemarketing') ORDER BY e.at DESC,e.id DESC LIMIT 1),
 'aftaler',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',ca.id,'konkurrent',co.name,'udloeb',ca.contract_expires_at,'note',ca.notes) ORDER BY ca.created_at DESC),'[]'::jsonb)
 FROM public.competitor_assignments ca JOIN public.competitors co ON co.id=ca.competitor_id WHERE ca.company_id=c.id AND ca.afsluttet_dato IS NULL)
 )) FROM public.contact_list_assignments cla JOIN public.companies c ON c.id=cla.company_id WHERE cla.contact_list_id=_list AND NOT c.ikke_kontakt AND (cla.overtaget_at IS NULL OR NOT public.er_telemarketing())),'{}'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.tm_virksomhed_historik(_list uuid, _company uuid, _offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF auth.uid() IS NULL OR (public.er_telemarketing() AND NOT public.tm_er_ringer(_list)) OR (NOT public.er_telemarketing() AND NOT (public.tm_er_ringer(_list) OR public.is_admin(auth.uid())))
 OR NOT EXISTS(SELECT 1 FROM public.contact_list_assignments cla JOIN public.companies c ON c.id=cla.company_id WHERE cla.contact_list_id=_list AND cla.company_id=_company AND NOT c.ikke_kontakt AND (cla.overtaget_at IS NULL OR NOT public.er_telemarketing())) THEN
 RAISE EXCEPTION 'Ingen adgang til virksomheden på listen' USING ERRCODE='42501'; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('agent_code',(SELECT o.agent_code FROM public.kontaktliste_opkald o WHERE 'a:'||o.activity_id=e.id LIMIT 1),'id',e.id,'at',e.at,'type',e.type,'bruger',e.bruger,'note',e.note,'denne_liste',coalesce(e.list_id=_list,false),'kilde',e.kilde,'udfald',e.udfald,'aarsag',e.aarsag,'ring_igen_at',e.ring_igen_at,'moede_at',e.moede_at) ORDER BY e.at DESC,e.id DESC)
 FROM (SELECT * FROM public._tm_company_events(_company) ORDER BY at DESC,id DESC LIMIT 50 OFFSET greatest(0,_offset)) e),'[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.tm_gem_kontakt(_list uuid, _company uuid, _id uuid, _navn text, _titel text, _telefon text, _email text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v uuid;
BEGIN
  IF NOT public.tm_er_ringer(_list) THEN RAISE EXCEPTION 'Ingen adgang til listen' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contact_list_assignments WHERE contact_list_id = _list AND company_id = _company AND overtaget_at IS NULL) THEN
    RAISE EXCEPTION 'Virksomheden er ikke på listen' USING ERRCODE = '42501'; END IF;
  IF coalesce(trim(_navn),'') = '' THEN RAISE EXCEPTION 'Navn mangler'; END IF;
  IF _id IS NULL THEN
    INSERT INTO public.contacts (company_id, name, title, phone, email, kilde) VALUES (_company, trim(_navn), _titel, _telefon, _email, 'telemarketing') RETURNING id INTO v;
  ELSE
    UPDATE public.contacts SET
      name = trim(_navn),
      title = coalesce(nullif(title, ''), _titel),
      phone = coalesce(nullif(phone, ''), _telefon),
      email = coalesce(nullif(email, ''), _email)
    WHERE id = _id AND company_id = _company RETURNING id INTO v;
    IF v IS NULL THEN RAISE EXCEPTION 'Kontaktperson findes ikke'; END IF;
  END IF;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.tm_tilfoej_emne(_user uuid, _list uuid, _row jsonb, _agent_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v record; cid uuid; saelger uuid; n int;
BEGIN
  IF NOT public._kundetjek_adgang(_user, _list) THEN RAISE EXCEPTION 'Ingen adgang' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contact_lists WHERE id = _list AND is_active) THEN RAISE EXCEPTION 'Listen er ikke aktiv'; END IF;
  IF _agent_code IS NOT NULL AND _agent_code !~ '^[A-H]$' THEN RAISE EXCEPTION 'Ugyldig agentkode'; END IF;
  IF COALESCE(_row->>'cvr','') !~ '^\d{8}$' OR COALESCE(_row->>'name','') = '' THEN RAISE EXCEPTION 'Ugyldige data'; END IF;
  SELECT * INTO v FROM public._kundetjek_vurder(jsonb_build_array(_row)) LIMIT 1;
  IF v.status <> 'ikke_kunde' THEN RAISE EXCEPTION 'Virksomheden kan ikke tilføjes (%)', v.status; END IF;
  SELECT a.assigned_to INTO saelger FROM public.contact_list_assignments a
   WHERE a.contact_list_id = _list AND a.assigned_to IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1;
  IF v.company_id IS NOT NULL AND v.er_nyt_emne AND v.sikker THEN
    cid := v.company_id;
  ELSE
    INSERT INTO public.companies(cvr, name, address, zip, city, municipality, phone, email, website, industry, main_branch_text, employees,
      customer_type, sources, source_created_by, source_updated_at, assigned_to)
    VALUES (_row->>'cvr', _row->>'name', _row->>'address', _row->>'zip', _row->>'city', _row->>'municipality', _row->>'phone',
      _row->>'email', _row->>'website', _row->>'industry', _row->>'industry', NULLIF(_row->>'employees','')::int,
      'nyt_emne', ARRAY['cvr'], _user, now(), saelger)
    RETURNING id INTO cid;
  END IF;
  INSERT INTO public.contact_list_assignments(contact_list_id, company_id, assigned_to, status, tilfoejet_af_ringer, tilfoejet_agent_code)
  VALUES (_list, cid, saelger, 'ny', true, _agent_code)
  ON CONFLICT (contact_list_id, company_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'Ligger allerede på listen'; END IF;
  -- Står emnet på en egen liste, ville rækken straks være på pause: afvis i stedet.
  IF EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id = _list AND a.company_id = cid AND a.overtaget_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Virksomheden kan ikke tilføjes (saelger_arbejder)';
  END IF;
  RETURN jsonb_build_object('ok', true, 'navn', _row->>'name', '_cid', cid);
END $function$;

CREATE OR REPLACE FUNCTION public.registrer_udfald(_agent_code text, _list uuid, _company uuid, _udfald text, _aarsag text DEFAULT NULL::text, _note text DEFAULT NULL::text, _ring_igen_at timestamp with time zone DEFAULT NULL::timestamp with time zone, _moede_at timestamp with time zone DEFAULT NULL::timestamp with time zone, _contact_id uuid DEFAULT NULL::uuid, _kontakt_titel text DEFAULT NULL::text, _kontakt_telefon text DEFAULT NULL::text, _kontakt_email text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE a record; v_saelger uuid; v_act uuid; v_status public.assignment_status; v_navn text; v_kontakt text; v_id uuid; v_tid text;
  v_rolle text; v_forsoeg int; v_ingen int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Ikke logget ind' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM public.contact_list_assignments WHERE contact_list_id = _list AND company_id = _company LIMIT 1;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Virksomheden er ikke på listen' USING ERRCODE = '42501'; END IF;
  IF a.overtaget_at IS NOT NULL THEN RAISE EXCEPTION 'Emnet er overtaget af en egen liste' USING ERRCODE = '42501'; END IF;
  IF public.er_telemarketing() THEN
    IF NOT public.tm_er_ringer(_list) THEN RAISE EXCEPTION 'Ingen adgang til listen' USING ERRCODE = '42501'; END IF;
    v_rolle := 'telemarketing';
  ELSIF public.is_admin(auth.uid()) THEN v_rolle := 'admin';
  ELSIF a.assigned_to = auth.uid() THEN v_rolle := 'saelger';
  ELSE RAISE EXCEPTION 'Ingen adgang til virksomheden på listen' USING ERRCODE = '42501';
  END IF;

  IF _agent_code IS NOT NULL AND _agent_code NOT IN ('A','B','C','D','E','F','G','H') THEN RAISE EXCEPTION 'Agent skal være A–H'; END IF;
  IF v_rolle = 'telemarketing' AND _agent_code IS NULL THEN RAISE EXCEPTION 'Vælg agent A–H, før du gemmer'; END IF;
  -- Fri note: ændrer ikke status og tæller ikke som opkald
  IF _udfald = 'note' THEN
    IF coalesce(trim(_note),'') = '' THEN RAISE EXCEPTION 'Skriv en note'; END IF;
    INSERT INTO public.kontaktliste_opkald (contact_list_id, company_id, user_id, rolle, udfald, note, agent_code)
    VALUES (_list, _company, auth.uid(), v_rolle, 'note', trim(_note), _agent_code) RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'status', a.status, 'saelger', NULL);
  END IF;

  IF _udfald = 'ring_igen' AND _ring_igen_at IS NULL THEN RAISE EXCEPTION 'Vælg dato/tid for ring igen'; END IF;
  IF _udfald = 'ikke_interesseret' AND coalesce(_aarsag,'') NOT IN ('har_leverandoer','ingen_kaffe','for_lille','andet') THEN RAISE EXCEPTION 'Vælg årsag'; END IF;
  IF _udfald = 'ikke_interesseret' AND _aarsag = 'andet' AND coalesce(trim(_note),'') = '' THEN RAISE EXCEPTION 'Skriv en note ved årsagen "Andet"'; END IF;
  IF _udfald = 'moede_booket' THEN
    IF _moede_at IS NULL OR _contact_id IS NULL OR coalesce(trim(_note),'') = '' THEN
      RAISE EXCEPTION 'Møde kræver dato, tid, kontaktperson og note'; END IF;
    SELECT name INTO v_kontakt FROM public.contacts WHERE id = _contact_id AND company_id = _company;
    IF v_kontakt IS NULL THEN RAISE EXCEPTION 'Kontaktperson findes ikke på virksomheden'; END IF;
    -- Bookingens kontaktoplysninger udfylder kun tomme felter
    UPDATE public.contacts SET
      title = coalesce(nullif(title, ''), nullif(trim(_kontakt_titel), '')),
      phone = coalesce(nullif(phone, ''), nullif(trim(_kontakt_telefon), '')),
      email = coalesce(nullif(email, ''), nullif(trim(_kontakt_email), ''))
    WHERE id = _contact_id;
    v_saelger := public.tm_moede_saelger(_list, _company);
    IF v_saelger IS NULL AND v_rolle <> 'telemarketing' THEN v_saelger := auth.uid(); END IF;
    IF v_saelger IS NULL THEN RAISE EXCEPTION 'Der er ingen sælger til mødet – admin skal vælge en reservesælger på listen'; END IF;
    SELECT name INTO v_navn FROM public.companies WHERE id = _company;
    v_tid := to_char(_moede_at AT TIME ZONE 'Europe/Copenhagen', 'DD-MM-YYYY "kl." HH24:MI');
    INSERT INTO public.activities (company_id, created_by, activity_type, note, next_action, next_followup_date, contact_list_assignment_id, afdeling_nr, udfoert_at)
    VALUES (_company, auth.uid(), 'opfølgning_aftalt',
      'Møde booket af ' || CASE v_rolle WHEN 'telemarketing' THEN 'telemarketing' ELSE 'sælger' END || ' ' || v_tid || ' med ' || v_kontakt || CASE WHEN _agent_code IS NOT NULL THEN ' · Agent ' || _agent_code ELSE '' END || E'\n' || _note,
      'Møde ' || v_tid, (_moede_at AT TIME ZONE 'Europe/Copenhagen')::date, a.id,
      (SELECT afdeling_nr FROM public.companies WHERE id = _company), now())
    RETURNING id INTO v_act;
    IF v_saelger <> auth.uid() THEN
      INSERT INTO public.notifications (recipient_id, sender_id, company_id, activity_id, message, notification_type)
      VALUES (v_saelger, auth.uid(), _company, v_act, 'Nyt møde booket hos ' || v_navn || ' ' || v_tid || ' med ' || v_kontakt, 'moede_booket');
    END IF;
  END IF;
  IF _udfald = 'oensker_ikke_kontakt' THEN
    UPDATE public.companies SET ikke_kontakt = true, ikke_kontakt_at = now(), ikke_kontakt_af = auth.uid() WHERE id = _company;
  END IF;

  INSERT INTO public.kontaktliste_opkald (contact_list_id, company_id, user_id, rolle, udfald, aarsag, note, ring_igen_at, moede_at, moede_contact_id, moede_saelger_user_id, activity_id, agent_code)
  VALUES (_list, _company, auth.uid(), v_rolle, _udfald, CASE WHEN _udfald = 'ikke_interesseret' THEN _aarsag END, nullif(trim(_note),''), _ring_igen_at, _moede_at, _contact_id, v_saelger, v_act, _agent_code)
  RETURNING id INTO v_id;

  v_forsoeg := (SELECT count(*) FROM public.kontaktliste_opkald WHERE contact_list_id = _list AND company_id = _company AND udfald = 'ingen_svar');
  v_ingen := (SELECT count(*) FROM public.kontaktliste_opkald o WHERE o.contact_list_id = _list AND o.company_id = _company AND o.udfald = 'ingen_svar'
    AND o.created_at > coalesce((SELECT max(created_at) FROM public.kontaktliste_opkald x WHERE x.contact_list_id = _list AND x.company_id = _company AND x.udfald NOT IN ('ingen_svar','note')), '-infinity'));
  v_status := CASE _udfald
    WHEN 'ingen_svar' THEN CASE WHEN v_ingen >= 3 THEN 'ikke_opnaaet' ELSE 'forsoegt' END
    WHEN 'ring_igen' THEN 'ring_igen' WHEN 'forkert_nummer' THEN 'forkert_nummer'
    WHEN 'ikke_interesseret' THEN 'ikke_interesseret' WHEN 'oensker_ikke_kontakt' THEN 'oensker_ikke_kontakt'
    WHEN 'tilbud_oensket' THEN 'tilbud_oensket' WHEN 'moede_booket' THEN 'møde_booket'
    WHEN 'ikke_opnaaet' THEN 'ikke_opnaaet' END;
  IF v_status IS NULL THEN RAISE EXCEPTION 'Ukendt udfald'; END IF;
  UPDATE public.contact_list_assignments SET status = v_status, updated_at = now(), antal_forsoeg = v_forsoeg,
    status_aarsag = CASE WHEN _udfald = 'ikke_interesseret' THEN _aarsag END,
    next_followup_date = CASE WHEN _udfald = 'ring_igen' THEN (_ring_igen_at AT TIME ZONE 'Europe/Copenhagen')::date
                              WHEN _udfald = 'moede_booket' THEN (_moede_at AT TIME ZONE 'Europe/Copenhagen')::date ELSE next_followup_date END
  WHERE id = a.id;
  RETURN jsonb_build_object('id', v_id, 'status', v_status, 'saelger', (SELECT full_name FROM public.profiles WHERE id = v_saelger));
END $function$;

CREATE OR REPLACE FUNCTION public._kundetjek_firmaer(_ids uuid[])
 RETURNS TABLE(company_id uuid, status text, saelger_navn text, liste_navn text, liste_ids uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH c AS (SELECT * FROM public.companies WHERE id = ANY(_ids)),
  b AS (
    SELECT c.id, c.zip, c.assigned_to, c.ikke_kontakt, c.customer_type,
      c.customer_type IN ('aktiv_kunde','sovende_kunde','servicekunde','tidligere_kunde') AS er_kunde,
      (SELECT o.assigned_to FROM public.sales_opportunities o
        WHERE o.company_id = c.id AND COALESCE(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt')
        ORDER BY o.updated_at DESC NULLS LAST LIMIT 1) AS opp_ejer,
      EXISTS (SELECT 1 FROM public.sales_opportunities o
        WHERE o.company_id = c.id AND COALESCE(o.status_v2::text, o.status::text) NOT IN ('vundet','tabt')) AS har_opp,
      (SELECT a.created_by FROM public.activities a
        WHERE a.company_id = c.id AND a.udfoert_at > now() - interval '90 days'
          AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = a.created_by AND r.role = 'telemarketing')
        ORDER BY a.udfoert_at DESC LIMIT 1) AS akt_ejer,
      EXISTS (SELECT 1 FROM public.activities a
        WHERE a.company_id = c.id AND a.udfoert_at > now() - interval '90 days'
          AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = a.created_by AND r.role = 'telemarketing')) AS har_akt,
      (SELECT array_agg(l.id ORDER BY l.created_at DESC) FROM public.contact_list_assignments x
        JOIN public.contact_lists l ON l.id = x.contact_list_id AND l.is_active AND l.liste_type = 'ringeliste'
        WHERE x.company_id = c.id AND x.overtaget_at IS NULL) AS lister,
      -- Egen liste (åben/i dialog) eller ringeliste-række på pause: en sælger arbejder med emnet
      EXISTS (SELECT 1 FROM public.contact_list_assignments x JOIN public.contact_lists l ON l.id = x.contact_list_id
        WHERE x.company_id IN (SELECT public._samme_virksomhed(c.id))
          AND ((l.liste_type = 'intern' AND l.is_active AND public._liste_status_klasse(x.status::text) <> 'afsluttet')
            OR (l.liste_type = 'ringeliste' AND x.overtaget_at IS NOT NULL))) AS har_intern,
      (SELECT x.assigned_to FROM public.contact_list_assignments x JOIN public.contact_lists l ON l.id = x.contact_list_id AND l.liste_type = 'intern'
        WHERE x.company_id IN (SELECT public._samme_virksomhed(c.id)) AND x.assigned_to IS NOT NULL
        ORDER BY (l.is_active AND public._liste_status_klasse(x.status::text) <> 'afsluttet') DESC, x.updated_at DESC LIMIT 1) AS intern_saelger
    FROM c
  ),
  s AS (
    SELECT b.*,
      CASE WHEN b.ikke_kontakt THEN 'ikke_kontakt'
           WHEN b.er_kunde THEN 'kunde'
           WHEN b.customer_type = 'nyt_emne' AND (b.har_opp OR b.har_akt OR b.har_intern) THEN 'saelger_arbejder'
           WHEN b.customer_type = 'nyt_emne' AND b.lister IS NOT NULL THEN 'paa_ringeliste'
           ELSE 'ikke_kunde' END AS st
    FROM b
  )
  SELECT s.id, s.st,
    CASE WHEN s.st IN ('kunde','saelger_arbejder') THEN (
      SELECT p.full_name FROM public.profiles p WHERE p.id = COALESCE(
        CASE WHEN s.st = 'saelger_arbejder' THEN COALESCE(CASE WHEN s.har_intern THEN s.intern_saelger END, s.opp_ejer, s.akt_ejer) END,
        s.assigned_to,
        (SELECT d.saelger_user_id FROM public._distrikt_saelger(s.zip) d LIMIT 1)))
    END,
    CASE WHEN s.st = 'paa_ringeliste' THEN (SELECT l.name FROM public.contact_lists l WHERE l.id = s.lister[1]) END,
    CASE WHEN s.customer_type = 'nyt_emne' THEN COALESCE(s.lister, '{}') ELSE '{}' END
  FROM s
$function$;


DROP FUNCTION IF EXISTS public.interne_emner_overlap(uuid);
CREATE FUNCTION public.interne_emner_overlap(_list uuid)
RETURNS TABLE(company_id uuid, liste_navn text, status text, paa_pause boolean)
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
    SELECT a2.company_id, l2.name, a2.status::text AS status, a2.updated_at, c2.cvr, c2.zip, (a2.overtaget_at IS NOT NULL) AS pause
    FROM public.contact_list_assignments a2
    JOIN public.contact_lists l2 ON l2.id = a2.contact_list_id
    JOIN public.companies c2 ON c2.id = a2.company_id
    WHERE a2.contact_list_id <> _list AND l2.is_active AND l2.liste_type = 'ringeliste'
  ), hits AS (
    SELECT e.company_id, x.name, x.status, x.updated_at, x.pause
    FROM egne e JOIN andre x ON x.company_id = e.company_id
    UNION ALL
    SELECT e.company_id, x.name, x.status, x.updated_at, x.pause
    FROM egne e JOIN andre x ON x.cvr = e.cvr AND x.zip = e.zip
    WHERE nullif(btrim(e.cvr), '') IS NOT NULL AND x.company_id <> e.company_id
  )
  SELECT DISTINCT ON (h.company_id) h.company_id, h.name, h.status, h.pause
  FROM hits h
  ORDER BY h.company_id, h.pause DESC, h.updated_at DESC;
END $$;
REVOKE EXECUTE ON FUNCTION public.interne_emner_overlap(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.interne_emner_overlap(uuid) TO authenticated;

-- Konflikttjek før virksomheder tilføjes til en liste. 'pause' = tilføjes, men på pause.
CREATE OR REPLACE FUNCTION public.liste_konflikter(_list uuid, _company_ids uuid[])
RETURNS TABLE(company_id uuid, aarsag text, liste_navn text, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (public.er_telemarketing() OR NOT public.er_crm_bruger()) THEN
    RAISE EXCEPTION 'Ingen adgang' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT i.id, k.aarsag, k.liste_navn, k.status
  FROM (SELECT DISTINCT unnest(_company_ids) AS id) i
  CROSS JOIN LATERAL public._liste_konflikt(_list, i.id) k
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_list_assignments a WHERE a.contact_list_id = _list AND a.company_id = i.id);
END $$;
REVOKE EXECUTE ON FUNCTION public.liste_konflikter(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.liste_konflikter(uuid, uuid[]) TO authenticated, service_role;

-- Eksisterende data: emnerne på "SalesBot-emner" overtager deres ringeliste-rækker.
UPDATE public.contact_list_assignments a
   SET overtaget_at = now(),
       overtaget_af_liste_id = (SELECT l.id FROM public.contact_lists l WHERE l.name = 'SalesBot-emner' AND l.liste_type = 'intern' ORDER BY l.created_at LIMIT 1)
 WHERE a.overtaget_at IS NULL
   AND EXISTS (SELECT 1 FROM public.contact_lists l WHERE l.id = a.contact_list_id AND l.liste_type = 'ringeliste')
   AND EXISTS (SELECT 1 FROM public.contact_list_assignments s JOIN public.contact_lists sl ON sl.id = s.contact_list_id
                WHERE sl.name = 'SalesBot-emner' AND sl.liste_type = 'intern'
                  AND a.company_id IN (SELECT public._samme_virksomhed(s.company_id)));

