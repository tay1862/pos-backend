import { compareDecimals, subtractDecimal } from "../sales/decimal";
export type KitchenJobItemStatus = "QUEUED" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";

const transitions: Record<KitchenJobItemStatus, readonly KitchenJobItemStatus[]> = {
  QUEUED: ["PREPARING", "CANCELLED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["SERVED", "CANCELLED"],
  SERVED: [],
  CANCELLED: []
};

export function canTransitionKitchenJobItem(from: KitchenJobItemStatus, to: KitchenJobItemStatus): boolean {
  return transitions[from].includes(to);
}

/** A partial move splits a bucket, conserving the dispatched quantity exactly. */
export function planKitchenQuantityTransition(currentAmount: string, requested?: string) {
  const quantity = requested ?? currentAmount;
  if (compareDecimals(quantity, "0") <= 0 || compareDecimals(quantity, currentAmount) > 0) return null;
  const remainderQuantity = subtractDecimal(currentAmount, quantity);
  return { quantity, remainderQuantity, partial: compareDecimals(remainderQuantity, "0") > 0 };
}
