ALTER TABLE organizations ADD COLUMN receipt_phone text, ADD COLUMN receipt_logo_url text;
--> statement-breakpoint
ALTER TABLE order_items ADD COLUMN note text, ADD COLUMN modifiers jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE bills ADD COLUMN discount_total numeric(20, 6) NOT NULL DEFAULT 0 CHECK (discount_total >= 0);
--> statement-breakpoint
ALTER TABLE bill_items ADD COLUMN discount_total numeric(20, 6) NOT NULL DEFAULT 0 CHECK (discount_total >= 0);
--> statement-breakpoint
-- RLS already protects read/insert. Restrictive policies also prevent UPDATE
-- and DELETE by application roles, independent of default table grants.
CREATE POLICY audit_logs_runtime_no_update ON audit_logs AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (false) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY audit_logs_runtime_no_delete ON audit_logs AS RESTRICTIVE FOR DELETE TO PUBLIC USING (false);
