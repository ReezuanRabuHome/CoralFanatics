import { ProductDetailPage, productMetadata } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  return productMetadata("additives", (await params).slug);
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <ProductDetailPage section="additives" slug={slug} />;
}
