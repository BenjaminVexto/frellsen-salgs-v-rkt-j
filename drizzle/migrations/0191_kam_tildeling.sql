CREATE TABLE public.kam_tildeling (
  niveau text NOT NULL CHECK (niveau IN ('kp1', 'kp2', 'cvr', 'konto')),
  noegle text NOT NULL CHECK (btrim(noegle) <> ''),
  kam_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  opdateret_af uuid,
  opdateret_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (niveau, noegle)
);
COMMENT ON TABLE public.kam_tildeling IS 'KAM som mærke i CRM: pr. Visma-prisgruppe (kp1/kp2) uden række i agreements, pr. CVR (cvr_norm) eller pr. konto uden CVR. Ændrer aldrig tildelt sælger, udløbslister eller provision. Ikke det samme som kam_aftale (Salgskort).';
CREATE INDEX kam_tildeling_bruger_idx ON public.kam_tildeling (kam_user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.kam_tildeling TO authenticated;
GRANT ALL ON public.kam_tildeling TO service_role;
ALTER TABLE public.kam_tildeling ENABLE ROW LEVEL SECURITY;

CREATE POLICY kam_tildeling_laes ON public.kam_tildeling FOR SELECT TO authenticated
  USING ((SELECT public.er_crm_bruger()));
CREATE POLICY kam_tildeling_skriv ON public.kam_tildeling FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY tm_spaerret ON public.kam_tildeling AS RESTRICTIVE FOR ALL
  USING (NOT (SELECT public.er_telemarketing()))
  WITH CHECK (NOT (SELECT public.er_telemarketing()));

-- Konti pr. par af Visma-prisgrupper (KP1, KP2) med gruppernes navne. Afløste konti tælles ikke.
CREATE OR REPLACE FUNCTION public.prisgruppe_konti()
RETURNS TABLE(k1 text, k2 text, navn1 text, navn2 text, konti bigint, aktive bigint)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $fn$
  SELECT x.k1, x.k2, max(x.s1), max(x.s2), count(*), count(*) FILTER (WHERE x.ct = 'aktiv_kunde')
  FROM (
    SELECT substring(c.customer_segment_1 from '^\s*(\d+)') AS k1,
           substring(c.customer_segment_2 from '^\s*(\d+)') AS k2,
           c.customer_segment_1 AS s1, c.customer_segment_2 AS s2, c.customer_type::text AS ct
    FROM public.companies c
    WHERE c.afloest_af_company_id IS NULL
  ) x
  WHERE x.k1 IS NOT NULL OR x.k2 IS NOT NULL
  GROUP BY x.k1, x.k2
$fn$;
REVOKE ALL ON FUNCTION public.prisgruppe_konti() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prisgruppe_konti() TO service_role;