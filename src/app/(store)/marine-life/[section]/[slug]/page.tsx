import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { ProductDetailPage, productMetadata } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ section: string; slug: string }> }): Promise<Metadata> {
  const { section, slug } = await params;
  return section === "fish" || section === "invertebrates" ? productMetadata(section, slug) : {};
}

export default async function Page({ params }: { params: Promise<{ section: string; slug: string }> }) {
  const { section, slug } = await params;
  if (section !== "fish" && section !== "invertebrates") notFound();
  return <ProductDetailPage section={section} slug={slug} />;
}
