CREATE UNIQUE INDEX kitchen_stations_org_location_id_unique ON kitchen_stations (organization_id, location_id, id);--> statement-breakpoint
CREATE TABLE kitchen_category_routes (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  location_id uuid NOT NULL,
  category_id uuid NOT NULL,
  station_id uuid NOT NULL,
  PRIMARY KEY (organization_id, location_id, category_id),
  CONSTRAINT kitchen_category_routes_location_fk FOREIGN KEY (organization_id, location_id) REFERENCES locations(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT kitchen_category_routes_category_fk FOREIGN KEY (organization_id, category_id) REFERENCES catalog_categories(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT kitchen_category_routes_station_fk FOREIGN KEY (organization_id, location_id, station_id) REFERENCES kitchen_stations(organization_id, location_id, id) ON DELETE CASCADE
);--> statement-breakpoint
CREATE TABLE employee_kitchen_stations (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  location_id uuid NOT NULL,
  station_id uuid NOT NULL,
  PRIMARY KEY (organization_id, employee_id, station_id),
  CONSTRAINT employee_kitchen_stations_employee_fk FOREIGN KEY (organization_id, employee_id) REFERENCES employees(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT employee_kitchen_stations_location_fk FOREIGN KEY (employee_id, location_id) REFERENCES employee_locations(employee_id, location_id) ON DELETE CASCADE,
  CONSTRAINT employee_kitchen_stations_station_fk FOREIGN KEY (organization_id, location_id, station_id) REFERENCES kitchen_stations(organization_id, location_id, id) ON DELETE CASCADE
);--> statement-breakpoint
ALTER TABLE kitchen_category_routes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE employee_kitchen_stations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_kitchen_category_routes_policy ON kitchen_category_routes
  USING (organization_id::text = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id::text = current_setting('app.current_organization_id', true));--> statement-breakpoint
CREATE POLICY tenant_employee_kitchen_stations_policy ON employee_kitchen_stations
  USING (organization_id::text = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id::text = current_setting('app.current_organization_id', true));--> statement-breakpoint
INSERT INTO roles (organization_id, name, description)
SELECT DISTINCT r.organization_id, 'Manager', 'Manage the menu, checkout, refunds and daily reconciliation'
FROM roles r WHERE lower(trim(r.name)) = 'manager'
ON CONFLICT (organization_id, name) DO NOTHING;--> statement-breakpoint
INSERT INTO employee_roles (organization_id, employee_id, role_id)
SELECT er.organization_id, er.employee_id, mgr.id FROM employee_roles er
JOIN roles old ON old.organization_id=er.organization_id AND old.id=er.role_id
JOIN roles mgr ON mgr.organization_id=er.organization_id AND mgr.name='Manager'
WHERE lower(trim(old.name)) = 'manager' AND old.id<>mgr.id
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM roles WHERE lower(trim(name)) IN ('cashier', 'manager') AND name<>'Manager' AND NOT system;--> statement-breakpoint
DELETE FROM role_permissions WHERE permission_code IN ('organization.update','locations.manage','employees.manage','roles.manage','taxes.manage')
AND role_id IN (SELECT id FROM roles WHERE NOT system);--> statement-breakpoint
DELETE FROM role_permissions WHERE permission_code IN (
  'reports.view', 'catalog.manage', 'pricing.manage', 'inventory.manage',
  'tickets.transfer_items', 'tickets.close', 'tickets.cancel', 'discounts.apply', 'payments.create', 'refunds.create',
  'bills.void', 'kitchen.cancel', 'kitchen.stations.manage', 'print.reprint', 'print.queue.manage'
) AND role_id IN (SELECT id FROM roles WHERE NOT system AND name != 'Manager');--> statement-breakpoint
-- Discard previous custom grants on designated roles before installing the fixed matrix.
-- Former Cashier assignments are intentionally not promoted; Owner may assign Manager later.
DELETE FROM role_permissions WHERE role_id IN (
  SELECT id FROM roles WHERE NOT system AND lower(trim(name)) IN ('manager', 'waiter', 'kitchen')
);--> statement-breakpoint
WITH preset(role_name, codes) AS (
  VALUES ('Manager', ARRAY['organization.view','reports.view','catalog.view','catalog.manage','pricing.manage','inventory.view','inventory.manage',
    'tickets.view','tickets.update','tickets.transfer_items','tickets.close','tickets.cancel','discounts.apply',
    'payments.create','refunds.create','bills.void','kitchen.view','kitchen.cancel','kitchen.stations.manage','print.reprint','print.queue.manage']),
  ('Waiter', ARRAY['catalog.view','tickets.view','tickets.create','tickets.update','kitchen.dispatch','kitchen.view','kitchen.serve']),
  ('Kitchen', ARRAY['catalog.view','kitchen.view','kitchen.update'])
)
INSERT INTO permissions (code, description)
SELECT DISTINCT code, code FROM preset CROSS JOIN LATERAL unnest(codes) AS code
ON CONFLICT DO NOTHING;--> statement-breakpoint
WITH preset(role_name, codes) AS (
  VALUES ('Manager', ARRAY['organization.view','reports.view','catalog.view','catalog.manage','pricing.manage','inventory.view','inventory.manage',
    'tickets.view','tickets.update','tickets.transfer_items','tickets.close','tickets.cancel','discounts.apply',
    'payments.create','refunds.create','bills.void','kitchen.view','kitchen.cancel','kitchen.stations.manage','print.reprint','print.queue.manage']),
  ('Waiter', ARRAY['catalog.view','tickets.view','tickets.create','tickets.update','kitchen.dispatch','kitchen.view','kitchen.serve']),
  ('Kitchen', ARRAY['catalog.view','kitchen.view','kitchen.update'])
)
INSERT INTO role_permissions (organization_id, role_id, permission_code)
SELECT roles.organization_id, roles.id, code
FROM roles JOIN preset ON lower(trim(roles.name)) = lower(preset.role_name)
CROSS JOIN LATERAL unnest(codes) AS code
WHERE NOT roles.system
ON CONFLICT DO NOTHING;--> statement-breakpoint
