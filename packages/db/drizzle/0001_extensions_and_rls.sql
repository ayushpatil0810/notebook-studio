-- The PostgreSQL bootstrap installs vector before the schema uses its type.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'notebooks', 'sources', 'source_chunks', 'context_caches',
    'messages', 'artifacts', 'usage_ledger'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
        USING (tenant_id = (SELECT NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid))
        WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid))',
      relation_name
    );
  END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON TABLE public.tenants, public.notebooks, public.sources, public.source_chunks,
  public.context_caches, public.messages, public.artifacts, public.usage_ledger FROM PUBLIC, app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notebooks, public.sources,
  public.source_chunks, public.context_caches, public.messages, public.artifacts TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.usage_ledger TO app_user;
