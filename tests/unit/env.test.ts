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
    expect(parseEnv(valid)).toEqual({ ...valid, MEDIA_DIR: ".media", SITE_INDEXABLE: false });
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
