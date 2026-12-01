import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { ProductListingPage, listingMetadata } from "@/components/store/ProductPages";

/** Stock and prices change the moment staff or a checkout change them: read from the database on every visit. */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ section: string }> }): Promise<Metadata> {
  const { section } = await params;
  return section === "fish" || section === "invertebrates" ? listingMetadata(section) : {};
}

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (section !== "fish" && section !== "invertebrates") notFound();
  return <ProductListingPage section={section} />;
}
