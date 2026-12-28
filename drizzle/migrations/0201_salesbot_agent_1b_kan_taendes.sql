-- Agent 1B (nyheder og signaler) er bygget og skal kunne tændes. Agent 4 er ikke bygget; 1A har ingen afbryder.
ALTER TABLE public.salesbot_agenter
  DROP CONSTRAINT salesbot_agenter_kun_byggede,
  ADD CONSTRAINT salesbot_agenter_kun_byggede CHECK (NOT aktiv OR kode IN ('1B','2','3'));