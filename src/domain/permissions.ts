export const platformPermissions = [
  "organization.view",
  "organization.update",
  "locations.manage",
  "employees.manage",
  "roles.manage",
  "audit.view",
  "reports.view",
  "catalog.view",
  "catalog.manage",
  "pricing.manage",
  "taxes.manage",
  "inventory.view",
  "inventory.manage",
  "purchasing.manage",
  "recipes.manage",
  "wholesale.view",
  "wholesale.manage",
  "receivables.manage",
  "devices.view",
  "devices.manage",
  "sync.read",
  "sync.write",
  "sync.process",
  "sync.snapshot",
  "tickets.create",
  "tickets.view",
  "tickets.update",
  "tickets.merge",
  "tickets.transfer_items",
  "tickets.close",
  "tickets.cancel",
  "discounts.apply",
  "payments.create",
  "refunds.create",
  "bills.void",
  "kitchen.dispatch",
  "kitchen.cancel",
  "kitchen.stations.manage",
  "kitchen.view",
  "kitchen.update",
  "kitchen.serve",
  "print.reprint",
  "print.queue.manage"
] as const;

export type PermissionCode = (typeof platformPermissions)[number];

export const ownerRolePermissions: PermissionCode[] = [...platformPermissions];

export const pilotRolePermissions = {
  Manager: ["organization.view", "reports.view", "catalog.view", "catalog.manage", "pricing.manage", "inventory.view", "inventory.manage",
    "tickets.view", "tickets.update", "tickets.transfer_items", "tickets.close", "tickets.cancel", "discounts.apply",
    "payments.create", "refunds.create", "bills.void", "kitchen.view", "kitchen.cancel", "kitchen.stations.manage",
    "print.reprint", "print.queue.manage"] as const,
  Waiter: ["catalog.view", "tickets.view", "tickets.create", "tickets.update", "kitchen.dispatch", "kitchen.view", "kitchen.serve"] as const,
  Kitchen: ["catalog.view", "kitchen.view", "kitchen.update"] as const
} satisfies Record<string, readonly PermissionCode[]>;

export const ownerOnlyPermissionCodes = new Set<string>([
  "organization.update", "locations.manage", "employees.manage", "roles.manage", "taxes.manage"
]);

// Critical restaurant operations may not be restored by a custom role with a different name.
export const managerOnlyPermissionCodes = new Set<string>([
  "reports.view", "catalog.manage", "pricing.manage", "inventory.manage",
  "tickets.transfer_items", "tickets.close", "tickets.cancel", "discounts.apply", "payments.create", "refunds.create",
  "bills.void", "kitchen.cancel", "kitchen.stations.manage", "print.reprint", "print.queue.manage"
]);

export function canonicalPilotRole(name: string): keyof typeof pilotRolePermissions | undefined {
  const key = name.trim().toLowerCase();
  return (Object.keys(pilotRolePermissions) as (keyof typeof pilotRolePermissions)[])
    .find((role) => role.toLowerCase() === key);
}
