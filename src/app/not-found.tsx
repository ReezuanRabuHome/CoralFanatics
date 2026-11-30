import Link from "next/link";
import { LogoBubbles } from "@/components/motion/LogoBubbles";

export default function NotFound() {
  return (
    <main data-surface="actinic" className="surface-actinic flex min-h-dvh flex-col items-center justify-center bg-surface px-6 text-center text-fg">
      <LogoBubbles size={96} />
      <h1 className="t-section mt-8 max-w-[18ch]">This page has drifted away.</h1>
      <p className="t-sub mt-4 max-w-[34ch] text-fg-2">The link may be old, or the piece may have found a new home.</p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
        <Link href="/" className="btn btn-primary">
          Go to the homepage
        </Link>
        <Link href="/search" className="btn btn-quiet">
          Search the shop
        </Link>
      </div>
    </main>
  );
}
