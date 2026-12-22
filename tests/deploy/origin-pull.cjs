/**
 * Cloudflare Authenticated Origin Pulls (launch checklist, security gate), against the real Caddy image with the real
 * deploy/Caddyfile and compose file. Needs Docker, openssl and bash; nothing outside this computer is called.
 *
 *   node tests/deploy/origin-pull.cjs
 *
 * Each case is its own compose project in a temporary copy of deploy/: only Caddy runs, in front of a stand-in app that
 * answers "shop". The site's address is localhost, so Caddy signs its own certificate and never asks Let's Encrypt.
 * The certificates come from deploy/origin-pull-cert.sh, as they do for the shop. The cases run at the same time.
 */
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { X509Certificate } = require("node:crypto");
const { promisify } = require("node:util");

const run = promisify(execFile);
const DEPLOY = path.join(__dirname, "..", "..", "deploy");
const SCRIPT = path.join(DEPLOY, "origin-pull-cert.sh").replaceAll("\\", "/");
// On Windows a bare "bash" can be WSL's: use Git's, as the runbooks do.
const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-origin-pull-"));
const runId = `${process.pid}-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OVERRIDE = `services:
  app:
    image: caddy:2.11
    entrypoint: ["caddy", "respond", "--listen", ":3000", "shop"]
    healthcheck: { disable: true }
  caddy:
    restart: "no"
    ports: !override ["127.0.0.1::80", "127.0.0.1::443"]
`;

/** A copy of deploy/ with test settings, and compose commands for it under a name of its own. */
function project(name, mode, ca) {
  const dir = path.join(root, name);
  fs.cpSync(DEPLOY, dir, { recursive: true });
  for (const f of [".env.production", "db.env"]) fs.copyFileSync(path.join(dir, `${f}.example`), path.join(dir, f));
  const line = mode === null ? "" : `CF_ORIGIN_PULL=${mode}\n`;
  fs.writeFileSync(path.join(dir, ".env"), `CF_IMAGE_TAG=test\nCF_SITE_HOST=localhost\nCF_REDIRECT_HOSTS=\n${line}`);
  fs.writeFileSync(path.join(dir, "override.yml"), OVERRIDE);
  if (ca) {
    fs.mkdirSync(path.join(dir, "origin-pull"), { recursive: true });
    fs.writeFileSync(path.join(dir, "origin-pull", "ca.pem"), ca);
  }
  const args = ["compose", "-p", `cf-origin-pull-${name}-${runId}`, "-f", path.join(dir, "docker-compose.prod.yml"), "-f", path.join(dir, "override.yml")];
  const dc = (...a) => run("docker", [...args, ...a], { cwd: dir });
  return {
    dc,
    async up() {
      await dc("up", "-d", "--no-deps", "app");
      await dc("run", "--rm", "--no-deps", "caddy-volumes");
      await dc("up", "-d", "--no-deps", "caddy");
    },
    async port(inside) {
      return Number((await dc("port", "caddy", String(inside))).stdout.trim().split(":").pop());
    },
    down: () => dc("down", "-v", "--remove-orphans", "-t", "1").catch((e) => console.error(`clean-up of ${name}: ${e.message}`)),
  };
}

/** One request, on a connection of its own: { status, body, location } or { refused: <why> }. */
function ask(port, pair, plain = false) {
  return new Promise((resolve) => {
    const options = { host: "127.0.0.1", port, path: "/api/health", agent: false, timeout: 5000, headers: { Host: "localhost" } };
    if (!plain) Object.assign(options, { servername: "localhost", rejectUnauthorized: false, cert: pair?.cert, key: pair?.key });
    const req = (plain ? http : https).request(options, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body, location: res.headers.location }));
      res.on("error", (e) => resolve({ refused: e.code ?? e.message }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ refused: e.code ?? e.message }));
    req.end();
  });
}

/** Caddy takes a moment to sign its certificate: ask until the answer passes, or give the last one. */
async function until(fn, ok) {
  let last;
  for (let i = 0; i < 60; i++) {
    last = await fn();
    if (ok(last)) return last;
    await sleep(250);
  }
  return last;
}

function expect(got, ok, what) {
  if (!ok) throw new Error(`${what}: got ${JSON.stringify(got)}`);
}
const isShop = (r) => r.status === 200 && r.body === "shop";
/** Refused by TLS because of the certificate, not a closed port or a timeout. */
const isTlsRefusal = (r) => /^ERR_SSL_.*(CERTIFICATE|UNKNOWN_CA)/.test(r.refused ?? "");

async function makeCertificates(name) {
  const dir = path.join(root, `certs-${name}`);
  await run(BASH, [SCRIPT, dir.replaceAll("\\", "/")]);
  const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
  return { dir, ca: read("ca.pem"), cert: read("cloudflare-client.pem"), key: read("cloudflare-client-key.pem") };
}

async function main() {
  const [ours, other] = await Promise.all([makeCertificates("ours"), makeCertificates("other")]);

  /** Starts a project, runs the checks against it, always removes it. */
  const site = (name, mode, ca, checks) => async () => {
    const p = project(name, mode, ca);
    try {
      await p.up();
      await checks(await p.port(443), await p.port(80));
    } catch (e) {
      const logs = await p.dc("logs", "--tail", "15", "caddy").catch(() => ({ stdout: "" }));
      throw new Error(`${e.message}\n${logs.stdout}`);
    } finally {
      await p.down();
    }
  };
  /** Caddy must refuse these settings, for this reason. */
  const refusedSettings = (name, mode, why) => async () => {
    const p = project(name, mode, null);
    try {
      const r = await p.dc("run", "--rm", "--no-deps", "caddy", "caddy", "validate", "--config", "/etc/caddy/Caddyfile").then(
        () => ({ valid: true }),
        (e) => ({ valid: false, said: `${e.stdout}${e.stderr}` }),
      );
      expect(r, !r.valid && why.test(r.said), `CF_ORIGIN_PULL=${mode} must be refused`);
    } finally {
      await p.down();
    }
  };

  const cases = {
    "the script makes a client certificate that is a leaf for client sign-in, signed by its CA, and keeps no CA key": async () => {
      const [leaf, ca] = [new X509Certificate(ours.cert), new X509Certificate(ours.ca)];
      expect(leaf.ca, leaf.ca === false && ca.ca === true, "leaf and CA");
      expect(leaf.keyUsage, leaf.keyUsage?.join() === "1.3.6.1.5.5.7.3.2", "client sign-in only");
      expect(leaf.issuer, leaf.verify(ca.publicKey), "signed by the CA");
      const files = fs.readdirSync(ours.dir).sort().join();
      expect(files, files === "ca.pem,cloudflare-client-key.pem,cloudflare-client.pem", "files left behind");
      const years = (new Date(leaf.validTo) - Date.now()) / (365 * 86_400_000);
      expect(years, years > 9 && new Date(leaf.validTo) <= new Date(ca.validTo), "valid about ten years, never longer than its CA");
    },
    "the script never writes over certificates that exist": async () => {
      const r = await run(BASH, [SCRIPT, ours.dir.replaceAll("\\", "/")]).then(
        () => ({ code: 0 }),
        (e) => ({ code: e.code, said: e.stderr }),
      );
      expect(r, r.code !== 0 && /already/.test(r.said), "second run");
      expect("changed", fs.readFileSync(path.join(ours.dir, "ca.pem"), "utf8") === ours.ca, "the files are untouched");
    },
    "the script refuses a folder inside the repository": async () => {
      const inside = path.join(DEPLOY, `never-made-${runId}`);
      const r = await run(BASH, [SCRIPT, inside.replaceAll("\\", "/")]).then(
        () => ({ code: 0 }),
        (e) => ({ code: e.code, said: e.stderr }),
      );
      const made = fs.existsSync(inside);
      if (made) fs.rmSync(inside, { recursive: true });
      expect(r, r.code !== 0 && /repository/.test(r.said) && !made, "a folder in deploy/");
    },
    "off (no line in deploy/.env, as on the server today): the shop answers without a client certificate": site("unset", null, null, async (port) => {
      const r = await until(() => ask(port), isShop);
      expect(r, isShop(r), "no certificate");
    }),
    "off, blank as in the template: the same": site("blank", "", null, async (port) => {
      const r = await until(() => ask(port), isShop);
      expect(r, isShop(r), "no certificate");
    }),
    "on: only the shop's own certificate gets in, and plain HTTP still redirects": site("on", "on", ours.ca, async (port, plainPort) => {
      const good = await until(() => ask(port, ours), isShop);
      expect(good, isShop(good), "the shop's certificate");
      const [none, wrong, plain] = await Promise.all([ask(port), ask(port, other), ask(plainPort, null, true)]);
      expect(none, isTlsRefusal(none), "no certificate");
      expect(wrong, isTlsRefusal(wrong), "a certificate from another CA");
      expect(plain, plain.status === 308 && /^https:\/\/localhost/.test(plain.location), "plain HTTP");
    }),
    "on, with the old and the new CA in ca.pem (a renewal): both certificates get in": site("renewal", "on", ours.ca + other.ca, async (port) => {
      const first = await until(() => ask(port, ours), isShop);
      const second = await ask(port, other);
      expect([first, second], isShop(first) && isShop(second), "old and new");
      const none = await ask(port);
      expect(none, isTlsRefusal(none), "no certificate");
    }),
    "on without ca.pem: Caddy refuses the settings and names the file": refusedSettings("no-ca", "on", /origin-pull\/ca\.pem/),
    "a typing mistake is refused, never taken as off": refusedSettings("typo", "yes", /origin-pull-yes/),
  };

  const results = await Promise.all(
    Object.entries(cases).map(([name, fn]) =>
      fn().then(
        () => ({ name }),
        (e) => ({ name, error: e.message }),
      ),
    ),
  );
  for (const r of results) console.log(r.error ? `FAIL ${r.name}\n     ${r.error}` : `ok   ${r.name}`);
  const failed = results.filter((r) => r.error).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
