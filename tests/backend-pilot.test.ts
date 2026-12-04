import { describe, expect, test } from "bun:test";
import { platformPermissions } from "../src/domain/permissions";
import { planKitchenQuantityTransition } from "../src/modules/restaurant/kitchen-state";

describe("Supson pilot business controls", () => {
  test("checkout grant is distinct from editing a ticket", () => {
    expect(platformPermissions).toContain("payments.create");
    expect(platformPermissions).toContain("tickets.update");
    expect(new Set(platformPermissions).size).toBe(platformPermissions.length);
  });

  test("moving one portion leaves an untouched portion in the original status", () => {
    expect(planKitchenQuantityTransition("2.000000", "1")).toEqual({
      quantity: "1",
      remainderQuantity: "1.000000",
      partial: true
    });
  });

  test("decimal portions conserve exact quantity", () => {
    expect(planKitchenQuantityTransition("1.750000", "0.125")).toEqual({
      quantity: "0.125",
      remainderQuantity: "1.625000",
      partial: true
    });
  });

  test("default and full quantity transitions keep one row", () => {
    for (const request of [undefined, "2"]) {
      const moved = planKitchenQuantityTransition("2.000000", request);
      expect(moved?.partial).toBe(false);
      expect(moved?.remainderQuantity).toBe("0.000000");
    }
  });

  test("a kitchen transition rejects zero and over-quantity moves", () => {
    expect(planKitchenQuantityTransition("1.000000", "0")).toBeNull();
    expect(planKitchenQuantityTransition("1.000000", "1.000001")).toBeNull();
  });
});
