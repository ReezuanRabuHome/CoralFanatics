import { ProductListingPage, listingMetadata } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export const metadata = listingMetadata("additives");

export default function Page() {
  return <ProductListingPage section="additives" />;
}
