import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FOUNDING } from "./outlet-fixtures";

/**
 * The shop's pages with the database down: the outlet read is stubbed to fail. The layout's header and footer render
 * without outlet details, the policies say the outlet details are unavailable, and the failure is logged once.
 */
const read = vi.hoisted(() => ({ activeOutlets: vi.fn() }));
vi.mock("@/modules/outlets/read", () => read);
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/env", () => ({ env: { CF_ANALYTICS_TOKEN: undefined } }));
// The header reads the route (usePathname), which needs Next's router; here it only shows what it was given.
vi.mock("@/components/store/Header", () => ({
  Header: ({ outlets }: { outlets: { name: string }[] }) => createElement("header", { "data-outlets": outlets.map((o) => o.name).join("|") }),
}));

const { outletsIfAvailable, OUTLETS_UNAVAILABLE } = await import("@/modules/outlets/shop");
const { PolicyOutlets } = await import("@/components/store/PolicyOutlets");
const { default: StoreLayout } = await import("@/app/(store)/layout");

const down = () => read.activeOutlets.mockRejectedValue(new Error("Can't reach database server"));
const up = () => read.activeOutlets.mockResolvedValue(FOUNDING);
const layout = async () => renderToStaticMarkup((await StoreLayout({ children: createElement("p", null, "Policy text") })) as ReactElement);

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  up();
  await outletsIfAvailable(); // back to working, for the next test
  vi.restoreAllMocks();
});

describe("shop pages with the outlet read failing", () => {
  test("outletsIfAvailable gives null and logs once per outage, not once per page", async () => {
    down();
    expect(await outletsIfAvailable()).toBeNull();
    expect(await outletsIfAvailable()).toBeNull();
    expect(await outletsIfAvailable()).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toMatch(/\[outlets\] couldn't read the outlets.*Can't reach database server/);
    up();
    expect(await outletsIfAvailable()).toEqual(FOUNDING);
    down();
    expect(await outletsIfAvailable()).toBeNull();
    expect(errors).toHaveBeenCalledTimes(2); // a new outage is logged again
  });

  test("the store layout still renders the page and the footer, without outlet details", async () => {
    down();
    const html = await layout();
    expect(html).toContain("Policy text");
    expect(html).toContain("<footer");
    expect(html).toContain("Privacy Policy");
    expect(html).not.toContain("Changi Road");
    expect(html).toContain('data-outlets=""');
    up();
    const working = await layout();
    expect(working).toContain("160 Changi Road");
    expect(working).toContain('data-outlets="Changi Road (Hexacube)|Yishun"');
  });

  test("the policies show 'Outlet details are temporarily unavailable' in place of the outlets", async () => {
    down();
    const html = renderToStaticMarkup(await PolicyOutlets());
    expect(OUTLETS_UNAVAILABLE).toBe("Outlet details are temporarily unavailable.");
    expect(html).toContain(OUTLETS_UNAVAILABLE);
    up();
    const working = renderToStaticMarkup(await PolicyOutlets());
    expect(working).toContain("236 Yishun Ring Road");
    expect(working).not.toContain(OUTLETS_UNAVAILABLE);
  });
});
