import { notFound } from "next/navigation";
import { ProductListingPage } from "@/components/store/ProductPages";

/** Stock and prices change the moment staff or a checkout change them: read from the database on every visit. */
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (section !== "fish" && section !== "invertebrates") notFound();
  return <ProductListingPage section={section} />;
}
