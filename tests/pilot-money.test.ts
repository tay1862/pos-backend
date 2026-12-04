import { expect, test } from "bun:test";
import { summarize } from "../src/modules/closing/service";
import type { RegisterEntry } from "../src/modules/closing/register";
import { percentDiscount, prorate } from "../src/modules/sales/tenders";

function entry(kind: RegisterEntry["kind"], amount: string, tenders?: Array<{ method: string; amount: string }>): RegisterEntry {
  return { id: kind, kind, amount, reason: null, referenceId: null, createdAt: "2026-12-04", createdByUserId: null, payload: tenders ? { tenders } : {} };
}

test("one mixed bill closes as one sale and reconciles two receipt lines separately", () => {
  const day = summarize([
    entry("OPENING", "60000"), entry("IN", "10000"), entry("OUT", "5000"),
    entry("PAYMENT", "295000", [{ method: "CASH", amount: "100000" }, { method: "TRANSFER", amount: "195000" }])
  ]);
  expect(day.billCount).toBe(1);
  expect(day.expectedCash).toBe("165000.000000");
  expect(day.expectedTransfer).toBe("195000.000000");
  expect(day.netSales).toBe("295000.000000");
});

test("full mixed refund reverses original tender and can create negative net transfer", () => {
  const day = summarize([
    entry("OPENING", "100000"),
    entry("REFUND", "295000", [{ method: "CASH", amount: "100000" }, { method: "TRANSFER", amount: "195000" }])
  ]);
  expect(day.refundCount).toBe(1);
  expect(day.expectedCash).toBe("0.000000");
  expect(day.expectedTransfer).toBe("-195000.000000");
  expect(day.netSales).toBe("-295000.000000");
});

test("discount arithmetic keeps micro precision and exact allocatable residuals", () => {
  expect(percentDiscount("10000000", "0.000001")).toBe("0.100000");
  expect(percentDiscount("35000", "2.5")).toBe("875.000000");
  expect(prorate("0.000005", "0.000003", "0.000008")).toBe("0.000001");
});
