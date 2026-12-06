CREATE TABLE public.app_state (
  id integer PRIMARY KEY,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL PRIVILEGES ON TABLE public.app_state FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.app_state TO service_role;
ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;
INSERT INTO public.app_state (id, data) VALUES (1, '{}'::jsonb);

CREATE OR REPLACE FUNCTION public.verify_legacy_api_key(candidate text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT candidate IS NOT NULL
    AND length(candidate) BETWEEN 16 AND 256
    AND EXISTS (
      SELECT 1
      FROM public.app_state AS s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.data->'users') = 'array' THEN s.data->'users' ELSE '[]'::jsonb END
      ) AS user_row
      WHERE user_row->>'apiKey' = candidate
      UNION ALL
      SELECT 1
      FROM public.app_state AS s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.data->'api_keys') = 'array' THEN s.data->'api_keys' ELSE '[]'::jsonb END
      ) AS key_row
      WHERE key_row->>'key' = candidate
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.app_state AS s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.data->'revoked_api_keys') = 'array' THEN s.data->'revoked_api_keys' ELSE '[]'::jsonb END
      ) AS revoked_key
      WHERE revoked_key #>> '{}' = candidate
    );
$$;
REVOKE ALL PRIVILEGES ON FUNCTION public.verify_legacy_api_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_legacy_api_key(text) TO service_role;