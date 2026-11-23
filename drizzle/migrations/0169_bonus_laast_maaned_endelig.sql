ALTER TABLE public.bonus_laas_log DROP CONSTRAINT IF EXISTS bonus_laas_log_handling_check;
ALTER TABLE public.bonus_laas_log ADD CONSTRAINT bonus_laas_log_handling_check CHECK (handling = ANY (ARRAY['laas','laas_op','manuel_rettelse']));

CREATE OR REPLACE FUNCTION public._bonus_laas_kreditnota_maskiner(_saelger uuid, _kilde date)
RETURNS TABLE(serienr text, sats numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH l AS (SELECT * FROM bonus_laas WHERE user_id = _saelger AND maaned = _kilde AND kilde = 'beregnet'),
  m AS (
    SELECT r->>'serienr' AS serienr, (r->>'sats')::numeric AS sats, (r->>'company_id')::uuid AS company_id,
           r->>'model' AS model, r->>'kilde' AS kilde, (r->>'faktura_dato')::date AS fdato,
           row_number() OVER (PARTITION BY r->>'company_id', r->>'model' ORDER BY r->>'serienr') AS nr
    FROM l, jsonb_array_elements(l.maskiner) r
    WHERE r->>'status' = 'bonus' AND coalesce((r->>'sats')::numeric, 0) > 0 AND r->>'serienr' IS NOT NULL
  ),
  k AS (
    SELECT m.company_id, m.model, sum(-il.antal) AS kredit
    FROM (SELECT DISTINCT company_id, model, kilde, fdato FROM m) m
    JOIN locations lo ON lo.company_id = m.company_id AND lo.afdeling_nr = 11 AND lo.visma_delivery_no IS NOT NULL
    JOIN invoice_lines il ON il.visma_delivery_no = lo.visma_delivery_no AND il.afdeling_nr = 11
     AND il.varegruppe_1 = '16' AND il.antal < 0 AND il.varetekst = m.model
     AND il.varegruppe_2 = ANY (CASE WHEN m.kilde = 'leje' THEN ARRAY['80'] ELSE ARRAY['78','84'] END)
     AND il.faktura_dato >= m.fdato
     AND il.created_at > (SELECT laast_at FROM l)
    GROUP BY 1, 2
  )
  SELECT m.serienr, m.sats FROM m JOIN k ON k.company_id = m.company_id AND k.model = m.model
  WHERE m.nr <= greatest(1, ceil(k.kredit))::int;
$$;
REVOKE EXECUTE ON FUNCTION public._bonus_laas_kreditnota_maskiner(uuid, date) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._bonus_laas_saelger(_admin uuid, _saelger uuid, _maaned date, _note text DEFAULT NULL::text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET statement_timeout TO '0'
AS $function$
DECLARE
  m date := date_trunc('month', _maaned)::date;
  k date; lv record; lb record; t1 numeric; d1 numeric; b record; r1 numeric; r3 numeric; km record; tk text;
BEGIN
  IF NOT public.is_admin(_admin) THEN RAISE EXCEPTION 'Kun admin kan låse bonus'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', _admin::text, true);
  IF m >= date_trunc('month', now())::date THEN RAISE EXCEPTION 'Kun afsluttede måneder kan låses'; END IF;
  IF EXISTS (SELECT 1 FROM bonus_laas WHERE user_id = _saelger AND maaned = m) THEN RETURN; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _bl_live (maaned date, ordning_id uuid, db_grundlag numeric, db_provision_pct numeric, db_bonus numeric,
    antal_wittenborg numeric, antal_animo numeric, antal_rex numeric, maskinbonus numeric, ny_kunde_db numeric, ny_kunde_rang integer,
    ny_kunde_bonus numeric, samlet_bonus numeric, l1561 numeric, l1563 numeric) ON COMMIT DROP;
  DELETE FROM _bl_live WHERE true;
  INSERT INTO _bl_live
  SELECT bp.maaned, bp.ordning_id, bp.db_grundlag, bp.db_provision_pct, bp.db_bonus, bp.antal_wittenborg, bp.antal_animo, bp.antal_rex,
         bp.maskinbonus, bp.ny_kunde_db, bp.ny_kunde_rang, bp.ny_kunde_bonus, bp.samlet_bonus,
         CASE WHEN o.flatrate IS NOT NULL THEN bp.samlet_bonus ELSE bp.db_bonus END,
         CASE WHEN o.flatrate IS NOT NULL THEN 0 ELSE bp.samlet_bonus - bp.db_bonus END
  FROM public.bonus_pr_maaned(_saelger, (m - interval '6 months')::date, m) bp
  LEFT JOIN bonus_ordning o ON o.id = bp.ordning_id;

  -- Efterregulering af låste måneder: kun DB (sene fakturaer/kreditnotaer).
  -- Maskinbonus og ny kunde-bonus i en låst måned er endelige; eneste undtagelse er
  -- kreditnota på selve maskinens faktura (negativ regulering på låst sats, én gang pr. serienr).
  FOR k IN SELECT l.maaned FROM bonus_laas l WHERE l.user_id = _saelger AND l.kilde = 'beregnet' AND l.maaned < m AND l.maaned >= (m - interval '6 months')::date ORDER BY 1 LOOP
    SELECT x.* INTO lv FROM (SELECT 1) dd LEFT JOIN _bl_live x ON x.maaned = k;
    SELECT l.*, o.flatrate AS fast INTO lb FROM bonus_laas l LEFT JOIN bonus_ordning o ON o.id = l.ordning_id
      WHERE l.user_id = _saelger AND l.maaned = k;
    SELECT coalesce(sum(beloeb), 0) INTO t1 FROM bonus_regulering
      WHERE user_id = _saelger AND kilde_maaned = k AND type = 'efterregulering' AND loenart = 1561;
    IF lb.fast IS NOT NULL THEN
      d1 := round(coalesce(lv.samlet_bonus - lv.maskinbonus - lv.ny_kunde_bonus, 0) - (lb.samlet_bonus - lb.maskinbonus - lb.ny_kunde_bonus) - t1, 2);
    ELSE
      d1 := round(coalesce(lv.db_bonus, 0) - lb.db_bonus - t1, 2);
    END IF;
    IF round(d1) <> 0 THEN
      INSERT INTO bonus_regulering (user_id, udbetalingsmaaned, kilde_maaned, type, loenart, beloeb, tekst, oprettet_af)
      VALUES (_saelger, m, k, 'efterregulering', 1561, d1, 'Efterregulering ' || to_char(k, 'TMmonth YYYY') || ': DB (sene fakturaer)', _admin);
    END IF;
    IF lb.fast IS NULL THEN
      FOR km IN SELECT * FROM public._bonus_laas_kreditnota_maskiner(_saelger, k) LOOP
        tk := 'Efterregulering ' || to_char(k, 'TMmonth YYYY') || ': kreditnota maskine ' || km.serienr;
        IF NOT EXISTS (SELECT 1 FROM bonus_regulering WHERE user_id = _saelger AND kilde_maaned = k AND type = 'efterregulering' AND loenart = 1563 AND tekst = tk) THEN
          INSERT INTO bonus_regulering (user_id, udbetalingsmaaned, kilde_maaned, type, loenart, beloeb, tekst, oprettet_af)
          VALUES (_saelger, m, k, 'efterregulering', 1563, -km.sats, tk, _admin);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  SELECT * INTO b FROM _bl_live WHERE maaned = m;
  SELECT coalesce(sum(beloeb) FILTER (WHERE loenart = 1561), 0), coalesce(sum(beloeb) FILTER (WHERE loenart = 1563), 0)
    INTO r1, r3 FROM bonus_regulering WHERE user_id = _saelger AND udbetalingsmaaned = m;
  INSERT INTO bonus_laas (user_id, maaned, ordning_id, db_grundlag, db_provision_pct, db_bonus, antal_wittenborg, antal_animo, antal_rex,
    maskinbonus, samlet_bonus, ny_kunde_db, ny_kunde_rang, ny_kunde_bonus, regulering, loen_1561, loen_1563, maskiner, laast_note, laast_af, laast_at)
  VALUES (_saelger, m, b.ordning_id, coalesce(b.db_grundlag,0), coalesce(b.db_provision_pct,0), coalesce(b.db_bonus,0), coalesce(b.antal_wittenborg,0),
    coalesce(b.antal_animo,0), coalesce(b.antal_rex,0), coalesce(b.maskinbonus,0), coalesce(b.samlet_bonus,0), b.ny_kunde_db, b.ny_kunde_rang,
    coalesce(b.ny_kunde_bonus,0), r1 + r3, coalesce(b.l1561,0) + r1, coalesce(b.l1563,0) + r3,
    coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM public.bonus_maskin_detaljer(_saelger, m, m) d), '[]'::jsonb), _note, _admin, now());
END $function$;