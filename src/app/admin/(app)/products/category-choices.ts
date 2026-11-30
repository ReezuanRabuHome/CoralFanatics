import "server-only";
import type { CategoryNode } from "@/modules/catalog/categories";
import type { CategoryChoice } from "./types";

/** Every category except the Corals tree (corals are unique pieces on the Livestock page), in tree order. */
export function productCategoryChoices(groups: CategoryNode[]): CategoryChoice[] {
  const out: CategoryChoice[] = [];
  const walk = (nodes: CategoryNode[], parentHidden: boolean) => {
    for (const n of nodes) {
      const hidden = parentHidden || n.status === "HIDDEN";
      out.push({ id: n.id, label: n.name, depth: n.depth, hidden, isLivestock: n.isLivestock });
      walk(n.children, hidden);
    }
  };
  walk(
    groups.filter((g) => g.slug !== "corals"),
    false,
  );
  return out;
}
