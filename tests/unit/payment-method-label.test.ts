import { describe, expect, test } from "vitest";
import { paymentMethodLabel } from "@/modules/payments/method-label";

describe("paymentMethodLabel", () => {
  test("names HitPay's methods the way shoppers and staff know them", () => {
    expect(paymentMethodLabel("paynow_online")).toBe("PayNow");
    expect(paymentMethodLabel("card")).toBe("Card");
    expect(paymentMethodLabel("atome")).toBe("Atome");
    expect(paymentMethodLabel("grabpay_direct")).toBe("GrabPay");
    expect(paymentMethodLabel("grabpay_paylater")).toBe("GrabPay PayLater");
    expect(paymentMethodLabel("shopee_pay")).toBe("ShopeePay");
  });

  test("is not fooled by letter case", () => {
    expect(paymentMethodLabel("PayNow_Online")).toBe("PayNow");
  });

  test("an unknown method still reads as words, never as a code with underscores", () => {
    expect(paymentMethodLabel("some_new_wallet")).toBe("some new wallet");
  });

  test("nothing to show gives null", () => {
    expect(paymentMethodLabel(null)).toBeNull();
    expect(paymentMethodLabel(undefined)).toBeNull();
    expect(paymentMethodLabel("")).toBeNull();
  });
});
