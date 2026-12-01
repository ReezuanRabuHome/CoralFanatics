/**
 * What the checkout journeys need around the app: the fake HitPay (a separate process on port 4010, as standalone)
 * and the background worker (released holds, emails). The app server itself must be started with the same values:
 *
 *   HITPAY_API_BASE=http://localhost:4010  HITPAY_API_KEY=e2e-hitpay-key  HITPAY_WEBHOOK_SALT=e2e-hitpay-salt
 *   HOLD_MINUTES=1  EMAIL_TRANSPORT=log  DATABASE_URL=<the _test database>
 *
 * The key and salt here are test values only (override with HITPAY_API_KEY / HITPAY_WEBHOOK_SALT). Nothing here
 * ever contacts the real HitPay or Resend.
 */
const { spawn } = require("node:child_process");

const HITPAY = {
  apiKey: process.env.HITPAY_API_KEY || "e2e-hitpay-key",
  salt: process.env.HITPAY_WEBHOOK_SALT || "e2e-hitpay-salt",
  port: Number(process.env.FAKE_HITPAY_PORT || 4010),
};

/** Waits for a line on a child's output, or fails with what it printed. */
function waitForLine(child, pattern, what, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`${what} did not start in time:\n${out}`)), timeoutMs);
    const onData = (d) => {
      out += d.toString();
      if (pattern.test(out)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${what} stopped (exit ${code}):\n${out}`));
    });
  });
}

/** Starts the fake HitPay as its own process; its webhooks go to the app at `base`. */
async function startFakeHitPay(base) {
  const child = spawn(process.execPath, ["tests/fakes/hitpay-server.cjs"], {
    env: {
      ...process.env,
      FAKE_HITPAY_PORT: String(HITPAY.port),
      APP_WEBHOOK_URL: `${base}/api/webhooks/hitpay`,
      HITPAY_WEBHOOK_SALT: HITPAY.salt,
      HITPAY_API_KEY: HITPAY.apiKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForLine(child, /Fake HitPay listening/, "The fake HitPay");
  const url = `http://127.0.0.1:${HITPAY.port}`;
  return {
    url,
    /** POST a JSON body to one of the fake's /test routes. */
    async post(path, body = {}) {
      const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return res.json();
    },
    /** The payment requests the shop has created, in order. */
    async paymentRequests() {
      const { requests } = await (await fetch(url + "/test/requests")).json();
      return requests.filter((r) => r.method === "POST" && r.path === "/v1/payment-requests");
    },
    /** The payment request ids the shop has closed (DELETE), in order. */
    async closed() {
      const { requests } = await (await fetch(url + "/test/requests")).json();
      return requests.filter((r) => r.method === "DELETE").map((r) => decodeURIComponent(r.path.split("/").pop()));
    },
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
      }),
  };
}

/** The test database the server uses: required, and refused unless its name ends in _test. */
function testDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test"))
    throw new Error("Set DATABASE_URL to the test database the server was started with (its name ends in _test).");
  return url;
}

/** Starts the worker against the test database, every WORKER_INTERVAL_SECONDS (2 by default here), emails to .emails/. */
async function startWorker() {
  const child = spawn(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "--env-file-if-exists=.env", "--require", "./scripts/server-only-shim.cjs", "scripts/worker.ts"],
    {
      env: { ...process.env, DATABASE_URL: testDatabaseUrl(), WORKER_INTERVAL_SECONDS: process.env.WORKER_INTERVAL_SECONDS || "2", EMAIL_TRANSPORT: "log" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const out = [];
  child.stdout.on("data", (d) => out.push(d.toString()));
  child.stderr.on("data", (d) => out.push(d.toString()));
  await waitForLine(child, /\[worker\] started/, "The worker");
  return {
    output: () => out.join(""),
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill("SIGTERM");
      }),
  };
}

module.exports = { HITPAY, startFakeHitPay, startWorker, testDatabaseUrl };
