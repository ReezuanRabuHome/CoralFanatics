import { storeAddressLines, storeHoursLines } from "@/lib/stores";
import { OUTLETS_UNAVAILABLE, outletsIfAvailable } from "@/modules/outlets/shop";

/**
 * The outlets' addresses and hours on a policy page (where to collect). A policy is mostly fixed text, so if the
 * outlets can't be read the page still shows, with a line in their place.
 */
export async function PolicyOutlets() {
  const outlets = await outletsIfAvailable();
  if (!outlets) return <p data-outlets-unavailable="">{OUTLETS_UNAVAILABLE}</p>;
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      {outlets.map((o) => (
        <address key={o.id} className="rounded-[10px] border border-line bg-surface-2 p-5 not-italic">
          <p className="font-semibold text-fg">{o.name}</p>
          {[...storeAddressLines(o), ...storeHoursLines(o)].map((l) => (
            <p key={l} className="mt-1 text-[15px] text-fg-2">
              {l}
            </p>
          ))}
        </address>
      ))}
    </div>
  );
}
