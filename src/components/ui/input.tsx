import { cn } from "@/lib/cn";

/** Text field with the visible Deep sea field border (3:1+ against the panel). */
export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-focus)_25%,transparent)] focus:outline-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
