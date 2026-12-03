/**
 * Descriptions are stored as plain text with a tiny formatting set: blank-line paragraphs,
 * "- " bullet lines, **bold** and [text](https://…) links. Parsed to nodes and rendered by React,
 * so nothing in the text can ever become HTML or script.
 */
export type Inline = { type: "text"; text: string } | { type: "strong"; text: string } | { type: "link"; text: string; href: string };
export type DescNode = { type: "p"; children: Inline[] } | { type: "ul"; items: Inline[][] };

const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    out.push(m[1] !== undefined ? { type: "strong", text: m[1] } : { type: "link", text: m[2]!, href: m[3]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

export function parseDescription(src: string): DescNode[] {
  const nodes: DescNode[] = [];
  for (const block of src.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) continue;
    if (lines.every((l) => /^\s*- /.test(l))) nodes.push({ type: "ul", items: lines.map((l) => parseInline(l.replace(/^\s*- /, "").trim())) });
    else nodes.push({ type: "p", children: parseInline(lines.map((l) => l.trim()).join(" ")) });
  }
  return nodes;
}

const inlineText = (parts: Inline[]) => parts.map((p) => p.text).join("");

/**
 * The description as one line of plain text, for places that can't show formatting: the page's meta description,
 * Open Graph and JSON-LD. Bold keeps its words, a link keeps its text (never the address), paragraphs and bullets
 * are joined with single spaces (bullet dashes dropped), and stray marks the editor doesn't format (a lone `*`, backticks, `__`) are dropped.
 */
export function plainDescription(src: string): string {
  // A bullet line inside a paragraph keeps its "- " when shown; here it goes, like any other mark.
  const pieces = parseDescription(src.replace(/^[ \t]*- /gm, "")).flatMap((n) => (n.type === "p" ? [inlineText(n.children)] : n.items.map(inlineText)));
  return pieces
    .join(" ")
    .replace(/\*+|`+|__+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
