import { ProductDetailPage } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <ProductDetailPage section="additives" slug={slug} />;
}
