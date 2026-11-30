import { ProductListingPage } from "@/components/store/ProductPages";

export const dynamic = "force-dynamic";

export default function Page() {
  return <ProductListingPage section="additives" />;
}
