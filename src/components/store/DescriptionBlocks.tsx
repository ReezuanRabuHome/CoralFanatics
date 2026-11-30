import type { Inline } from "@/modules/catalog/description";
import type { DescriptionBlock } from "@/modules/storefront/types";

/** A species description already parsed to the safe formatting subset (paragraphs, bullets, bold, links), as React elements. */
function inline(parts: Inline[]) {
  return parts.map((p, i) =>
    p.type === "strong" ? (
      <strong key={i}>{p.text}</strong>
    ) : p.type === "link" ? (
      <a key={i} href={p.href} className="link" rel="noopener noreferrer nofollow" target="_blank">
        {p.text}
      </a>
    ) : (
      <span key={i}>{p.text}</span>
    ),
  );
}

export function DescriptionBlocks({ blocks }: { blocks: DescriptionBlock[] }) {
  return (
    <>
      {blocks.map((n, i) =>
        n.type === "p" ? (
          <p key={i}>{inline(n.children)}</p>
        ) : (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {n.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}
