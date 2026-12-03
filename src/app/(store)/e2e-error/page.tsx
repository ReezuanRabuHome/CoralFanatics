import { notFound } from "next/navigation";
import { env } from "@/env";

/**
 * Test-only: on a server whose HitPay is the local fake (HITPAY_API_BASE on localhost: the journeys' checkout settings
 * in CLAUDE.md, never staging or production) this page throws while rendering on the server, so consumer-journeys can
 * check the shop's error page on a production build, and that the error's text never reaches the browser. Next has no
 * switch to make a production server fail on purpose; the error pages themselves are also rendered in
 * tests/unit/error-screen.test.ts. Everywhere else it is a plain 404.
 */
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

const isLocalTestServer = () => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(env.HITPAY_API_BASE).hostname);

export default function E2eErrorPage() {
  if (!isLocalTestServer()) notFound();
  throw new Error("e2e-error-detail-that-must-never-reach-the-browser");
}
