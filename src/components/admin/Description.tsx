import { parseDescription } from "@/modules/catalog/description";

/** Renders a description's safe formatting subset (paragraphs, bullet lists, bold, links) as React elements. */
export function Description({ text, className = "" }: { text: string; className?: string }) {
  const nodes = parseDescription(text);
  if (!nodes.length) return <p className={`text-fg-3 ${className}`}>No description yet.</p>;
  const inline = (parts: ReturnType<typeof parseDescription>[number] extends infer N ? (N extends { type: "p"; children: infer C } ? C : never) : never) =>
    parts.map((p, i) =>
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
  return (
    <div className={`space-y-3 ${className}`}>
      {nodes.map((n, i) =>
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
    </div>
  );
}
