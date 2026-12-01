import Link from "next/link";

/**
 * Shown when the return or confirmation page is opened without the order's cookie (another device, another
 * browser, or a changed address). It says nothing about the order, not even whether it exists.
 */
export function NotOnThisDevice() {
  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <div className="container-content flex min-h-[75vh] flex-col items-start justify-center pt-28 pb-24">
        <h1 className="t-section">No order to show</h1>
        <p data-not-on-device className="t-sub mt-4 max-w-[40ch] text-fg-2">
          We couldn&rsquo;t find that order on this device. Use order lookup.
        </p>
        <Link href="/order-lookup" className="btn btn-primary mt-8">
          Look up an order
        </Link>
      </div>
    </div>
  );
}
