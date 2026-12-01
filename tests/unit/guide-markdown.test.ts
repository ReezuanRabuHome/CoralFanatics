import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseGuide } from "@/modules/help/markdown";

describe("parseGuide (the Help page's markdown subset)", () => {
  test("headings, paragraphs and both kinds of list", () => {
    const blocks = parseGuide(
      "# Daily tasks\n\nFirst line\nsame paragraph.\n\n## Adding a coral\n\n1. Press **New coral**.\n2. Take photos.\n\n- one\n- two\n",
    );
    expect(blocks).toEqual([
      { type: "h", level: 2, id: "daily-tasks", children: [{ type: "text", text: "Daily tasks" }] },
      { type: "p", children: [{ type: "text", text: "First line same paragraph." }] },
      { type: "h", level: 3, id: "adding-a-coral", children: [{ type: "text", text: "Adding a coral" }] },
      {
        type: "ol",
        items: [
          [
            { type: "text", text: "Press " },
            { type: "strong", text: "New coral" },
            { type: "text", text: "." },
          ],
          [{ type: "text", text: "Take photos." }],
        ],
      },
      { type: "ul", items: [[{ type: "text", text: "one" }], [{ type: "text", text: "two" }]] },
    ]);
  });

  test("a list item's indented lines (sub-points and code) join the item as text", () => {
    const blocks = parseGuide("1. Run this:\n   ```bash\n   cd /opt/x\n   ```\n2. Then:\n   - tick it\n");
    expect(blocks).toEqual([
      {
        type: "ol",
        items: [
          [
            { type: "text", text: "Run this: " },
            { type: "code", text: "cd /opt/x" },
          ],
          [{ type: "text", text: "Then: tick it" }],
        ],
      },
    ]);
  });

  test("images are left out (screenshots live in docs/design, not on the page)", () => {
    expect(parseGuide("Text.\n\n![The sign-in page](../design/admin-rev4/sign-in-phone.jpg)\n\nMore.")).toEqual([
      { type: "p", children: [{ type: "text", text: "Text." }] },
      { type: "p", children: [{ type: "text", text: "More." }] },
    ]);
  });

  test("only admin and https links stay links; anything else becomes its text", () => {
    const [p] = parseGuide("[Orders](/admin/orders), [IPs](https://www.cloudflare.com/ips/), [runbook](../runbooks/incident.md), [x](javascript:alert(1)).");
    expect(p).toEqual({
      type: "p",
      children: [
        { type: "link", text: "Orders", href: "/admin/orders" },
        { type: "text", text: ", " },
        { type: "link", text: "IPs", href: "https://www.cloudflare.com/ips/" },
        { type: "text", text: ", runbook, x." },
      ],
    });
  });

  test("HTML in the text stays text, and code spans keep their characters", () => {
    expect(parseGuide("<script>alert(1)</script> and `<b>CF-SPS-0142</b>`")).toEqual([
      {
        type: "p",
        children: [
          { type: "text", text: "<script>alert(1)</script> and " },
          { type: "code", text: "<b>CF-SPS-0142</b>" },
        ],
      },
    ]);
  });

  test("headings get unique ids", () => {
    const ids = parseGuide("## Steps\n\n## Steps\n\n### Owner's tasks (PDPA)").map((b) => (b.type === "h" ? b.id : null));
    expect(ids).toEqual(["steps", "steps-2", "owners-tasks-pdpa"]);
  });

  test("a prefix keeps ids apart when two files share the page", () => {
    const ids = (md: string, prefix: string) => parseGuide(md, prefix).flatMap((b) => (b.type === "h" ? [b.id] : []));
    expect(ids("## Reports\n\n## Reports", "daily")).toEqual(["daily-reports", "daily-reports-2"]);
    expect(ids("## Reports", "owner")).toEqual(["owner-reports"]);
    const daily = ids(readFileSync("docs/guide/daily.md", "utf8"), "daily");
    const owner = ids(readFileSync("docs/guide/owner.md", "utf8"), "owner");
    expect(daily.every((id) => id.startsWith("daily-")) && owner.every((id) => id.startsWith("owner-"))).toBe(true);
    expect(new Set([...daily, ...owner]).size).toBe(daily.length + owner.length);
  });

  test("the guide files parse with no markdown left in the text", () => {
    for (const name of ["daily", "owner"]) {
      const blocks = parseGuide(readFileSync(`docs/guide/${name}.md`, "utf8"));
      expect(blocks.length).toBeGreaterThan(20);
      const text = JSON.stringify(blocks.map((b) => (b.type === "ul" || b.type === "ol" ? b.items : b.type === "pre" ? b.text : b.children)));
      for (const raw of ["**", "![", "](", "## ", "```"]) expect(text, `${name}: ${raw}`).not.toContain(raw);
    }
  });
});
