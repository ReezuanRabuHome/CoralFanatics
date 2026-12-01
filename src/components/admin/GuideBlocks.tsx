import Link from "next/link";
import type { GuideBlock, GuideInline } from "@/modules/help/markdown";

/** The training guide's parsed markdown as React elements (src/modules/help/markdown.ts): text only, no HTML. */
function inline(parts: GuideInline[]) {
  return parts.map((p, i) =>
    p.type === "strong" ? (
      <strong key={i} className="font-semibold text-fg">
        {p.text}
      </strong>
    ) : p.type === "code" ? (
      <code key={i} className="rounded-[4px] bg-surface-3 px-1.5 py-0.5 text-[0.9em] break-words">
        {p.text}
      </code>
    ) : p.type === "link" ? (
      p.href.startsWith("/admin") ? (
        <Link key={i} href={p.href} className="link">
          {p.text}
        </Link>
      ) : (
        <a key={i} href={p.href} className="link break-words" rel="noopener noreferrer nofollow" target="_blank">
          {p.text}
        </a>
      )
    ) : (
      <span key={i}>{p.text}</span>
    ),
  );
}

const HEADING = {
  2: "mt-2 font-heading text-[26px] leading-tight font-medium",
  3: "mt-8 font-heading text-[21px] leading-snug font-medium",
  4: "mt-6 text-[16px] font-semibold",
} as const;

export function GuideBlocks({ blocks }: { blocks: GuideBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === "h") {
          const Tag = `h${b.level}` as const;
          return (
            <Tag key={i} id={b.id} className={`scroll-mt-20 ${HEADING[b.level]}`}>
              {inline(b.children)}
            </Tag>
          );
        }
        if (b.type === "p")
          return (
            <p key={i} className="mt-3 max-w-[70ch] text-fg-2">
              {inline(b.children)}
            </p>
          );
        if (b.type === "pre")
          return (
            <pre key={i} className="mt-3 overflow-x-auto rounded-[6px] bg-surface-3 p-3 text-[14px]">
              {b.text}
            </pre>
          );
        const List = b.type === "ol" ? "ol" : "ul";
        return (
          <List key={i} className={`mt-3 max-w-[70ch] space-y-2 pl-6 text-fg-2 ${b.type === "ol" ? "list-decimal" : "list-disc"}`}>
            {b.items.map((item, j) => (
              <li key={j} className="pl-1">
                {inline(item)}
              </li>
            ))}
          </List>
        );
      })}
    </>
  );
}
