REVOKE ALL PRIVILEGES ON TABLE public.app_state FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.app_state TO service_role;
ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;