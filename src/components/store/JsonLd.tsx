import { jsonLdString } from "@/modules/storefront/seo";

/** Structured data for search engines, one <script type="application/ld+json"> per object (see seo.ts for the escaping). */
export function JsonLd({ data }: { data: unknown[] }) {
  return (
    <>
      {data.map((d, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(d) }} />
      ))}
    </>
  );
}
