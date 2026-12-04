ALTER TABLE "organizations" ADD COLUMN "stock_tracking_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "sold_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "modifiers" jsonb DEFAULT '[]'::jsonb NOT NULL CHECK (jsonb_typeof("modifiers") = 'array');--> statement-breakpoint
CREATE TABLE "pilot_vat_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "effective_date" date NOT NULL,
  "mode" text NOT NULL CHECK ("mode" IN ('PENDING','NOT_REGISTERED','INCLUSIVE','EXCLUSIVE')),
  "rate" numeric(9,6),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pilot_vat_settings_rate_check" CHECK (
    ("mode" IN ('PENDING','NOT_REGISTERED') AND "rate" IS NULL) OR
    ("mode" IN ('INCLUSIVE','EXCLUSIVE') AND "rate" IS NOT NULL AND "rate" > 0 AND "rate" <= 1)
  )
);--> statement-breakpoint
CREATE INDEX "pilot_vat_settings_org_date_idx" ON "pilot_vat_settings" ("organization_id","effective_date" DESC,"created_at" DESC);--> statement-breakpoint
ALTER TABLE "pilot_vat_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_pilot_vat_settings_policy" ON "pilot_vat_settings" USING ("organization_id"::text = current_setting('app.current_organization_id', true)) WITH CHECK ("organization_id"::text = current_setting('app.current_organization_id', true));--> statement-breakpoint
CREATE TABLE "pilot_catalog_previews" (
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "actor_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL,
  "csv_hash" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  PRIMARY KEY ("organization_id", "actor_user_id")
);--> statement-breakpoint
ALTER TABLE "pilot_catalog_previews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_pilot_catalog_previews_policy" ON "pilot_catalog_previews" USING ("organization_id"::text = current_setting('app.current_organization_id', true)) WITH CHECK ("organization_id"::text = current_setting('app.current_organization_id', true));--> statement-breakpoint
