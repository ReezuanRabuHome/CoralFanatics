/** Keeps prototype screens identifiable (placeholders.md) until their phase replaces them. */
export function PrototypeMarker({ phase }: { phase: 3 | 6 | 7 }) {
  return (
    <p data-prototype-screen className="mb-6 inline-flex items-center gap-2 rounded-[6px] border border-line bg-surface-2 px-3 py-1.5 text-[13px] text-fg-2">
      <span aria-hidden className="size-1.5 rounded-full bg-fg-3" />
      Prototype screen with sample data: built in Phase {phase}.
    </p>
  );
}
