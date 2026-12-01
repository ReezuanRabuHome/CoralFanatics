"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useHydrated } from "../../../inventory/hydrated";

/** Opens the browser's print dialog. Hidden on paper. */
export function PrintButton() {
  const ready = useHydrated();
  return (
    <Button className="h-11 print:hidden" onClick={() => window.print()} data-hydrates="" data-ready={ready ? "true" : undefined}>
      <Printer aria-hidden />
      Print
    </Button>
  );
}
