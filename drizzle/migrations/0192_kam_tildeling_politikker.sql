DROP POLICY kam_tildeling_skriv ON public.kam_tildeling;
CREATE POLICY kam_tildeling_opret ON public.kam_tildeling FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY kam_tildeling_ret ON public.kam_tildeling FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
CREATE POLICY kam_tildeling_slet ON public.kam_tildeling FOR DELETE TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))));