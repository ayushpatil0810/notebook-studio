CREATE TABLE "notebook_dispatches" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "notebook_dispatches_tenant_key" UNIQUE("tenant_id","key")
);
--> statement-breakpoint
ALTER TABLE "notebook_dispatches" ADD CONSTRAINT "notebook_dispatches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE public.notebook_dispatches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.notebook_dispatches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.notebook_dispatches
  USING (tenant_id = (SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.notebook_dispatches TO app_user;
--> statement-breakpoint
CREATE FUNCTION public.current_workspace_token_quota()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT monthly_token_quota FROM public.tenants
  WHERE id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.current_workspace_token_quota() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.current_workspace_token_quota() TO app_user;
