/**
 * The Help page's markdown: the small subset the training guide (docs/guide/*.md) is written in, parsed to plain
 * nodes that React renders as elements. Nothing in the text can become HTML or script: there is no HTML output,
 * only text, and links are kept only to admin pages and https addresses.
 *
 * Blocks: `#`/`##`/`###` headings (shown one level down, under the page's own h1), paragraphs, `- ` and `1. ` lists
 * (a list item's indented lines join it as text), and fenced code. Images are left out (the screenshots belong to
 * the docs folder, not the page). Inline: **bold**, `code` and [text](href).
 */
export type GuideInline =
  { type: "text"; text: string } | { type: "strong"; text: string } | { type: "code"; text: string } | { type: "link"; text: string; href: string };

export type GuideBlock =
  | { type: "h"; level: 2 | 3 | 4; id: string; children: GuideInline[] }
  | { type: "p"; children: GuideInline[] }
  | { type: "ul"; items: GuideInline[][] }
  | { type: "ol"; items: GuideInline[][] }
  | { type: "pre"; text: string };

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(([^()\s]+(?:\([^()\s]*\))?)\)/g;
const IMAGE = /!\[[^\]\n]*\]\([^)\n]*\)/g;
const SAFE_HREF = /^(\/admin(?:[/?#][^\s]*)?|https:\/\/[^\s]+)$/;

/** A guide link is kept only to an admin page or an https address; a relative docs link (a runbook) becomes its text. */
const safeHref = (href: string) => (SAFE_HREF.test(href) ? href : null);

export function parseInline(src: string): GuideInline[] {
  const text = src.replace(IMAGE, "").replace(/\s+/g, " ").trim();
  const out: GuideInline[] = [];
  let last = 0;
  const push = (t: string) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev?.type === "text") prev.text += t;
    else out.push({ type: "text", text: t });
  };
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push({ type: "strong", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "code", text: m[2] });
    else {
      const href = safeHref(m[4]!);
      if (href) out.push({ type: "link", text: m[3]!, href });
      else push(m[3]!);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) push(text.slice(last));
  return out;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[`*'’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const LIST_ITEM = /^(\d+)\.\s+|^-\s+/;
const isBlank = (l: string) => l.trim() === "";
const isFence = (l: string) => l.trim().startsWith("```");

/** A list item's own text and its indented lines: sub-points become text, fenced code a code span. */
function itemInline(lines: string[]): GuideInline[] {
  const out: GuideInline[] = [];
  let words: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (words.length) {
      const parts = parseInline(words.join(" "));
      if (out.length && parts[0]?.type === "text" && out[out.length - 1]?.type !== "text") parts[0].text = ` ${parts[0].text}`;
      out.push(...parts);
    }
    words = [];
  };
  for (const raw of lines) {
    if (isFence(raw)) {
      if (code === null) {
        flush();
        code = [];
      } else {
        const last = out[out.length - 1];
        if (last?.type === "text" && !last.text.endsWith(" ")) last.text += " ";
        out.push({ type: "code", text: code.join("\n") });
        code = null;
      }
      continue;
    }
    if (code !== null) code.push(raw.trim());
    else words.push(raw.trim().replace(/^-\s+/, ""));
  }
  flush();
  return out;
}

/** `idPrefix` keeps heading ids unique when several files share one page ("daily" gives `daily-adding-a-coral`). */
export function parseGuide(src: string, idPrefix = ""): GuideBlock[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: GuideBlock[] = [];
  const ids = new Map<string, number>();
  const uniqueId = (text: string) => {
    const base = [idPrefix, slug(text) || "section"].filter(Boolean).join("-");
    const n = (ids.get(base) ?? 0) + 1;
    ids.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    // Fenced code at the left margin.
    if (isFence(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !isFence(lines[i]!)) code.push(lines[i++]!);
      i++;
      blocks.push({ type: "pre", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const children = parseInline(heading[2]!);
      blocks.push({ type: "h", level: (heading[1]!.length + 1) as 2 | 3 | 4, id: uniqueId(heading[2]!), children });
      i++;
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = first[1] !== undefined;
      const items: GuideInline[][] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]!);
        if (!m || (m[1] !== undefined) !== ordered) break;
        const own = [lines[i]!.slice(m[0].length)];
        i++;
        // Indented lines (and blank lines followed by more indented lines) belong to this item.
        while (i < lines.length) {
          const l = lines[i]!;
          if (/^\s+\S/.test(l)) own.push(l);
          else if (isBlank(l) && i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) {
            i++;
            continue;
          } else break;
          i++;
        }
        const parts = itemInline(own);
        if (parts.length) items.push(parts);
        // A blank line between items of the same list keeps the list going.
        let j = i;
        while (j < lines.length && isBlank(lines[j]!)) j++;
        const next = j < lines.length ? LIST_ITEM.exec(lines[j]!) : null;
        if (j > i && next && (next[1] !== undefined) === ordered) i = j;
      }
      if (items.length) blocks.push(ordered ? { type: "ol", items } : { type: "ul", items });
      continue;
    }
    // A paragraph: lines up to a blank line, a heading, a list or a fence.
    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]!) && !/^#{1,3}\s/.test(lines[i]!) && !LIST_ITEM.test(lines[i]!) && !isFence(lines[i]!)) para.push(lines[i++]!);
    const children = parseInline(para.join(" "));
    if (children.length) blocks.push({ type: "p", children });
  }
  return blocks;
}
