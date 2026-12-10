import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

/** Brands (owner controls, final review): a used brand's reason is visible text, not only a tooltip phones never show. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/modules/catalog/actions", () => ({ createBrandAction: vi.fn(), deleteBrandAction: vi.fn(), renameBrandAction: vi.fn() }));

const { BrandList } = await import("@/app/admin/(app)/brands/BrandList");

describe("the brands list", () => {
  test("a used brand shows why it can't be deleted, beside its greyed-out Delete", () => {
    const html = renderToStaticMarkup(
      createElement(BrandList, {
        canDelete: true,
        brands: [
          { id: "b1", name: "Used Brand", productCount: 4 },
          { id: "b2", name: "Free Brand", productCount: 0 },
        ],
      }),
    );
    expect(html).toMatch(/<p[^>]*id="brand-b1-why"[^>]*>Used by 4 products\.<\/p>/);
    expect(html).toMatch(/<button(?=[^>]*aria-describedby="brand-b1-why")(?=[^>]*disabled="")[^>]*>/);
    expect(html).not.toContain("brand-b2-why");
  });

  test("without the delete permission no reason is shown", () => {
    const html = renderToStaticMarkup(createElement(BrandList, { brands: [{ id: "b1", name: "Used Brand", productCount: 4 }] }));
    expect(html).not.toContain("Used by 4 products.");
  });
});
