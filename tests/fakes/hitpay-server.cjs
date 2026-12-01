#!/usr/bin/env node
/**
 * Fake HitPay for tests and local checkout journeys. Plain Node, no dependencies. Never contacts the real HitPay.
 *
 * Standalone:  FAKE_HITPAY_PORT=4010 APP_WEBHOOK_URL=http://localhost:3000/api/webhooks/hitpay \
 *              HITPAY_WEBHOOK_SALT=... HITPAY_API_KEY=... node tests/fakes/hitpay-server.cjs
 * In-process:  const { url, close } = await require("./hitpay-server.cjs").start({ port, appWebhookUrl, salt, apiKey })
 *
 * API:     POST /v1/payment-requests (form), GET and DELETE /v1/payment-requests/:id   (header X-BUSINESS-API-KEY, 401 if wrong).
 *          After a DELETE the request is closed: its page's buttons answer 409 and take no money.
 * Pages:   GET /checkout/:id (Pay, Fail, Cancel) -> POST /checkout/:id/{pay|fail|cancel} sends a signed event to the app, then 302s to
 *          redirect_url?reference=<id>&status=<completed|failed|canceled>
 * Testing: GET /test/requests, POST /test/reset, POST /test/mode {"mode":"ok"|"down"|"slow"}
 *          down answers 503 on /v1; slow holds /v1 answers for SLOW_MS (default 3000) so a short client timeout trips.
 *          POST /test/webhooks {"hold":true} keeps webhooks back (the payment's status still changes, the redirect still
 *          happens: a webhook that is late); {"hold":false} sends the ones kept back, then sends as usual again.
 *          With "reference":"CF-10001" the hold (or its release) is for that order only, so one order's webhook can be
 *          late for minutes while the others' arrive as usual; a release without a reference leaves those held.
 */
const http = require("node:http");
const crypto = require("node:crypto");

const SLOW_MS = 3000;
const OUTCOMES = {
  pay: { status: "completed", event: "completed" },
  fail: { status: "failed", event: "failed" },
  cancel: { status: "canceled", event: "canceled" },
};

function start({ port = 0, appWebhookUrl, salt, apiKey } = {}) {
  /** @type {Map<string, any>} */
  let payments = new Map();
  let requests = [];
  let mode = "ok";
  let seq = 0;
  let holdWebhooks = false;
  /** Orders (reference numbers) whose webhooks are held back on their own. */
  let holdRefs = new Set();
  let heldBack = [];
  const timers = new Set();

  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", () => resolve(Buffer.concat(chunks)));
    });
  const json = (res, status, obj) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(obj));

  async function sendEvent(p, outcome) {
    if (!appWebhookUrl) return;
    if (holdWebhooks || holdRefs.has(p.reference_number)) return void heldBack.push([p, outcome]);
    const body = {
      id: p.id,
      email: p.email,
      name: p.name,
      amount: p.amount,
      currency: p.currency,
      status: outcome.status,
      reference_number: p.reference_number,
      payments:
        outcome.status === "completed"
          ? [
              {
                id: `pay_${crypto.randomBytes(6).toString("hex")}`,
                status: "succeeded",
                amount: p.amount,
                currency: p.currency,
                refunded_amount: "0.00",
                payment_type: "paynow_online",
                fees: "0.00",
              },
            ]
          : [],
    };
    const raw = Buffer.from(JSON.stringify(body), "utf8");
    const signature = crypto
      .createHmac("sha256", salt || "")
      .update(raw)
      .digest("hex");
    try {
      await fetch(appWebhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "HitPay v2.0",
          "hitpay-signature": signature,
          "hitpay-event-type": outcome.event,
          "hitpay-event-object": "payment_request",
        },
        body: raw,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // the app may be down; the real HitPay would retry later. The redirect still happens.
    }
  }

  const page = (p) => `<!doctype html><meta charset="utf-8"><title>Fake HitPay</title>
<body style="font-family:sans-serif;max-width:32rem;margin:3rem auto">
<h1>Fake HitPay checkout</h1><p>Order ${esc(p.reference_number)}: SGD ${esc(p.amount)} (${esc(p.status)})</p>
<form method="post" action="/checkout/${esc(p.id)}/pay" style="display:inline"><button>Pay</button></form>
<form method="post" action="/checkout/${esc(p.id)}/fail" style="display:inline"><button>Fail</button></form>
<form method="post" action="/checkout/${esc(p.id)}/cancel" style="display:inline"><button>Cancel</button></form></body>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://fake");
    const path = u.pathname;
    const raw = await readBody(req);

    if (path === "/test/requests") return json(res, 200, { requests });
    if (path === "/test/reset" && req.method === "POST") {
      requests = [];
      payments = new Map();
      mode = "ok";
      holdWebhooks = false;
      holdRefs = new Set();
      heldBack = [];
      return json(res, 200, { ok: true });
    }
    if (path === "/test/webhooks" && req.method === "POST") {
      let ask;
      try {
        ask = JSON.parse(raw.toString() || "{}");
      } catch {
        return json(res, 400, { error: "bad json" });
      }
      const hold = ask.hold === true;
      const ref = typeof ask.reference === "string" ? ask.reference : null;
      if (ref && hold) holdRefs.add(ref);
      else if (ref) holdRefs.delete(ref);
      else holdWebhooks = hold;
      // Send what is no longer held: everything not kept back by the global hold or its own order's hold.
      const stillHeld = ([p]) => holdWebhooks || holdRefs.has(p.reference_number);
      const due = heldBack.filter((x) => !stillHeld(x));
      heldBack = heldBack.filter(stillHeld);
      for (const [p, outcome] of due) await sendEvent(p, outcome);
      return json(res, 200, { hold: ref ? holdRefs.has(ref) : holdWebhooks, sent: due.length });
    }
    if (path === "/test/mode" && req.method === "POST") {
      try {
        const m = JSON.parse(raw.toString() || "{}").mode;
        if (!["ok", "down", "slow"].includes(m)) return json(res, 400, { error: "mode must be ok, down or slow" });
        mode = m;
        return json(res, 200, { mode });
      } catch {
        return json(res, 400, { error: "bad json" });
      }
    }

    if (path.startsWith("/v1/")) {
      const form = req.method === "POST" ? Object.fromEntries(new URLSearchParams(raw.toString())) : undefined;
      requests.push({ method: req.method, path, headers: req.headers, form });
      if (mode === "down") return json(res, 503, { message: "Service unavailable" });
      if (mode === "slow") {
        const t = setTimeout(() => {
          timers.delete(t);
          if (!res.destroyed) json(res, 200, {});
        }, SLOW_MS);
        timers.add(t);
        return;
      }
      if (req.headers["x-business-api-key"] !== apiKey) return json(res, 401, { message: "Unauthenticated." });

      if (path === "/v1/payment-requests" && req.method === "POST") {
        if (!/^\d+\.\d{2}$/.test(form.amount || "") || !form.currency) return json(res, 422, { message: "The given data was invalid." });
        const id = `fake_${(++seq).toString().padStart(4, "0")}_${crypto.randomBytes(4).toString("hex")}`;
        const p = {
          id,
          name: form.name || "",
          email: form.email || "",
          amount: form.amount,
          currency: form.currency,
          status: "pending",
          reference_number: form.reference_number || null,
          redirect_url: form.redirect_url || null,
          expiry_date: form.expiry_date || null,
          created_at: new Date().toISOString(),
        };
        payments.set(id, p);
        return json(res, 201, { ...p, url: `http://${req.headers.host}/checkout/${id}` });
      }
      const m = path.match(/^\/v1\/payment-requests\/([^/]+)$/);
      if (m && req.method === "DELETE") {
        const p = payments.get(decodeURIComponent(m[1]));
        if (!p) return json(res, 404, { message: "Not found" });
        p.deleted = true;
        return json(res, 200, { id: p.id, deleted: true });
      }
      if (m && req.method === "GET") {
        const p = payments.get(decodeURIComponent(m[1]));
        if (!p) return json(res, 404, { message: "Not found" });
        return json(res, 200, { ...p, amount: p.amount, url: `http://${req.headers.host}/checkout/${p.id}` });
      }
      return json(res, 404, { message: "Not found" });
    }

    const c = path.match(/^\/checkout\/([^/]+)(?:\/(pay|fail|cancel))?$/);
    if (c) {
      const p = payments.get(decodeURIComponent(c[1]));
      if (!p) return res.writeHead(404).end("Unknown payment request");
      if (!c[2] && req.method === "GET") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(p));
      if (c[2] && req.method === "POST") {
        if (p.deleted) return res.writeHead(409, { "content-type": "text/plain" }).end("This payment request was cancelled by the shop.");
        const outcome = OUTCOMES[c[2]];
        p.status = outcome.status;
        await sendEvent(p, outcome);
        const back = new URL(p.redirect_url || "/", `http://${req.headers.host}`);
        back.searchParams.set("reference", p.id);
        back.searchParams.set("status", outcome.status);
        return res.writeHead(302, { location: back.toString() }).end();
      }
    }
    res.writeHead(404).end("Not found");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((r) => {
            for (const t of timers) clearTimeout(t);
            server.close(() => r());
            server.closeAllConnections();
          }),
      });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  const port = Number(process.env.FAKE_HITPAY_PORT || 4010);
  start({
    port,
    appWebhookUrl: process.env.APP_WEBHOOK_URL,
    salt: process.env.HITPAY_WEBHOOK_SALT,
    apiKey: process.env.HITPAY_API_KEY,
  }).then(({ url }) => console.log(`Fake HitPay listening on ${url}`));
}
