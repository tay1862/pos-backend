CREATE TABLE receipt_printers (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  location_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  PRIMARY KEY (organization_id, location_id),
  CONSTRAINT receipt_printers_location_fk FOREIGN KEY (organization_id, location_id) REFERENCES locations(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT receipt_printers_employee_fk FOREIGN KEY (organization_id, employee_id) REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT receipt_printers_assignment_fk FOREIGN KEY (employee_id, location_id) REFERENCES employee_locations(employee_id, location_id) ON DELETE CASCADE
);--> statement-breakpoint
ALTER TABLE receipt_printers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_receipt_printers_policy ON receipt_printers
  USING (organization_id::text = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id::text = current_setting('app.current_organization_id', true));
