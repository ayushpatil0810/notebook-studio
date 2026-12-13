CREATE FUNCTION public.current_workspace_audio_quota()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT monthly_audio_seconds_quota FROM public.tenants
  WHERE id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.current_workspace_audio_quota() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.current_workspace_audio_quota() TO app_user;
