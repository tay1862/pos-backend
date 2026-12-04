CREATE TABLE supson_receipt_snapshots (
  bill_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  location_id uuid NOT NULL,
  business_date date NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id,bill_id) REFERENCES bills(organization_id,id),
  FOREIGN KEY (organization_id,location_id) REFERENCES locations(organization_id,id)
);
--> statement-breakpoint
CREATE INDEX supson_receipts_location_day ON supson_receipt_snapshots (organization_id,location_id,business_date,created_at);
--> statement-breakpoint
ALTER TABLE supson_receipt_snapshots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE supson_receipt_snapshots FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY supson_receipt_read ON supson_receipt_snapshots FOR SELECT USING (organization_id::text = current_setting('app.current_organization_id',true));
--> statement-breakpoint
CREATE POLICY supson_receipt_insert ON supson_receipt_snapshots FOR INSERT WITH CHECK (organization_id::text = current_setting('app.current_organization_id',true));
--> statement-breakpoint
CREATE TABLE supson_register_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  location_id uuid NOT NULL,
  business_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('OPENING','IN','OUT','PAYMENT','REFUND','CLOSE','CORRECTION')),
  amount numeric(20,6) CHECK (amount >= 0),
  reference_id uuid,
  reason text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id,location_id) REFERENCES locations(organization_id,id)
);
--> statement-breakpoint
CREATE INDEX supson_register_entries_location_day ON supson_register_entries (organization_id,location_id,business_date,created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX supson_register_single_open_close ON supson_register_entries (organization_id,location_id,business_date,kind) WHERE kind IN ('OPENING','CLOSE');
--> statement-breakpoint
ALTER TABLE supson_register_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE supson_register_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY supson_register_read ON supson_register_entries FOR SELECT USING (organization_id::text = current_setting('app.current_organization_id',true));
--> statement-breakpoint
CREATE POLICY supson_register_insert ON supson_register_entries FOR INSERT WITH CHECK (organization_id::text = current_setting('app.current_organization_id',true));
