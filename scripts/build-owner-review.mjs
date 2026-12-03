// Builds docs/owner-review/coral-fanatics-review.html: one standalone page for the
// shop owner with the screens, the decisions still open and the draft policies.
// Screenshots and fonts are embedded, so the file opens on a phone with no server
// and makes no network requests. Run: npm run owner-review
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import * as prettier from "prettier";

const root = path.resolve(import.meta.dirname, "..");
const outFile = path.join(root, "docs/owner-review/coral-fanatics-review.html");

// ---------- helpers ----------
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline marks: **bold**, `code`, _italic_. Bold with "to be confirmed" is highlighted. */
function inline(text) {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, (_, inner) => (/to be confirmed/i.test(inner) ? `<mark class="tbc">${inner}</mark>` : `<strong>${inner}</strong>`));
  s = s.replace(/(^|[\s(])_([^_]+)_(?=[\s.,)]|$)/g, "$1<em>$2</em>");
  return s;
}

/**
 * Words the file must never contain, not even by chance inside an embedded picture or font (base64 can spell "AI"
 * between two symbols). The build checks the finished file against it.
 */
const FORBIDDEN = /claude|anthropic|openai|generated|generator|\bAI\b/i;

const imageCache = new Map();
/** Downscale and re-encode a screenshot to JPEG; very tall pages are cut at maxHeight. */
async function shot(rel, kind) {
  const key = `${rel}|${kind}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const file = path.join(root, rel);
  const width = kind === "phone" ? 600 : 1200;
  const maxHeight = kind === "phone" ? 2600 : 2400;
  const meta = await sharp(file).metadata();
  const scale = Math.min(1, width / meta.width);
  const cropH = Math.min(meta.height, Math.round(maxHeight / scale));
  // Quality 74 as in version 1; a neighbouring quality only when the encoding happens to spell a word FORBIDDEN catches.
  let uri;
  for (const quality of [74, 73, 75, 72, 76, 71, 77]) {
    const buf = await sharp(file)
      .extract({ left: 0, top: 0, width: meta.width, height: cropH })
      .resize({ width: Math.min(width, meta.width) })
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();
    uri = `data:image/jpeg;base64,${buf.toString("base64")}`;
    if (!FORBIDDEN.test(uri)) break;
  }
  imageCache.set(key, uri);
  return uri;
}

/** A font as a quoted CSS url: a chance word in its base64 has a letter written as a CSS escape (\\49 for I). */
async function font(rel) {
  const buf = await readFile(path.join(root, rel));
  const uri = `data:font/woff2;base64,${buf.toString("base64")}`;
  const g = new RegExp(FORBIDDEN.source, "gi");
  return `"${uri.replace(g, (m) => `${m[0]}\\${m.charCodeAt(1).toString(16)} ${m.slice(2)}`)}"`;
}

// ---------- what's built ----------
const D = "docs/design";
const V2 = `${D}/owner-review-v2`;
const built = [
  {
    group: "The shop",
    sections: [
      {
        title: "Home page",
        lines: [
          "Dark navy on every page, gold buttons, and your real photos. The opening shows the newest coral on sale that has a photo.",
          "“Just landed” lists the newest corals with photos, so the page updates itself as staff add stock.",
          "Both outlets are in the Visit block and the footer, with their addresses and hours.",
        ],
        shots: [
          [`${D}/phase4-baseline/home-phone.png`, "phone", "Home page on a phone"],
          [`${D}/phase4-baseline/home-desktop.png`, "desktop", "Home page on a computer"],
        ],
      },
      {
        title: "A coral’s page",
        lines: [
          "Each coral is one piece with its own ID, such as CF-SPS-0144. The page says which outlet it is at (“At Yishun”).",
          "Under the price: collect from either outlet, or delivery at S$15, free from S$200.",
          "Once a piece is sold it shows as sold and can’t be bought twice.",
        ],
        shots: [
          [`${D}/phase6/16-shop-coral-phone.jpg`, "phone", "Coral page on a phone"],
          [`${D}/phase6/16-shop-coral-desktop.jpg`, "desktop", "Coral page on a computer"],
        ],
      },
      {
        title: "A product’s page",
        lines: [
          "Equipment and additives have sizes, each with its own price and stock.",
          "The page says where it is in stock (“In stock at Changi Road, Yishun”). Empty sections are left out.",
        ],
        shots: [
          [`${D}/phase4-baseline/skimmer-page-phone.png`, "phone", "Product page on a phone"],
          [`${D}/phase4-baseline/skimmer-page-desktop.png`, "desktop", "Product page on a computer"],
        ],
      },
      {
        title: "Search and the outlet filter",
        lines: [
          "Shoppers can narrow search results and listings to one outlet: All outlets, Changi Road or Yishun.",
          "Results list the newest first. Coral cards say where each piece is.",
        ],
        shots: [
          [`${D}/phase4-baseline/search-phone.png`, "phone", "Search with outlet filter on a phone"],
          [`${D}/phase6/15-shop-equipment-yishun-desktop.jpg`, "desktop", "Equipment filtered to Yishun"],
        ],
      },
    ],
  },
  {
    group: "The bag and checkout",
    sections: [
      {
        title: "Bag",
        lines: ["The bag keeps prices and stock up to date. If something sells while it is in a bag, the shopper is told plainly."],
        shots: [[`${D}/phase4-baseline/bag-phone.png`, "phone", "The bag on a phone"]],
      },
      {
        title: "Held for you while you pay",
        lines: [
          "When a shopper goes to pay, their items are held for 15 minutes and nobody else can buy them. The panel counts down.",
          "Pay now opens HitPay (PayNow or card). An order is marked paid only when HitPay confirms the payment to us.",
          "If the time runs out, the items go back on sale.",
        ],
        shots: [
          [`${D}/phase5/2-hold-panel-phone.jpg`, "phone", "Hold panel on a phone"],
          [`${D}/phase5/2-hold-panel-desktop.jpg`, "desktop", "Hold panel on a computer"],
        ],
      },
      {
        title: "Collection outlet and delivery fee",
        lines: [
          "For collection, checkout now asks “Collect from”: Changi Road or Yishun. The days and time windows follow that outlet’s hours, so Yishun offers no Sundays.",
          "Delivery is S$15, free when the items total S$200 or more. Checkout shows “Add S$X more for free delivery”.",
        ],
        shots: [
          [`${V2}/1-checkout-collect-from-phone.jpg`, "phone", "Collect from, Yishun chosen, on a phone"],
          [`${V2}/1-checkout-collect-from-desktop.jpg`, "desktop", "Checkout with Collect from on a computer"],
          [`${V2}/2-checkout-delivery-fee-phone.jpg`, "phone", "Delivery fee and how much more for free delivery, on a phone"],
          [`${V2}/2-checkout-delivery-fee-desktop.jpg`, "desktop", "Checkout with delivery on a computer"],
        ],
      },
      {
        title: "Order emails",
        lines: [
          "The customer gets an email when the order is paid, when it is ready for collection or out for delivery, and if it is cancelled.",
          "The confirmation lists the items, the collection time and outlet (or the delivery address), and how to reach you. Your phone and email show “to be confirmed” until you send them.",
          "The new-order email to you is sent once the shop’s email address is saved in Settings → Notifications (decision 12).",
        ],
        layout: "grid",
        shots: [
          [`${V2}/8a-order-confirmation-email.jpg`, "phone", "Order confirmed"],
          [`${V2}/8b-ready-for-collection-email.jpg`, "phone", "Ready for collection"],
          [`${V2}/8c-out-for-delivery-email.jpg`, "phone", "Out for delivery"],
          [`${V2}/8d-order-cancelled-email.jpg`, "phone", "Order cancelled"],
        ],
      },
    ],
  },
  {
    group: "The admin",
    sections: [
      {
        title: "Overview",
        lines: [
          "What needs doing today: collections and deliveries to prepare, orders that need a look, low stock, and corals without a photo.",
          "Sales for today, 7 days and 30 days. Staff don’t see sales figures unless you turn on “View revenue” for them.",
        ],
        shots: [
          [`${D}/phase6/1-overview-phone.jpg`, "phone", "Overview on a phone"],
          [`${D}/phase6/1-overview-desktop.jpg`, "desktop", "Overview on a computer"],
        ],
      },
      {
        title: "Orders",
        lines: [
          "Tabs for To fulfil, Today’s collections, Today’s deliveries, Awaiting payment and Needs review, with an outlet filter.",
          "One button moves an order to its next step (“Mark preparing”, “Mark ready for collection”…). The customer is emailed when it is ready or on its way.",
          "Only you can cancel a paid order or record a refund.",
        ],
        shots: [
          [`${D}/phase6/13-order-collection-moves-phone.jpg`, "phone", "An order on a phone"],
          [`${D}/phase6/2-orders-list-desktop.jpg`, "desktop", "Orders list on a computer"],
        ],
      },
      {
        title: "Packing slip",
        lines: ["No prices. Each item with its coral ID or size, a tick box, and which outlet it comes from.", "It prints white with black text."],
        shots: [[`${D}/phase6/4-packing-slip-desktop.jpg`, "desktop", "Packing slip"]],
      },
      {
        title: "Customers",
        lines: [
          "Every customer with their orders and total spent. Staff see names and phone numbers only.",
          "For privacy requests (PDPA), you can export everything held about a customer, or anonymise them.",
        ],
        shots: [
          [`${D}/phase6/6-customer-detail-phone.jpg`, "phone", "A customer on a phone"],
          [`${D}/phase6/5-customers-list-desktop.jpg`, "desktop", "Customers list on a computer"],
        ],
      },
      {
        title: "Reports",
        lines: [
          "Sales, sales by section, livestock, stock value and payments, for any range of dates. Each one exports to Excel.",
          "Plain tables, no charts. We can add a chart later if you’d like one.",
        ],
        shots: [[`${D}/phase6/7-reports-desktop.jpg`, "desktop", "Reports"]],
      },
      {
        title: "Corals and stock at each outlet",
        lines: [
          "Every coral is at one outlet. Staff can move it with “Move to outlet”.",
          "Counted stock is kept per outlet, with “Move stock” between them. Low stock is checked at each outlet.",
        ],
        shots: [
          [`${D}/phase6/14-livestock-outlets-phone.jpg`, "phone", "Livestock with outlets on a phone"],
          [`${D}/phase6/12-inventory-outlets-desktop.jpg`, "desktop", "Stock by outlet"],
        ],
      },
      {
        title: "Adding a coral",
        lines: [
          "New coral: take or choose photos, pick the species, choose the outlet and set the price. The coral ID is given when you save.",
          "Save as draft to check it later, or Publish now to put it on the shop.",
        ],
        shots: [
          [`${V2}/7-new-coral-phone.jpg`, "phone", "New coral on a phone"],
          [`${V2}/7-new-coral-desktop.jpg`, "desktop", "New coral on a computer"],
        ],
      },
      {
        title: "Settings and Outlets",
        lines: [
          "Settings: what Staff may do, who gets the shop’s order emails, and whether the HitPay keys are set.",
          "Settings → Outlets: add an outlet, edit its address and hours, or close it. Shoppers see the change within seconds.",
        ],
        shots: [
          [`${D}/phase6/11-outlets-phone.jpg`, "phone", "Outlets on a phone"],
          [`${D}/phase6/8-settings-desktop.jpg`, "desktop", "Settings"],
        ],
      },
      {
        title: "Product editor",
        lines: [
          "One page per product: name, category, brand, photos, sizes with their own price and stock, care details and specifications.",
          "Stock is shown for each size at each outlet, with Adjust and Move.",
        ],
        shots: [
          [`${V2}/6-product-editor-phone.jpg`, "phone", "Product editor on a phone"],
          [`${V2}/6-product-editor-desktop.jpg`, "desktop", "Product editor on a computer"],
        ],
      },
      {
        title: "Products → Import",
        lines: [
          "Start from the template, fill it in Excel and save it as CSV. Choosing the file checks every row and shows what each one will become.",
          "Nothing is saved until you press Import, and every product is saved as a draft, so you can check it before it goes on sale.",
        ],
        shots: [
          [`${V2}/4-import-preview-phone.jpg`, "phone", "Import, the checked file, on a phone"],
          [`${V2}/4-import-preview-desktop.jpg`, "desktop", "Import with the file checked, on a computer"],
        ],
      },
      {
        title: "Help",
        lines: [
          "Help in the admin has the daily guide for staff (signing in, adding a coral, orders, stock) and the owner’s guide for you (staff, settings, refunds, reports).",
          "Staff see only the daily guide.",
        ],
        shots: [
          [`${V2}/5-help-phone.jpg`, "phone", "Help on a phone"],
          [`${V2}/5-help-desktop.jpg`, "desktop", "Help on a computer"],
        ],
      },
    ],
  },
];

// ---------- decisions ----------
const decisions = [
  {
    group: "Policies",
    items: [
      [
        "How long a paid order waits to be collected",
        "7 days after the day the customer chose. After that we contact them. Also: what happens to uncollected livestock after that?",
        "It goes in the delivery and collection policy.",
      ],
      ["How soon a dead-on-arrival photo must reach you", "Within 2 hours of delivery.", "Shown at checkout and in the livestock guarantee."],
      [
        "What the livestock guarantee gives",
        "Store credit or a refund for that animal’s price. Is the delivery fee included?",
        "Customers will ask, so the policy should say.",
      ],
      ["Returning unopened dry goods", "Within 7 days of delivery or collection.", "Returns and refunds policy."],
      ["Reporting a faulty or damaged item", "Within 7 days, with a photo. After that, the brand’s warranty applies.", "Returns and refunds policy."],
      [
        "Delivery fee on a change-of-mind return",
        "The draft doesn’t say. We suggest it isn’t refunded, except when we cancel an order.",
        "Customers ask this.",
      ],
      [
        "Items that can’t be returned",
        "Opened additives, food and chemicals. Livestock can’t be returned for a change of mind.",
        "Add anything else you don’t take back.",
      ],
      [
        "How long records are kept",
        "Orders 5 years, copies of emails 12 months, staff sign-in and change records 2 years.",
        "The privacy notice must state it.",
      ],
      ["Data Protection Officer", "Name and contact email still to be decided.", "Singapore’s PDPA requires one, with a public contact."],
      ["The legal name of the business", "“Legal entity to be confirmed” in the terms of sale.", "The terms must say who is selling."],
      [
        "Acclimatisation steps",
        "Generic hobby steps: float 15–20 minutes, add tank water over 30–45 minutes, lights low.",
        "Please send your own method. Separate steps for corals (a dip) and for fish may help.",
      ],
    ],
  },
  {
    group: "Shop details",
    items: [
      [
        "The shop’s email address",
        "Not set. New-order emails to you can’t be sent until it is, and customers see it in their confirmation.",
        "Needed before launch. Please also save it in Settings → Notifications.",
      ],
      ["The address order emails come from", "We suggest orders@coralfanatics.com.sg.", "Needed before launch."],
      ["Shop phone number, and whether it takes WhatsApp", "“Phone to be confirmed”.", "Shown in the footer, emails and policies."],
      ["Instagram, Facebook or other links", "Hidden until you send them.", "Shown in the footer."],
      ["Delivery days, time windows and areas", "“Delivery days to be confirmed”. Windows are a layout only.", "Shoppers choose these at checkout."],
      ["How livestock is delivered", "Our own driver, or a courier?", "Decides the delivery days and what the policy promises."],
      [
        "Where numbering starts",
        "Orders from CF-10001, coral IDs from 0001 for each code (SPS, LPS, SFT).",
        "If your tanks or racks are already numbered, IDs can follow them.",
      ],
      [
        "Fish and invertebrates",
        "Sold by quantity with a “representative photo” label, unless a piece has its own ID.",
        "Unique fish and inverts with IDs aren’t sold online yet. Should they be?",
      ],
      [
        "Sales in the shop",
        "No till link. Staff use “Mark sold in store” on a coral, or record a sale on a product.",
        "Tell us if you use a till system we should connect.",
      ],
      [
        "What Staff may do",
        "Staff can publish, can’t see sales, and can’t change a price once an item has been on sale. You can change this in Settings.",
        "Default from the plan.",
      ],
      [
        "More photos",
        "Still needed: more equipment and additives, the shop inside and the team, a wide photo for the home page, and the skimmer without a watermark.",
        "Real photos only. Missing ones show a grey box.",
      ],
      ["Logo file", "We use a cut-out of your logo for now.", "A vector file (SVG, EPS or PDF) prints and scales cleanly."],
      ["Our Story text", "A neutral draft, marked as draft.", "We’d like to write it with you."],
      [
        "Accounts in the shop’s name",
        "HitPay (live), Resend for emails, the server, and Cloudflare. Also: which Vodien account holds the email, and the UEN.",
        "All accounts belong to the shop, not to us.",
      ],
      ["Your product list", "Test products for now.", "Send a spreadsheet or we’ll send the import template."],
    ],
  },
  {
    group: "Design decisions",
    items: [
      [
        "Two unpaid orders at a time",
        "A visitor or email can have 2 orders waiting for payment. Phones on one mobile network sometimes share an address, so they may share this limit for up to 15 minutes.",
        "Rare at this shop’s traffic. Keep it?",
      ],
      [
        "Sign-in pause after 10 wrong tries",
        "The account pauses for 15 minutes and you get an email. Someone who knows a staff email could keep that one account paused.",
        "Other accounts are unaffected. Keep it?",
      ],
      ["Who may add or close outlets", "Only you (the Owner).", "Should Staff be able to?", "Owner only. Staff can’t add or close outlets."],
      [
        "What Anonymise keeps",
        "Order amounts and items, staff notes on orders, cancel and refund notes, and the security log’s IP address on order rows.",
        "Kept as the shop’s records. Agree?",
      ],
      [
        "Warning near the end of a hold",
        "“Under two minutes left. Finish paying to keep these items.” (HitPay’s page closes 2 minutes before the hold ends.)",
        "Change the words if you like.",
      ],
      [
        "Collection days",
        "The next six days the outlet is open, each split into two windows (Changi 12–4pm and 4–8pm, Yishun 12–4pm and 4–7pm). Same day until 2 hours before a window ends.",
        "Easy to change.",
      ],
      [
        "Soft corals page words",
        "“Soft corals and mushrooms, including Ricordea, Rhodactis and Discosoma, sold piece by piece.”",
        "The page will hold leathers and other soft corals too.",
      ],
      ["Capital letters in coral names", "“SPS Corals”, “LPS Corals”, “Soft corals”.", "Or “Soft Corals” to match?"],
      ["Home page picks", "Chosen by rule: the newest coral with a photo.", "Hand-picking can be added after launch."],
      ["“Photo placeholder” label", "Faint white on the grey box, as approved.", "Brighter would read better. Keep it faint?"],
      ["Corals in the Products list", "They appear there as “Unique”.", "Hide them from Products by default?"],
      ["Bottom tabs on iPad and phone", "Overview, Orders, Livestock and More.", "A different three, if you use another page more."],
      ["HitPay fees in the Payments report", "Read from HitPay’s own record of each payment.", "Please compare with your first real HitPay payout."],
    ],
  },
];

// ---------- policies ----------
async function policiesHtml() {
  const md = await readFile(path.join(root, "docs/policies-draft.md"), "utf8");
  const parts = md.split(/^## /m).slice(1);
  const out = [];
  for (const part of parts) {
    const [titleLine, ...rest] = part.split("\n");
    let html = "";
    let list = null;
    const close = () => {
      if (list) html += `</${list}>`;
      list = null;
    };
    for (const raw of rest) {
      const line = raw.trimEnd();
      if (!line.trim()) {
        close();
        continue;
      }
      if (/^Page: /.test(line)) {
        close();
        html += `<p class="muted">On the website at ${esc(line.slice(6))}</p>`;
        continue;
      }
      if (/^_\[Each open outlet/.test(line)) {
        close();
        html += `<ul><li><strong>Changi Road (Hexacube)</strong>, 160 Changi Road, #B1-04 Hexacube, Singapore 419728. Monday to Sunday, 12pm to 8pm.</li><li><strong>Yishun</strong>, 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday.</li></ul>`;
        continue;
      }
      let m;
      if ((m = line.match(/^### (.*)/))) {
        close();
        html += `<h4>${inline(m[1])}</h4>`;
      } else if ((m = line.match(/^- (.*)/))) {
        if (list !== "ul") {
          close();
          html += "<ul>";
          list = "ul";
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = line.match(/^\d+\. (.*)/))) {
        if (list !== "ol") {
          close();
          html += "<ol>";
          list = "ol";
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = line.match(/^> (.*)/))) {
        close();
        html += `<blockquote>${inline(m[1].replace(/^Draft: to be confirmed by Coral Fanatics\. /, ""))}</blockquote>`;
      } else {
        close();
        html += `<p>${inline(line)}</p>`;
      }
    }
    close();
    // Mark values still open that the draft writes without bold.
    html = html.replace(/(?<!">)2 hours \(to be confirmed\)/g, '<mark class="tbc">2 hours (to be confirmed)</mark>');
    out.push({ title: titleLine.trim(), html });
  }
  return out;
}

// ---------- page ----------
async function figure([rel, kind, alt]) {
  const src = await shot(rel, kind);
  return `<figure class="shot ${kind}"><button type="button" class="zoom" aria-label="Open larger: ${esc(alt)}"><img src="${src}" alt="${esc(alt)}" decoding="async"></button><figcaption>${esc(alt)}</figcaption></figure>`;
}

async function build() {
  const [newsreader, hanken] = await Promise.all([
    font("node_modules/@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2"),
    font("node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2"),
  ]);

  let builtHtml = "";
  for (const g of built) {
    builtHtml += `<h3 class="group">${esc(g.group)}</h3>`;
    for (const s of g.sections) {
      const figs = (await Promise.all(s.shots.map(figure))).join("");
      const many = s.layout === "grid" ? " grid" : s.shots.length > 1 ? " pair" : s.shots[0]?.[1] === "desktop" ? " wide" : "";
      builtHtml += `<section class="card"><h4>${esc(s.title)}</h4>${s.lines
        .map((l) => `<p>${esc(l)}</p>`)
        .join("")}${figs ? `<div class="shots${many}">${figs}</div>` : ""}</section>`;
    }
  }

  let n = 0;
  let answered = 0;
  let decisionsHtml = "";
  for (const g of decisions) {
    decisionsHtml += `<h3 class="group">${esc(g.group)}</h3><ol class="decisions" start="${n + 1}">`;
    for (const [q, now, why, answer] of g.items) {
      n += 1;
      // An answered item keeps its number, so replies by number still match.
      if (answer) {
        answered += 1;
        decisionsHtml += `<li id="d${n}" class="answered"><span class="num">${n}</span><div><p class="q">${esc(q)}</p><p class="now"><span class="label">Answered:</span> ${esc(answer)}</p><p class="why">Nothing more needed.</p></div></li>`;
        continue;
      }
      decisionsHtml += `<li id="d${n}"><span class="num">${n}</span><div><p class="q">${esc(q)}</p><p class="now"><span class="label">Now:</span> ${esc(now)}</p><p class="why">${esc(why)}</p></div></li>`;
    }
    decisionsHtml += `</ol>`;
  }
  const decisionCount = n;
  const openCount = n - answered;

  const policies = await policiesHtml();
  const policiesBlock = policies.map((p) => `<details class="policy"><summary>${esc(p.title)}</summary><div class="body">${p.html}</div></details>`).join("");

  const html = `<!doctype html>
<html lang="en-SG">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Coral Fanatics website: review</title>
<style>
@font-face{font-family:"Newsreader";src:url(${newsreader}) format("woff2");font-weight:200 800;font-display:swap}
@font-face{font-family:"Hanken Grotesk";src:url(${hanken}) format("woff2");font-weight:100 900;font-display:swap}
:root{--bg:#0A1733;--surface:#12224A;--surface2:#182B5A;--line:#2C4070;--field:#5B72A8;--fg:#FFFFFF;--muted:#B9C4DE;--gold:#EBC455;--gold-text:#F0CF6B;--navy:#0A1733;--tbc:#FFB84D}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font-family:"Hanken Grotesk",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.55}
h1,h2,h3,h4{font-family:"Newsreader",Georgia,"Times New Roman",serif;font-weight:500;line-height:1.2;margin:0}
h1{font-size:clamp(2rem,7vw,3rem)}
h2{font-size:clamp(1.6rem,5vw,2.2rem);margin:3.5rem 0 1rem;padding-top:1.5rem;border-top:1px solid var(--line)}
h3.group{font-size:1.35rem;margin:2.2rem 0 .9rem;color:var(--fg)}
h4{font-size:1.25rem;margin-bottom:.5rem}
p{margin:.4rem 0}
a{color:var(--gold-text)}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88em;background:var(--surface2);padding:.05em .3em}
.wrap{max-width:1080px;margin:0 auto;padding:28px 16px 64px}
.brand{color:var(--gold-text);font-weight:600;letter-spacing:.01em;margin-bottom:1.2rem}
.lede{font-size:1.15rem;color:var(--fg);max-width:44rem}
.muted{color:var(--muted)}
.steps{margin:1.2rem 0 0;padding-left:1.3rem;max-width:44rem}
.steps li{margin:.35rem 0}
.next{margin-top:1.4rem;padding:14px 16px;background:var(--surface);border-left:3px solid var(--gold);max-width:44rem}
nav.toc{margin-top:1.6rem;display:flex;flex-wrap:wrap;gap:10px}
nav.toc a{display:inline-block;padding:10px 14px;border:1px solid var(--field);color:var(--fg);text-decoration:none}
nav.toc a.primary{background:var(--gold);color:var(--navy);border-color:var(--gold);font-weight:600}
.card{background:var(--surface);border:1px solid var(--line);padding:18px 16px;margin:0 0 16px}
.card p{color:var(--muted);max-width:44rem}
.shots{display:grid;grid-template-columns:1fr;gap:14px;margin-top:14px}
.shot{margin:0;min-width:0}
.shot .zoom{display:block;width:100%;padding:0;border:1px solid var(--line);background:#050C1E;cursor:zoom-in;overflow:hidden}
.shot img{display:block;width:100%;height:auto;max-height:460px;object-fit:cover;object-position:top}
.shot.phone{max-width:300px}
.shots.grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.shots.grid .shot.phone{max-width:none}
.shot figcaption{font-size:.85rem;color:var(--muted);margin-top:6px}
.zoom:focus-visible,nav.toc a:focus-visible,summary:focus-visible,.lb-close:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
@media (min-width:760px){
  .card{padding:22px 24px}
  .shots.pair{grid-template-columns:minmax(0,1fr) minmax(0,2.6fr);align-items:start}
  .shots.wide .shot{max-width:760px}
  .shots.pair .shot.phone{max-width:none}
  .shots.grid{grid-template-columns:repeat(4,minmax(0,1fr))}
  .shots.grid .shot.phone{max-width:none}
  .shot img{max-height:520px}
}
ol.decisions{list-style:none;margin:0;padding:0}
ol.decisions li{display:flex;gap:14px;background:var(--surface);border:1px solid var(--line);padding:14px 16px;margin-bottom:10px}
ol.decisions .num{flex:0 0 auto;min-width:2.2rem;height:2.2rem;display:flex;align-items:center;justify-content:center;background:var(--gold);color:var(--navy);font-weight:700}
ol.decisions .q{color:var(--fg);font-weight:600;margin-top:.1rem}
ol.decisions .now{color:var(--fg)}
ol.decisions .label{color:var(--gold-text);font-weight:600}
ol.decisions .why{color:var(--muted);font-size:.95rem}
ol.decisions li.answered{background:transparent;border-style:dashed}
ol.decisions li.answered .num{background:transparent;color:var(--gold-text);border:1px solid var(--gold)}
.version{color:var(--muted);font-size:.95rem;margin:-.8rem 0 1.2rem}
.reply{background:var(--surface2);border:1px dashed var(--field);padding:14px 16px;margin:1rem 0 1.4rem;max-width:44rem}
.reply code{background:var(--bg);white-space:nowrap}
details.policy{background:var(--surface);border:1px solid var(--line);margin-bottom:10px}
details.policy summary{cursor:pointer;padding:16px;font-family:"Newsreader",Georgia,serif;font-size:1.25rem;list-style:none;display:flex;justify-content:space-between;gap:12px}
details.policy summary::-webkit-details-marker{display:none}
details.policy summary::after{content:"+";color:var(--gold-text);font-family:"Hanken Grotesk",sans-serif;font-size:1.4rem;line-height:1}
details.policy[open] summary::after{content:"−"}
details.policy .body{padding:0 16px 18px;max-width:46rem}
details.policy h4{font-size:1.1rem;margin:1.2rem 0 .3rem}
details.policy ul,details.policy ol{padding-left:1.3rem;margin:.4rem 0}
details.policy li{margin:.25rem 0}
blockquote{margin:.6rem 0;padding:10px 14px;border-left:3px solid var(--field);background:var(--surface2)}
mark.tbc{background:transparent;color:var(--tbc);font-weight:600;text-decoration:underline dashed;text-underline-offset:3px}
.legend{max-width:44rem}
.closing{margin-top:3rem;padding-top:1.5rem;border-top:1px solid var(--line);color:var(--fg);max-width:44rem}
#lb{position:fixed;inset:0;background:#050C1E;display:none;overflow:auto;z-index:10;padding:56px 12px 24px;-webkit-overflow-scrolling:touch}
#lb.open{display:block}
#lb img{display:block;margin:0 auto;max-width:100%;height:auto}
#lb .lb-close{position:fixed;top:10px;right:12px;background:var(--gold);color:var(--navy);border:0;font:600 16px/1 "Hanken Grotesk",sans-serif;padding:12px 16px;cursor:pointer}
@media print{#lb,nav.toc{display:none}details.policy .body{display:block}}
</style>
</head>
<body>
<div class="wrap">
<header>
<p class="brand">Coral Fanatics</p>
<p class="version">Version 2, 3 Dec 2026</p>
<h1>Your new website: what’s built and what we need from you</h1>
<p class="lede">This page shows the new shop and admin as they are today, the questions we still need you to answer, and the draft policies. It works offline, so you can read it anywhere.</p>
<ol class="steps">
<li>Look through “What’s built”. Tap any picture to see it larger.</li>
<li>Go through “Please decide”. Each item is numbered.</li>
<li>Read the draft policies and mark anything you’d change.</li>
<li>Send us your answers by message or email, by number, for example: “3: yes, 5: 14 days”.</li>
</ol>
<p class="next"><strong>Next step:</strong> we’ll put a test version online so you can try it with test payments. No real money is taken on it.</p>
<nav class="toc" aria-label="On this page"><a href="#built">What’s built</a><a class="primary" href="#decide">Please decide (${openCount})</a><a href="#policies">Draft policies</a></nav>
</header>

<main>
<h2 id="built">What’s built</h2>
<p class="muted legend">These pictures use test products and test orders. The small “Prototype · test data” label in the corner goes when the shop opens.</p>
${builtHtml}

<h2 id="decide">Please decide</h2>
<p class="legend">Each item shows what the site does now, or the draft value. If the current choice is fine, “yes” is enough. Items you’ve answered are marked “Answered” and keep their numbers.</p>
<div class="reply">Reply by number, for example: “3: yes, 5: 14 days, 12: hello@coralfanatics.com.sg”. Skip any you want to talk through and we’ll go over them together.</div>
${decisionsHtml}

<h2 id="policies">Draft policies</h2>
<p class="legend">The five policy pages, as they read on the site today. Values still to be decided are shown <mark class="tbc">like this (to be confirmed)</mark>. Tap a title to open it.</p>
${policiesBlock}
</main>

<p class="closing">Thank you. Send your answers when you’re ready, and we’ll set up the test version for you to try.</p>
</div>

<div id="lb" role="dialog" aria-modal="true" aria-label="Larger picture"><button type="button" class="lb-close">Close</button><img alt=""></div>
<script>
(function(){
var lb=document.getElementById("lb"),big=lb.querySelector("img"),closeBtn=lb.querySelector(".lb-close"),last=null;
function close(){lb.classList.remove("open");big.removeAttribute("src");document.body.style.overflow="";if(last)last.focus();}
document.addEventListener("click",function(e){
  var b=e.target.closest&&e.target.closest(".zoom");
  if(b){var i=b.querySelector("img");last=b;big.src=i.src;big.alt=i.alt;big.style.width=i.closest(".phone")?"min(100%,600px)":"";lb.classList.add("open");lb.scrollTop=0;document.body.style.overflow="hidden";closeBtn.focus();return;}
  if(lb.classList.contains("open")&&(e.target===lb||e.target===closeBtn||e.target===big))close();
});
document.addEventListener("keydown",function(e){if(e.key==="Escape"&&lb.classList.contains("open"))close();});
})();
</script>
</body>
</html>
`;
  await mkdir(path.dirname(outFile), { recursive: true });
  // Formatted so the repository's format check passes on the built file.
  const options = (await prettier.resolveConfig(outFile)) ?? {};
  const formatted = await prettier.format(html, { ...options, filepath: outFile });
  const bad = formatted.match(FORBIDDEN);
  if (bad) throw new Error(`The file contains "${bad[0]}" near: ${formatted.slice(Math.max(0, bad.index - 40), bad.index + 40)}`);
  await writeFile(outFile, formatted);
  const kb = Math.round(Buffer.byteLength(formatted) / 1024);
  console.log(`Wrote ${path.relative(root, outFile)} (${kb} KB, ${decisionCount} decisions of which ${answered} answered, ${imageCache.size} images)`);
}

await build();
