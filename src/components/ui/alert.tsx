import { cn } from "@/lib/cn";

/** Inline message. "error" is announced to screen readers (role="alert"). */
export function Alert({ tone = "error", className, ...props }: React.ComponentProps<"div"> & { tone?: "error" | "info" | "success" }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-[6px] border px-3 py-2.5 text-[14px]",
        tone === "error" && "border-[#f5a090]/60 bg-[#f5a090]/10 text-[#f5c2b8]",
        tone === "info" && "border-line bg-surface-3 text-fg",
        tone === "success" && "border-[#8fe0b4]/50 bg-[#8fe0b4]/10 text-[#c4f0d8]",
        className,
      )}
      {...props}
    />
  );
}
