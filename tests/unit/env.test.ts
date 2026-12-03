import { describe, expect, test } from "vitest";
import { parseEnv } from "@/env";

const valid = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  NODE_ENV: "test",
};

describe("parseEnv", () => {
  test("returns the values when everything is valid", () => {
    expect(parseEnv(valid)).toEqual({
      ...valid,
      MEDIA_DIR: ".media",
      MEDIA_DRIVER: "local",
      SITE_INDEXABLE: false,
      HITPAY_API_BASE: "https://api.sandbox.hit-pay.com",
      HOLD_MINUTES: 15,
      EMAIL_TRANSPORT: "log",
      EMAIL_FROM: "Coral Fanatics <orders@example.invalid>",
      WORKER_INTERVAL_SECONDS: 30,
    });
  });

  test("WORKER_INTERVAL_SECONDS defaults to 30 and must be a whole number of at least 1", () => {
    expect(parseEnv({ ...valid, WORKER_INTERVAL_SECONDS: "5" }).WORKER_INTERVAL_SECONDS).toBe(5);
    for (const bad of ["0", "-3", "1.5", "soon"]) expect(() => parseEnv({ ...valid, WORKER_INTERVAL_SECONDS: bad })).toThrow(/WORKER_INTERVAL_SECONDS/);
  });

  test("defaults NODE_ENV to development", () => {
    expect(parseEnv({ ...valid, NODE_ENV: undefined }).NODE_ENV).toBe("development");
  });

  test("names a missing DATABASE_URL", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  test("rejects a non-Postgres DATABASE_URL", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "mysql://u:p@h/db" })).toThrow(/DATABASE_URL/);
  });

  test("names a BETTER_AUTH_SECRET shorter than 32 characters", () => {
    expect(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "short" })).toThrow(/BETTER_AUTH_SECRET/);
  });

  test("rejects a BETTER_AUTH_URL that is not a URL", () => {
    expect(() => parseEnv({ ...valid, BETTER_AUTH_URL: "localhost" })).toThrow(/BETTER_AUTH_URL/);
  });

  test("names every bad variable in one error", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined, BETTER_AUTH_SECRET: "short" })).toThrow(
      /DATABASE_URL[\s\S]*BETTER_AUTH_SECRET|BETTER_AUTH_SECRET[\s\S]*DATABASE_URL/,
    );
  });

  test("never echoes the secret value in the error", () => {
    expect(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "tiny-secret" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("tiny-secret") }),
    );
  });
});

describe("parseDollars", async () => {
  const { parseDollars } = await import("@/lib/money");
  test("dollars to whole cents without floating-point error", () => {
    expect(parseDollars("85")).toBe(8500);
    expect(parseDollars("85.5")).toBe(8550);
    expect(parseDollars("0.29")).toBe(29);
    expect(parseDollars("S$120.10")).toBe(12010);
  });
  test("rejects anything that isn't a price", () => {
    for (const bad of ["", "-1", "1.234", "abc", "1e3", "12,50"]) expect(parseDollars(bad)).toBeNull();
  });
});

describe("payment and email settings", () => {
  test("defaults", () => {
    const e = parseEnv(valid);
    expect(e.HITPAY_API_BASE).toBe("https://api.sandbox.hit-pay.com");
    expect(e.HITPAY_API_KEY).toBeUndefined();
    expect(e.HITPAY_WEBHOOK_SALT).toBeUndefined();
    expect(e.HOLD_MINUTES).toBe(15);
    expect(e.EMAIL_TRANSPORT).toBe("log");
    expect(e.EMAIL_FROM).toMatch(/@/);
  });
  test("HOLD_MINUTES is an integer from 1 to 60", () => {
    expect(parseEnv({ ...valid, HOLD_MINUTES: "1" }).HOLD_MINUTES).toBe(1);
    expect(parseEnv({ ...valid, HOLD_MINUTES: "60" }).HOLD_MINUTES).toBe(60);
    for (const bad of ["0", "61", "1.5", "abc", "-3"]) expect(() => parseEnv({ ...valid, HOLD_MINUTES: bad })).toThrow(/HOLD_MINUTES/);
  });
  test("HITPAY_API_BASE must be a URL", () => {
    expect(() => parseEnv({ ...valid, HITPAY_API_BASE: "nope" })).toThrow(/HITPAY_API_BASE/);
  });
  test("EMAIL_TRANSPORT is log or resend", () => {
    expect(() => parseEnv({ ...valid, EMAIL_TRANSPORT: "smtp" })).toThrow(/EMAIL_TRANSPORT/);
  });
  test("resend needs RESEND_API_KEY", () => {
    expect(() => parseEnv({ ...valid, EMAIL_TRANSPORT: "resend" })).toThrow(/RESEND_API_KEY.*EMAIL_TRANSPORT|EMAIL_TRANSPORT.*RESEND_API_KEY/s);
    expect(
      parseEnv({ ...valid, EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "k", EMAIL_FROM: "Coral Fanatics <orders@coralfanatics.com.sg>" }).EMAIL_TRANSPORT,
    ).toBe("resend");
  });
  test("error messages never echo secret values", () => {
    let message = "";
    try {
      parseEnv({ ...valid, HITPAY_API_BASE: "supersecretvalue" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/HITPAY_API_BASE/);
    expect(message).not.toContain("supersecretvalue");
  });
});

describe("photo storage settings", () => {
  const r2 = {
    MEDIA_DRIVER: "r2",
    R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    R2_BUCKET: "cf-photos",
    R2_ACCESS_KEY_ID: "access-key-id",
    R2_SECRET_ACCESS_KEY: "secret-access-key-value",
  };
  test("the local folder is the default and needs no R2 settings", () => {
    expect(parseEnv(valid).MEDIA_DRIVER).toBe("local");
  });
  test("MEDIA_DRIVER is local or r2", () => {
    expect(() => parseEnv({ ...valid, MEDIA_DRIVER: "s3" })).toThrow(/MEDIA_DRIVER/);
  });
  test("r2 with all four settings is accepted; R2_ENDPOINT is optional", () => {
    const e = parseEnv({ ...valid, ...r2 });
    expect(e.MEDIA_DRIVER).toBe("r2");
    expect(e.R2_BUCKET).toBe("cf-photos");
    expect(e.R2_ENDPOINT).toBeUndefined();
    expect(parseEnv({ ...valid, ...r2, R2_ENDPOINT: "http://127.0.0.1:9000" }).R2_ENDPOINT).toBe("http://127.0.0.1:9000");
  });
  test.each(["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"])("r2 without %s fails with a plain message", (name) => {
    expect(() => parseEnv({ ...valid, ...r2, [name]: undefined })).toThrow(new RegExp(`${name}: is required when MEDIA_DRIVER is r2`));
  });
  test("every missing R2 setting is named at once", () => {
    expect(() => parseEnv({ ...valid, MEDIA_DRIVER: "r2" })).toThrow(/R2_ACCOUNT_ID[\s\S]*R2_BUCKET[\s\S]*R2_ACCESS_KEY_ID[\s\S]*R2_SECRET_ACCESS_KEY/);
  });
  test("an account ID or bucket name that could change the address is refused", () => {
    expect(() => parseEnv({ ...valid, ...r2, R2_ACCOUNT_ID: "evil.example.com/x" })).toThrow(/R2_ACCOUNT_ID/);
    expect(() => parseEnv({ ...valid, ...r2, R2_BUCKET: "Photos/../x" })).toThrow(/R2_BUCKET/);
    expect(() => parseEnv({ ...valid, ...r2, R2_ENDPOINT: "not a url" })).toThrow(/R2_ENDPOINT/);
  });
  test("the R2 secret is never echoed in an error", () => {
    expect(() => parseEnv({ ...valid, ...r2, R2_BUCKET: undefined })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret-access-key-value") }),
    );
  });
});

/**
 * Docker's env_file turns a blank `KEY=` line into an empty string (Phase 7 prep): an empty value means "not set",
 * so an optional setting falls back to its default and a required one is named as missing.
 */
describe("empty values", () => {
  test("an empty optional setting is the same as leaving it out", () => {
    const e = parseEnv({
      ...valid,
      MEDIA_DRIVER: "",
      MEDIA_DIR: "",
      R2_ENDPOINT: "",
      R2_ACCESS_KEY_ID: "",
      TRUSTED_IP_HEADER: "",
      HITPAY_API_BASE: "",
      HITPAY_API_KEY: "",
      HITPAY_WEBHOOK_SALT: "",
      HOLD_MINUTES: "",
      EMAIL_TRANSPORT: "",
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
      WORKER_INTERVAL_SECONDS: "",
      SITE_INDEXABLE: "",
    });
    expect(e).toEqual(parseEnv(valid));
  });

  test("an empty required setting is named as missing", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "", BETTER_AUTH_SECRET: "" })).toThrow(/DATABASE_URL: missing[\s\S]*BETTER_AUTH_SECRET: missing/);
  });

  test("an empty key still fails the rules that need it", () => {
    expect(() => parseEnv({ ...valid, EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "" })).toThrow(/RESEND_API_KEY: is required when EMAIL_TRANSPORT is resend/);
    expect(() =>
      parseEnv({ ...valid, MEDIA_DRIVER: "r2", R2_ACCOUNT_ID: "abc", R2_BUCKET: "cf-photos", R2_ACCESS_KEY_ID: "", R2_SECRET_ACCESS_KEY: "x" }),
    ).toThrow(/R2_ACCESS_KEY_ID: is required when MEDIA_DRIVER is r2/);
  });

  test("ENV_KEYS names every setting the schema reads", async () => {
    const { ENV_KEYS } = await import("@/env");
    expect(ENV_KEYS).toContain("DATABASE_URL");
    expect(ENV_KEYS).toContain("R2_SECRET_ACCESS_KEY");
    expect(ENV_KEYS).toContain("WORKER_INTERVAL_SECONDS");
    expect(ENV_KEYS.length).toBe(
      Object.keys(parseEnv(valid)).length +
        [
          "R2_ACCOUNT_ID",
          "R2_BUCKET",
          "R2_ACCESS_KEY_ID",
          "R2_SECRET_ACCESS_KEY",
          "R2_ENDPOINT",
          "TRUSTED_IP_HEADER",
          "HITPAY_API_KEY",
          "HITPAY_WEBHOOK_SALT",
          "RESEND_API_KEY",
          "CF_ANALYTICS_TOKEN",
        ].length,
    );
  });
});

/**
 * Fix round 1: an empty value counting as "not set" must not let production start half-configured. The rules apply
 * only when the setting asks for production behaviour (live HitPay, real email), so the build and CI are unaffected.
 */
describe("production settings that must come together", () => {
  const live = { HITPAY_API_BASE: "https://api.hit-pay.com", HITPAY_API_KEY: "live-key", HITPAY_WEBHOOK_SALT: "live-salt" };
  const resend = { EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "re-key", EMAIL_FROM: "Coral Fanatics <orders@coralfanatics.com.sg>" };

  test("the live HitPay API needs the API key and the webhook salt, blank or missing", () => {
    expect(parseEnv({ ...valid, ...live }).HITPAY_API_BASE).toBe("https://api.hit-pay.com");
    expect(() => parseEnv({ ...valid, ...live, HITPAY_API_KEY: "", HITPAY_WEBHOOK_SALT: undefined })).toThrow(
      /HITPAY_API_KEY: is required with the live HitPay API[\s\S]*HITPAY_WEBHOOK_SALT: is required with the live HitPay API/,
    );
  });

  test("the sandbox, the fake HitPay and the default still start without keys (development, CI, the journeys)", () => {
    expect(parseEnv(valid).HITPAY_API_KEY).toBeUndefined();
    expect(parseEnv({ ...valid, NODE_ENV: "production", HITPAY_API_BASE: "http://localhost:4010" }).HITPAY_API_BASE).toBe("http://localhost:4010");
    expect(parseEnv({ ...valid, NODE_ENV: "production", HITPAY_API_BASE: "https://api.sandbox.hit-pay.com" }).HITPAY_API_KEY).toBeUndefined();
  });

  test("resend needs a real sending address, not the example.invalid default", () => {
    expect(parseEnv({ ...valid, ...resend }).EMAIL_FROM).toBe(resend.EMAIL_FROM);
    for (const from of [undefined, "", "Coral Fanatics <orders@example.invalid>", "shop@example.invalid"])
      expect(() => parseEnv({ ...valid, ...resend, EMAIL_FROM: from }), String(from)).toThrow(
        /EMAIL_FROM: must be the shop's own sending address when EMAIL_TRANSPORT is resend/,
      );
    expect(parseEnv({ ...valid, EMAIL_TRANSPORT: "log" }).EMAIL_FROM).toBe("Coral Fanatics <orders@example.invalid>");
  });

  test("in production a blank EMAIL_TRANSPORT= or HITPAY_API_BASE= fails instead of quietly meaning log or the sandbox", () => {
    const prod = { ...valid, NODE_ENV: "production" };
    expect(() => parseEnv({ ...prod, EMAIL_TRANSPORT: "" })).toThrow(/EMAIL_TRANSPORT: is empty/);
    expect(() => parseEnv({ ...prod, HITPAY_API_BASE: "" })).toThrow(/HITPAY_API_BASE: is empty/);
    expect(() => parseEnv({ ...prod, EMAIL_TRANSPORT: "", HITPAY_API_BASE: "" })).toThrow(/EMAIL_TRANSPORT: is empty[\s\S]*HITPAY_API_BASE: is empty/);
  });

  test("left out altogether (the build, CI), or blank outside production, they keep their defaults", () => {
    expect(parseEnv({ ...valid, NODE_ENV: "production" }).EMAIL_TRANSPORT).toBe("log");
    expect(parseEnv({ ...valid, NODE_ENV: "production" }).HITPAY_API_BASE).toBe("https://api.sandbox.hit-pay.com");
    expect(parseEnv({ ...valid, EMAIL_TRANSPORT: "", HITPAY_API_BASE: "" }).EMAIL_TRANSPORT).toBe("log");
  });

  test("the blank-line message names the choices and never a value", () => {
    let message = "";
    try {
      parseEnv({ ...valid, NODE_ENV: "production", EMAIL_TRANSPORT: "", BETTER_AUTH_SECRET: "tiny-secret" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/EMAIL_TRANSPORT: is empty: set resend \(or log to send no email\), or remove the line/);
    expect(message).toMatch(/BETTER_AUTH_SECRET/);
    expect(message).not.toContain("tiny-secret");
  });
});
