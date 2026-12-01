import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/cn";

/** shadcn/ui-style button themed to Deep sea: gold primary, square corners (6px like the storefront). */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-[6px] font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]",
        outline: "border border-field bg-transparent text-fg hover:border-glow",
        quiet: "bg-surface-3 text-fg hover:bg-line",
        ghost: "text-fg-2 hover:bg-surface-3 hover:text-fg",
        danger: "border border-warn bg-transparent text-fg hover:bg-[color-mix(in_oklab,var(--color-warn)_18%,transparent)]",
        /** The one red primary in the admin: confirming an action that can't be undone (Anonymise customer). */
        destructive: "bg-danger text-danger-fg hover:bg-[color-mix(in_oklab,var(--color-danger)_85%,var(--color-fg))]",
      },
      size: { sm: "h-8 px-3 text-[13px]", md: "h-10 px-4 text-[14px]", lg: "h-12 px-5 text-[15px]" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };
