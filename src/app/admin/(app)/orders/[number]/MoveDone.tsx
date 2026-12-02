"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ACTION_FAILED } from "@/lib/action-failed";
import { markMoveDoneAction } from "@/modules/orders/actions";

/** "Moved" for one "To bring to …" line: records that staff brought the item over (the service checks and audits). */
export function MoveDone({ number, move }: { number: string; move: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <span className="inline-flex flex-col items-start">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-11"
        aria-label={`Moved: ${move}`}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(undefined);
            try {
              const r = await markMoveDoneAction({ number, move });
              if (!r.ok) return setError(r.error);
              router.refresh();
            } catch {
              setError(ACTION_FAILED);
            }
          })
        }
      >
        Moved
      </Button>
      {error && (
        <span role="alert" className="mt-1 text-[13px] text-[#f5c2b8]">
          {error}
        </span>
      )}
    </span>
  );
}
