"use client";

import { Dialog as D } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

/** shadcn/ui-style dialog on Radix (focus trap, Escape, focus return), themed to Deep sea. */
export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  className,
  children,
  title,
  description,
}: {
  className?: string;
  children: React.ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-[90] bg-black/60" />
      <div className="surface-actinic">
        <D.Content
          className={cn(
            "fixed top-1/2 left-1/2 z-[91] w-[calc(100vw-2rem)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 rounded-[10px] border border-line bg-surface-2 p-6 text-[14px] text-fg shadow-2xl focus:outline-none",
            className,
          )}
        >
          <D.Title className="pr-12 font-heading text-[22px] leading-tight font-medium">{title}</D.Title>
          {description ? <D.Description className="mt-1.5 text-fg-2">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
          <div className="mt-5">{children}</div>
          <D.Close
            className="absolute top-2.5 right-2.5 grid size-11 place-items-center rounded-[6px] text-fg-2 hover:bg-surface-3 hover:text-fg"
            aria-label="Close"
          >
            <X className="size-4" aria-hidden />
          </D.Close>
        </D.Content>
      </div>
    </D.Portal>
  );
}
