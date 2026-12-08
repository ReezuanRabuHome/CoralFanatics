/**
 * HitPay's payment method codes (`payments[].payment_type` in its webhook, e.g. `paynow_online`) as staff read them.
 * Pure, so the admin pages, the reports and their Excel exports all show the same words. A method HitPay adds later
 * still reads as words (underscores become spaces) until it is named here.
 */
const LABELS: Record<string, string> = {
  paynow_online: "PayNow",
  card: "Card",
  atome: "Atome",
  grabpay_direct: "GrabPay",
  grabpay_paylater: "GrabPay PayLater",
  shopee_pay: "ShopeePay",
  apple_pay: "Apple Pay",
  google_pay: "Google Pay",
};

export function paymentMethodLabel(code: string | null | undefined): string | null {
  if (!code) return null;
  return LABELS[code.toLowerCase()] ?? code.replaceAll("_", " ");
}
