import { describe, expect, test } from "vitest";
import { Prisma } from "@/generated/prisma/browser";
import {
  ANONYMISED_NAME,
  anonymisedEmail,
  customerChanges,
  KEPT_CUSTOMER_FIELDS,
  KEPT_ORDER_FIELDS,
  orderChanges,
  scrubHitPayPayload,
} from "@/modules/customers/anonymise";

/** Phase 6 spec, Decision 7: the anonymise field list. */
describe("the anonymise field list", () => {
  test("every Customer column is cleared or kept on purpose", () => {
    const changed = Object.keys(customerChanges("c1", new Date()));
    expect([...changed, ...KEPT_CUSTOMER_FIELDS].sort()).toEqual(Object.values(Prisma.CustomerScalarFieldEnum).sort());
    expect(customerChanges("c1", new Date(0))).toEqual({
      name: "Anonymised customer",
      email: "anon-c1@invalid",
      phone: null,
      notes: null,
      marketingConsent: false,
      consentAt: null,
      anonymisedAt: new Date(0),
    });
  });

  test("every Order column is cleared or kept on purpose; the money stays", () => {
    const changed = Object.keys(orderChanges("c1"));
    expect([...changed, ...KEPT_ORDER_FIELDS].sort()).toEqual(Object.values(Prisma.OrderScalarFieldEnum).sort());
    for (const money of ["subtotalCents", "deliveryFeeCents", "discountCents", "gstCents", "totalCents", "number", "status", "paymentStatus"])
      expect(KEPT_ORDER_FIELDS as readonly string[]).toContain(money);
    for (const personal of [
      "contactEmail",
      "contactName",
      "contactPhone",
      "deliveryStreet",
      "deliveryPostalCode",
      "customerNote",
      "accessTokenHash",
      "placedIpKey",
    ])
      expect(changed).toContain(personal);
    expect(orderChanges("c1")).toMatchObject({ contactName: ANONYMISED_NAME, contactEmail: anonymisedEmail("c1") });
  });

  test("HitPay payloads lose the buyer's details and keep the money trail", () => {
    const payload = {
      id: "req_1",
      name: "Ana Lim",
      email: "ana@example.com",
      phone: "+6581234567",
      amount: "45.00",
      currency: "SGD",
      status: "completed",
      reference_number: "CF-10001",
      purpose: "Coral Fanatics order CF-10001",
      email_status: "sent",
      address: { line1: "10 Bayfront Avenue", postal_code: "018956" },
      payments: [
        {
          id: "pay_1",
          status: "succeeded",
          buyer_name: "Ana Lim",
          buyer_email: "ana@example.com",
          amount: "45.00",
          fees: "0.65",
          payment_type: "paynow_online",
        },
      ],
      nothing: null,
      blank_email: "",
      // Money, ids and flags whose names look personal stay.
      billing_amount: "45.00",
      customer_id: "cus_123",
      send_email: true,
      customer: { name: "Ana Lim", email: "ana@example.com" },
      buyer: "buyer_42",
    };
    expect(scrubHitPayPayload(payload)).toEqual({
      ...payload,
      name: "anonymised",
      email: "anonymised",
      phone: "anonymised",
      address: "anonymised",
      customer: "anonymised",
      payments: [{ ...payload.payments[0], buyer_name: "anonymised", buyer_email: "anonymised" }],
    });
  });
});
