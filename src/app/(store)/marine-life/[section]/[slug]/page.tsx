import { notFound } from "next/navigation";
import { ProductDetailPage } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ section: string; slug: string }> }) {
  const { section, slug } = await params;
  if (section !== "fish" && section !== "invertebrates") notFound();
  return <ProductDetailPage section={section} slug={slug} />;
}
