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
    expect(parseEnv({ ...valid, EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "k" }).EMAIL_TRANSPORT).toBe("resend");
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
