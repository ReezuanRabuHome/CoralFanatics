import { formatPrice } from "@/lib/money";
import {
  ORDER_CANCELLED_TEMPLATE,
  ORDER_CONFIRMATION_TEMPLATE,
  ORDER_NEW_OWNER_TEMPLATE,
  ORDER_PAID_LATE_TEMPLATE,
  OUT_FOR_DELIVERY_TEMPLATE,
  READY_FOR_COLLECTION_TEMPLATE,
  PRE_ORDER_ARRIVED_TEMPLATE,
  type OrderEmailAddress,
  type OrderEmailPayload,
  type OrderEmailTemplate,
} from "@/modules/checkout/order-email";
import { SHOP_NAME, type StoreDetails } from "@/modules/store-details/rules";
import { SIGN_IN_ALERT_TEMPLATE, type SignInAlertPayload } from "./account-email";

/**
 * The order emails (Phase 5 spec, decision 8): the confirmation, the owner's new-order (or "needs a look") notice,
 * and the customer's note when a payment came too late and will be refunded; and, from Phase 6, the customer's
 * "ready for collection", "out for delivery" and "cancelled" emails, queued when staff advance or cancel. Pure: no
 * database, no secrets, no "server-only", so the worker and the tests can render without a server. Plain HTML with inline styles, no images, no links, no tracking, and a
 * text copy. Every customer-supplied string (name, address, note, item titles) goes through `esc` before it reaches
 * the HTML; the text copy is plain text and needs no escaping. The shop's phone and email are passed in: the worker
 * reads the Owner's Store details once a run, and a value not saved yet prints as its default ("... to be confirmed"),
 * so it stays identifiable.
 */

export type RenderedEmail = { subject: string; html: string; text: string };
/** The shop's phone and email as the customer emails print them (Store details). */
export type ShopContact = Pick<StoreDetails, "phone" | "email">;
/** The shop's lines under "Questions": its phone and email, then any extra lines (the outlets). */
const shopLines = (c: ShopContact, extra: readonly string[] = []) => [`Phone: ${c.phone}`, `Email: ${c.email}`, ...extra].join("\n");

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** "2026-12-03" → "Thu 3 Dec 2026" (the stored value is a Singapore calendar day). */
function day(iso: string | null): string | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d).replace(",", "");
}

function paidOn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Singapore" }).format(d) + " (Singapore time)";
}

const itemName = (i: OrderEmailPayload["items"][number]) => [i.title, i.code ?? i.size, i.preOrder ? "pre-order" : null].filter(Boolean).join(", ");
/** No day yet on an order with a pre-order: the shop arranges it when the item arrives (pre-order design). */
const PRE_ORDER_DAY = "We'll contact you to arrange the day when your pre-order item arrives";

const addressLines = (a: OrderEmailAddress): string[] =>
  [
    a.recipient,
    [a.street, a.building].filter(Boolean).join(", "),
    a.unit,
    a.postalCode ? `Singapore ${a.postalCode}` : null,
    a.phone ? `Phone ${a.phone}` : null,
  ].filter((x): x is string => !!x);

/** The "how you get it" block as label/value rows (values are plain; the HTML side escapes them). */
function fulfilmentRows(p: OrderEmailPayload, audience: "customer" | "owner"): { label: string; lines: string[] }[] {
  const f = p.fulfilment;
  const when = [day(f.date), f.window].filter(Boolean).join(", ");
  if (f.method === "COLLECTION") {
    const rows = [{ label: "Collect in store", lines: [when || (p.preOrder ? PRE_ORDER_DAY : "Date and time to be confirmed")] }];
    // The outlet the shopper chose at checkout (outlets design, decision 5), with its address and opening hours. An
    // email queued before that (no collectFrom) lists the outlets instead.
    const at = p.collectFrom;
    if (at) rows.push({ label: "Collect from", lines: [at.name, at.address, ...at.hours] });
    else if (audience === "customer" && p.outlets?.length) rows.push({ label: "Collect from", lines: ["One of our outlets:", ...p.outlets] });
    return rows;
  }
  return [
    { label: "Delivery", lines: [when || (p.preOrder ? PRE_ORDER_DAY : "Date and time to be confirmed")] },
    { label: "Deliver to", lines: addressLines(f.address) },
  ];
}

const th = "text-align:left;padding:6px 8px 6px 0;border-bottom:1px solid #cccccc;font-weight:bold;";
const td = "padding:6px 8px 6px 0;border-bottom:1px solid #eeeeee;vertical-align:top;";
const num = "text-align:right;white-space:nowrap;";

type Audience = "customer" | "owner";

/**
 * The member discount row (memberships design, "On the order"), or null without one: the customer sees the rate, the
 * owner the code as well, so a staff member reading the email can find the member.
 */
function memberRow(p: OrderEmailPayload, audience: Audience): { label: string; value: string } | null {
  const m = p.memberDiscount;
  if (!m) return null;
  return {
    label: audience === "owner" ? `Member discount, code ${m.code} (${m.ratePercent}%)` : `Member discount (${m.ratePercent}%)`,
    value: `−${formatPrice(m.cents)}`,
  };
}

function itemsHtml(p: OrderEmailPayload, audience: Audience): string {
  const rows = p.items
    .map(
      (i) =>
        `<tr><td style="${td}">${esc(itemName(i))}</td><td style="${td}${num}">${i.qty}</td><td style="${td}${num}">${formatPrice(i.unitCents)}</td><td style="${td}${num}">${formatPrice(i.lineCents)}</td></tr>`,
    )
    .join("");
  const member = memberRow(p, audience);
  const total = (label: string, cents: number, bold = false) =>
    `<tr><td colspan="3" style="padding:4px 8px 4px 0;${num}${bold ? "font-weight:bold;" : ""}">${label}</td><td style="padding:4px 0;${num}${bold ? "font-weight:bold;" : ""}">${formatPrice(cents)}</td></tr>`;
  return (
    `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;font-size:15px;">` +
    `<tr><th style="${th}">Item</th><th style="${th}${num}">Qty</th><th style="${th}${num}">Each</th><th style="${th}${num}">Total</th></tr>` +
    rows +
    total("Subtotal", p.subtotalCents) +
    (member
      ? `<tr><td colspan="3" style="padding:4px 8px 4px 0;${num}">${esc(member.label)}</td><td style="padding:4px 0;${num}">${esc(member.value)}</td></tr>`
      : "") +
    total("Delivery", p.deliveryFeeCents) +
    total("Total", p.totalCents, true) +
    `</table>`
  );
}

function itemsText(p: OrderEmailPayload, audience: Audience): string {
  const lines = p.items.map((i) => `- ${itemName(i)}: ${i.qty} x ${formatPrice(i.unitCents)} = ${formatPrice(i.lineCents)}`);
  const member = memberRow(p, audience);
  return [
    ...lines,
    "",
    `Subtotal: ${formatPrice(p.subtotalCents)}`,
    ...(member ? [`${member.label}: ${member.value}`] : []),
    `Delivery: ${formatPrice(p.deliveryFeeCents)}`,
    `Total: ${formatPrice(p.totalCents)}`,
  ].join("\n");
}

type Block = { heading?: string; lines: string[] } | "items";

/** One layout for every email: a title, then blocks (paragraphs, labelled blocks, the items table), written to HTML and text. */
function layout(title: string, p: OrderEmailPayload | null, blocks: Block[], audience: Audience = "customer"): { html: string; text: string } {
  const para = "margin:0 0 12px 0;";
  const heading = "margin:20px 0 6px 0;font-size:16px;";
  const parts: string[] = [];
  const texts: string[] = [title, ""];
  for (const b of blocks) {
    if (b === "items") {
      if (!p) continue;
      parts.push(`<h2 style="${heading}">Items</h2>`, itemsHtml(p, audience));
      texts.push("Items", itemsText(p, audience), "");
      continue;
    }
    if (b.heading) {
      parts.push(`<h2 style="${heading}">${esc(b.heading)}</h2>`);
      texts.push(b.heading);
    }
    // Line breaks inside a paragraph: each line escaped on its own, then joined with <br> (some mail apps ignore pre-wrap).
    parts.push(...b.lines.map((l) => `<p style="${para}">${l.split("\n").map(esc).join("<br>")}</p>`));
    texts.push(...b.lines, "");
  }
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head>` +
    `<body style="margin:0;padding:16px;background:#ffffff;color:#111111;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;">` +
    `<div style="max-width:560px;margin:0 auto;"><h1 style="margin:0 0 16px 0;font-size:20px;">${esc(title)}</h1>${parts.join("")}</div></body></html>`;
  return {
    html,
    text:
      texts
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim() + "\n",
  };
}

function confirmation(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const blocks: Block[] = [
    { lines: [`Hi ${p.customer.name},`, `Thank you for your order. We have your payment of ${formatPrice(p.totalCents)} and are getting your order ready.`] },
    "items",
    ...fulfilmentRows(p, "customer").map((r) => ({ heading: r.label, lines: [r.lines.join("\n")] })),
    ...(p.customerNote ? [{ heading: "Your note", lines: [p.customerNote] }] : []),
    {
      heading: "Questions about your order",
      lines: [`Contact us and quote ${p.number}.`, shopLines(c, p.outlets ?? []), SHOP_NAME],
    },
  ];
  const { html, text } = layout(`Your order ${p.number} is confirmed`, p, blocks);
  return { subject: `Your order ${p.number} is confirmed`, html, text };
}

function ownerNew(p: OrderEmailPayload): RenderedEmail {
  const c = p.customer;
  const paid =
    p.paidCents === undefined
      ? `Paid ${formatPrice(p.totalCents)} on ${paidOn(p.paidAt)}.`
      : p.paidCents === null
        ? `A payment came in on ${paidOn(p.paidAt)}, but its amount couldn't be read. Order total ${formatPrice(p.totalCents)}.`
        : `Paid ${formatPrice(p.paidCents)} on ${paidOn(p.paidAt)}.${p.paidCents === p.totalCents ? "" : ` Order total ${formatPrice(p.totalCents)}.`}`;
  const blocks: Block[] = [
    { lines: [paid] },
    ...(p.reviewReason ? [{ heading: "Needs a look", lines: [p.reviewReason] }] : []),
    "items",
    { heading: "Customer", lines: [[c.name, c.email, c.phone].filter(Boolean).join("\n")] },
    ...fulfilmentRows(p, "owner").map((r) => ({ heading: r.label, lines: [r.lines.join("\n")] })),
    ...(p.customerNote ? [{ heading: "Customer note", lines: [p.customerNote] }] : []),
  ];
  // A flag raised on an order (paid twice, say) is not a new order: the subject says it needs a look.
  const title = p.reviewFor ? `Order ${p.number} needs a look` : `New order ${p.number}`;
  const { html, text } = layout(title, p, blocks, "owner");
  return { subject: title, html, text };
}

function paidLate(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const paid = p.paidCents === undefined || p.paidCents === null ? p.totalCents : p.paidCents;
  const blocks: Block[] = [
    {
      lines: [
        `Hi ${p.customer.name},`,
        p.lateBecause === "cancelled"
          ? `We received your payment of ${formatPrice(paid)} for order ${p.number} after the order had been cancelled. We'll refund your payment.`
          : `We received your payment of ${formatPrice(paid)} for order ${p.number} after its hold had ended, and by then some of its items had sold. We'll refund your payment.`,
      ],
    },
    {
      heading: "Questions",
      lines: [`Contact us and quote ${p.number}.`, shopLines(c), SHOP_NAME],
    },
  ];
  const title = `We received your payment for ${p.number}`;
  const { html, text } = layout(title, p, blocks);
  return { subject: title, html, text };
}

/** The "questions" block every customer email ends with: the order number to quote and the shop's details. */
const contactBlock = (p: OrderEmailPayload, c: ShopContact): Block => ({
  heading: "Questions about your order",
  lines: [`Contact us and quote ${p.number}.`, shopLines(c), SHOP_NAME],
});

function readyForCollection(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const blocks: Block[] = [
    { lines: [`Hi ${p.customer.name},`, `Your order ${p.number} is ready. Please bring your order number when you collect it.`] },
    ...fulfilmentRows(p, "customer").map((r) => ({ heading: r.label, lines: [r.lines.join("\n")] })),
    "items",
    contactBlock(p, c),
  ];
  const title = `Your order ${p.number} is ready for collection`;
  const { html, text } = layout(title, p, blocks);
  return { subject: title, html, text };
}

function outForDelivery(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const blocks: Block[] = [
    { lines: [`Hi ${p.customer.name},`, `Your order ${p.number} has left the shop and is on its way to you.`] },
    ...fulfilmentRows(p, "customer").map((r) => ({ heading: r.label, lines: [r.lines.join("\n")] })),
    "items",
    contactBlock(p, c),
  ];
  const title = `Your order ${p.number} is out for delivery`;
  const { html, text } = layout(title, p, blocks);
  return { subject: title, html, text };
}

function preOrderArrived(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const how = p.fulfilment.method === "COLLECTION" ? "collection" : "delivery";
  const blocks: Block[] = [
    {
      lines: [
        `Hi ${p.customer.name},`,
        `Good news: the pre-order item in your order ${p.number} has arrived, so your whole order is ready to go. Please reply to this email or contact us to arrange a day for ${how}.`,
      ],
    },
    "items",
    contactBlock(p, c),
  ];
  const title = `Your pre-order has arrived (order ${p.number})`;
  const { html, text } = layout(title, p, blocks);
  return { subject: title, html, text };
}

/**
 * What the cancelled email says about money: what was refunded already, what is still to come, or that nothing was
 * charged. An email queued before `refundableCents` existed reads as nothing refunded yet.
 */
function cancelledMoney(p: OrderEmailPayload): string {
  const paid = p.paidCents ?? 0;
  if (paid <= 0) return "It wasn't paid, so nothing was charged.";
  const owed = Math.min(paid, Math.max(0, p.refundableCents ?? paid));
  const done = paid - owed;
  const how = "Refunds go back to the way you paid.";
  if (done === 0) return `We'll refund the ${formatPrice(paid)} you paid. ${how}`;
  if (owed === 0) return `We've refunded ${formatPrice(done)}. ${how}`;
  return `We've refunded ${formatPrice(done)}. We'll refund the remaining ${formatPrice(owed)}. ${how}`;
}

function cancelled(p: OrderEmailPayload, c: ShopContact): RenderedEmail {
  const money = cancelledMoney(p);
  const blocks: Block[] = [{ lines: [`Hi ${p.customer.name},`, `We have cancelled your order ${p.number}. ${money}`] }, "items", contactBlock(p, c)];
  const title = `Your order ${p.number} has been cancelled`;
  const { html, text } = layout(title, p, blocks);
  return { subject: title, html, text };
}

/** The owner's notice doesn't print the shop's own contact details; the customer emails do. */
const RENDER: Record<OrderEmailTemplate, (p: OrderEmailPayload, c: ShopContact) => RenderedEmail> = {
  [ORDER_CONFIRMATION_TEMPLATE]: confirmation,
  [ORDER_NEW_OWNER_TEMPLATE]: ownerNew,
  [ORDER_PAID_LATE_TEMPLATE]: paidLate,
  [READY_FOR_COLLECTION_TEMPLATE]: readyForCollection,
  [OUT_FOR_DELIVERY_TEMPLATE]: outForDelivery,
  [PRE_ORDER_ARRIVED_TEMPLATE]: preOrderArrived,
  [ORDER_CANCELLED_TEMPLATE]: cancelled,
};

export const isOrderEmailTemplate = (t: string): t is OrderEmailTemplate => Object.hasOwn(RENDER, t);

export function renderEmail(template: OrderEmailTemplate, payload: OrderEmailPayload, contact: ShopContact): RenderedEmail {
  if (!isOrderEmailTemplate(template)) throw new Error(`Unknown email template: ${String(template).slice(0, 40)}`);
  return RENDER[template](payload, contact);
}

// ── The shop's security email ──

const isAlert = (p: unknown): p is SignInAlertPayload => {
  const a = p as Partial<SignInAlertPayload> | null;
  return (
    !!a &&
    typeof a.role === "string" &&
    typeof a.account === "string" &&
    Number.isInteger(a.failures) &&
    Number.isInteger(a.minutes) &&
    typeof a.at === "string"
  );
};

function signInAlert(a: SignInAlertPayload): RenderedEmail {
  const title = `Several failed sign-ins for the ${a.role} account ${a.account}`;
  const at = new Date(a.at);
  const when = Number.isNaN(at.getTime())
    ? ""
    : ` The last one was at ${new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        timeZone: "Asia/Singapore",
      })
        .format(at)
        .replace(" at ", ", ")} (Singapore time).`;
  const { html, text } = layout(title, null, [
    {
      lines: [
        `Someone typed ${a.failures} wrong passwords or codes in ${a.minutes} minutes for the ${a.role} account ${a.account}.${when}`,
        `Sign-in for this account is paused until ${a.minutes} minutes after the last failed try. Other accounts aren't affected.`,
        "If it was someone on your team who forgot their password, send them a reset link from Users & roles. If it wasn't, someone may be guessing the password: send a reset link anyway, and for a Staff account tick Require it under two-factor. The audit log lists each block as auth.login_blocked.",
        "We send this at most once an hour for each account.",
      ],
    },
  ]);
  return { subject: title, html, text };
}

/** Every template the outbox can send: the order emails and the security email. */
export const isEmailTemplate = (t: string): boolean => isOrderEmailTemplate(t) || t === SIGN_IN_ALERT_TEMPLATE;

/** Renders an outbox row: an order email from its order payload, or the security email from its alert payload. Throws for anything else. */
export function renderOutboxEmail(template: string, payload: unknown, contact: ShopContact): RenderedEmail {
  if (template === SIGN_IN_ALERT_TEMPLATE) {
    if (!isAlert(payload)) throw new Error("Unreadable sign-in alert payload");
    return signInAlert(payload);
  }
  if (!isOrderEmailTemplate(template)) throw new Error(`Unknown email template: ${String(template).slice(0, 40)}`);
  return renderEmail(template, payload as OrderEmailPayload, contact);
}
