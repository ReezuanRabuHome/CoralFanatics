import { ProductListingPage, listingMetadata } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export const metadata = listingMetadata("equipment");

export default function Page() {
  return <ProductListingPage section="equipment" />;
}
