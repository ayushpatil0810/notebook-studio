-- Identity lookups precede workspace selection and use a separate restricted role.
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'user', 'session', 'account', 'verification', 'organization', 'member', 'invitation'
  ]
  LOOP
    EXECUTE format('ALTER TABLE auth_identity.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE auth_identity.%I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format(
      'CREATE POLICY identity_partition ON auth_identity.%I TO auth_runtime
        USING (
          tenant_id = ''00000000-0000-4000-8000-000000000001''::uuid
          AND tenant_id = (SELECT NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)
        )
        WITH CHECK (
          tenant_id = ''00000000-0000-4000-8000-000000000001''::uuid
          AND tenant_id = (SELECT NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)
        )',
      relation_name
    );
  END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA auth_identity FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT USAGE ON SCHEMA auth_identity TO auth_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth_identity TO auth_runtime;
--> statement-breakpoint
CREATE FUNCTION auth_identity.provision_workspace()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.workspace_tenant_id := gen_random_uuid();
    INSERT INTO public.tenants (id, name) VALUES (NEW.workspace_tenant_id, NEW.name);
  ELSIF NEW.workspace_tenant_id IS DISTINCT FROM OLD.workspace_tenant_id THEN
    RAISE EXCEPTION 'Workspace tenant is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION auth_identity.provision_workspace() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER auth_user_workspace BEFORE INSERT OR UPDATE OF workspace_tenant_id
ON auth_identity."user" FOR EACH ROW EXECUTE FUNCTION auth_identity.provision_workspace();
--> statement-breakpoint
CREATE TRIGGER auth_org_workspace BEFORE INSERT OR UPDATE OF workspace_tenant_id
ON auth_identity.organization FOR EACH ROW EXECUTE FUNCTION auth_identity.provision_workspace();
