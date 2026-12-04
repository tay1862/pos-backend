import { test, expect } from "bun:test";
import { readLocalDraft, writeLocalDraft, clearLocalDraft } from "../web/local-drafts.js";

test("offline draft is scope-bound, strips money fields and expires", () => {
  const scope = { organizationId: "org", userId: "waiter", locationId: "branch" };
  const state = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    setItem: (key, value) => state.set(key, value),
    getItem: (key) => state.get(key) ?? null,
    removeItem: (key) => state.delete(key)
  } });
  try {
    expect(writeLocalDraft(scope, {
      label: "ໂຕະ 07", orderType: "DINE_IN", items: [
        { productVariantId: "dish", quantity: 2, note: "ບໍ່ເຜັດ", modifierOptionIds: ["egg"], payment: "ignored" }
      ]
    })).toBe(true);
    expect(readLocalDraft(scope)?.items[0]?.quantity).toBe("2");
    expect(readLocalDraft({ ...scope, userId: "other" })).toBeNull();
    expect(readLocalDraft({ ...scope, locationId: "other" })).toBeNull();
    expect([...state.values()][0]).not.toContain("payment");
    const key = [...state.keys()][0];
    state.set(key, JSON.stringify({ ...JSON.parse(state.get(key)), savedAt: 0 }));
    expect(readLocalDraft(scope)).toBeNull();
    expect(state.size).toBe(0);
    expect(clearLocalDraft(scope)).toBe(true);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
