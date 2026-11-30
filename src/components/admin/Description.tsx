import { DescriptionBlocks } from "@/components/store/DescriptionBlocks";
import { parseDescription } from "@/modules/catalog/description";

/** Renders a description's safe formatting subset (paragraphs, bullet lists, bold, links) as React elements. */
export function Description({ text, className = "" }: { text: string; className?: string }) {
  const nodes = parseDescription(text);
  if (!nodes.length) return <p className={`text-fg-3 ${className}`}>No description yet.</p>;
  return (
    <div className={`space-y-3 ${className}`}>
      <DescriptionBlocks blocks={nodes} />
    </div>
  );
}
