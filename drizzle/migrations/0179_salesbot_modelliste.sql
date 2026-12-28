ALTER TABLE public.salesbot_modelpriser ADD COLUMN IF NOT EXISTS aendret_at timestamptz;
ALTER TABLE public.salesbot_indstillinger ADD COLUMN IF NOT EXISTS modeller jsonb;
ALTER TABLE public.salesbot_indstillinger ADD COLUMN IF NOT EXISTS modeller_hentet_at timestamptz;