import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Role } from "@/modules/auth/permissions";
import {
  addReviewReason,
  canAdvance,
  canCancel,
  CUSTOMER_EMAIL_STEPS,
  FULFILMENT_STATUSES,
  hasReviewReason,
  isPaidStatus,
  LEFT_THE_SHOP,
  nextFulfilment,
  PAYMENT_STATUSES,
  previousFulfilment,
  stepButton,
  type FulfilmentMethod,
  type FulfilmentStatus,
} from "@/modules/orders/fulfilment";

/** Deliverable 6 §6: each method's steps in order. Cancelling is its own action, never a step. */
const PATH: Record<FulfilmentMethod, FulfilmentStatus[]> = {
  COLLECTION: ["UNFULFILLED", "PREPARING", "READY_FOR_COLLECTION", "COLLECTED"],
  DELIVERY: ["UNFULFILLED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"],
};
const METHODS: FulfilmentMethod[] = ["COLLECTION", "DELIVERY"];

describe("nextFulfilment", () => {
  test("a collection goes Unfulfilled, Preparing, Ready for collection, Collected", () => {
    expect(nextFulfilment("COLLECTION", "UNFULFILLED")).toBe("PREPARING");
    expect(nextFulfilment("COLLECTION", "PREPARING")).toBe("READY_FOR_COLLECTION");
    expect(nextFulfilment("COLLECTION", "READY_FOR_COLLECTION")).toBe("COLLECTED");
    expect(nextFulfilment("COLLECTION", "COLLECTED")).toBeNull();
  });

  test("a delivery goes Unfulfilled, Preparing, Out for delivery, Delivered", () => {
    expect(nextFulfilment("DELIVERY", "UNFULFILLED")).toBe("PREPARING");
    expect(nextFulfilment("DELIVERY", "PREPARING")).toBe("OUT_FOR_DELIVERY");
    expect(nextFulfilment("DELIVERY", "OUT_FOR_DELIVERY")).toBe("DELIVERED");
    expect(nextFulfilment("DELIVERY", "DELIVERED")).toBeNull();
  });

  test("a cancelled order has no next step", () => {
    for (const m of METHODS) expect(nextFulfilment(m, "CANCELLED")).toBeNull();
  });

  test("another method's steps lead nowhere", () => {
    expect(nextFulfilment("COLLECTION", "OUT_FOR_DELIVERY")).toBeNull();
    expect(nextFulfilment("COLLECTION", "DELIVERED")).toBeNull();
    expect(nextFulfilment("DELIVERY", "READY_FOR_COLLECTION")).toBeNull();
    expect(nextFulfilment("DELIVERY", "COLLECTED")).toBeNull();
  });
});

describe("previousFulfilment", () => {
  test("each step has the one before it on its own path, and nothing else", () => {
    for (const m of METHODS)
      for (const to of FULFILMENT_STATUSES) {
        const i = PATH[m].indexOf(to);
        expect(previousFulfilment(m, to), `${m} → ${to}`).toBe(i > 0 ? PATH[m][i - 1] : null);
      }
  });
});

describe("canAdvance", () => {
  test("only the single next step on the order's own path is allowed, for every pair", () => {
    let allowed = 0;
    for (const m of METHODS)
      for (const from of FULFILMENT_STATUSES)
        for (const to of FULFILMENT_STATUSES) {
          const i = PATH[m].indexOf(from);
          const valid = i >= 0 && i < PATH[m].length - 1 && PATH[m][i + 1] === to;
          expect(canAdvance(m, from, to), `${m}: ${from} → ${to}`).toBe(valid);
          if (valid) allowed++;
        }
    expect(allowed).toBe(6);
  });

  test("no skipping, no going back, no advancing to cancelled", () => {
    expect(canAdvance("COLLECTION", "UNFULFILLED", "READY_FOR_COLLECTION")).toBe(false);
    expect(canAdvance("COLLECTION", "UNFULFILLED", "COLLECTED")).toBe(false);
    expect(canAdvance("DELIVERY", "OUT_FOR_DELIVERY", "PREPARING")).toBe(false);
    expect(canAdvance("DELIVERY", "PREPARING", "CANCELLED")).toBe(false);
    expect(canAdvance("COLLECTION", "PREPARING", "OUT_FOR_DELIVERY")).toBe(false);
  });
});

describe("canCancel", () => {
  const roles: Role[] = ["OWNER", "DEVELOPER", "STAFF"];

  test("an unpaid order can be cancelled by anyone who fulfils orders", () => {
    for (const paymentStatus of ["UNPAID", "PENDING", "FAILED", "EXPIRED"] as const)
      for (const role of roles) expect(canCancel({ paymentStatus, role }), `${role} ${paymentStatus}`).toBe(true);
  });

  test("once money came in, only the Owner can cancel", () => {
    for (const paymentStatus of ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as const) {
      expect(canCancel({ paymentStatus, role: "OWNER" })).toBe(true);
      expect(canCancel({ paymentStatus, role: "DEVELOPER" })).toBe(false);
      expect(canCancel({ paymentStatus, role: "STAFF" })).toBe(false);
    }
  });

  test("an unpaid order that took a payment or needs review is the Owner's to cancel", () => {
    for (const flags of [{ moneyTaken: true }, { needsReview: true }, { moneyTaken: true, needsReview: true }])
      for (const paymentStatus of ["UNPAID", "PENDING", "FAILED", "EXPIRED"] as const) {
        expect(canCancel({ paymentStatus, role: "OWNER", ...flags })).toBe(true);
        expect(canCancel({ paymentStatus, role: "STAFF", ...flags }), `${paymentStatus} ${JSON.stringify(flags)}`).toBe(false);
        expect(canCancel({ paymentStatus, role: "DEVELOPER", ...flags })).toBe(false);
      }
    expect(canCancel({ paymentStatus: "PENDING", role: "STAFF", moneyTaken: false, needsReview: false })).toBe(true);
  });

  test("every payment status is one or the other", () => {
    expect(PAYMENT_STATUSES.filter(isPaidStatus)).toEqual(["PAID", "REFUNDED", "PARTIALLY_REFUNDED"]);
  });
});

describe("the Advance button", () => {
  test("names the step it moves to", () => {
    expect(["PREPARING", "READY_FOR_COLLECTION", "COLLECTED", "OUT_FOR_DELIVERY", "DELIVERED"].map((s) => stepButton(s as FulfilmentStatus))).toEqual([
      "Mark preparing",
      "Mark ready for collection",
      "Mark collected",
      "Mark out for delivery",
      "Mark delivered",
    ]);
  });

  test("only Ready for collection and Out for delivery email the customer (the service's STEP_EMAIL)", () => {
    expect(CUSTOMER_EMAIL_STEPS).toEqual(["READY_FOR_COLLECTION", "OUT_FOR_DELIVERY"]);
    const service = readFileSync("src/modules/orders/service.ts", "utf8");
    const keys = [
      ...(service
        .split("const STEP_EMAIL")[1]!
        .split("};")[0]!
        .matchAll(/^\s+([A-Z_]+):/gm) ?? []),
    ].map((m) => m[1]);
    expect(keys).toEqual([...CUSTOMER_EMAIL_STEPS]);
  });
});

describe("review reasons", () => {
  test("a reason is added at the end, once, and never hides an earlier one", () => {
    expect(addReviewReason(null, "A")).toBe("A");
    expect(addReviewReason("A", "B")).toBe("A; B");
    expect(addReviewReason("A; B", "A")).toBe("A; B");
    expect(addReviewReason("A; B; C", "B")).toBe("A; B; C");
    expect(addReviewReason("A; B", "C")).toBe("A; B; C");
    // A reason that merely starts like another is still added.
    expect(addReviewReason("Refund needed later", "Refund needed")).toBe("Refund needed later; Refund needed");
    expect(hasReviewReason("A; B", "B")).toBe(true);
    expect(hasReviewReason("A; Bee", "B")).toBe(false);
    expect(hasReviewReason(null, "B")).toBe(false);
  });

  test("the steps at which items have left the shop", () => {
    expect(LEFT_THE_SHOP).toEqual(["OUT_FOR_DELIVERY", "COLLECTED", "DELIVERED"]);
  });
});
