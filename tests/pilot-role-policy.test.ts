import { describe, expect, test } from "bun:test";
import {
  canonicalPilotRole,
  managerOnlyPermissionCodes,
  ownerOnlyPermissionCodes,
  pilotRolePermissions,
  platformPermissions
} from "../src/domain/permissions";

describe("Supson pilot role presets", () => {
  test("Cashier is not a new role and case variants normalize to the fixed matrix", () => {
    expect(canonicalPilotRole(" cashier ")).toBeUndefined();
    expect(canonicalPilotRole("mANAGER")).toBe("Manager");
    expect(canonicalPilotRole(" waiter ")).toBe("Waiter");
    expect(canonicalPilotRole("Kitchen")).toBe("Kitchen");
  });

  test("Manager receives each designated operation, but none of the Owner-only controls", () => {
    const manager = new Set<string>(pilotRolePermissions.Manager);
    for (const code of managerOnlyPermissionCodes) expect(manager.has(code)).toBe(true);
    for (const code of ownerOnlyPermissionCodes) expect(manager.has(code)).toBe(false);
    expect(manager.has("kitchen.update")).toBe(false);
  });

  test("Waiter and Kitchen can share a personal account without gaining money or provision grants", () => {
    const combined = new Set<string>([...pilotRolePermissions.Waiter, ...pilotRolePermissions.Kitchen]);
    for (const code of managerOnlyPermissionCodes) expect(combined.has(code)).toBe(false);
    for (const code of ownerOnlyPermissionCodes) expect(combined.has(code)).toBe(false);
    for (const code of ["tickets.update", "kitchen.dispatch", "kitchen.view", "kitchen.update", "kitchen.serve"]) {
      expect(combined.has(code)).toBe(true);
    }
    expect(new Set(platformPermissions).size).toBe(platformPermissions.length);
  });
});
