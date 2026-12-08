/**
 * The soft wave at the top of a deepening homepage section (livelier look, part B): the section's own navy rising
 * over the end of the section before, a fainter wave behind it and a thin crest of light. Decorative, fixed, and
 * hidden from screen readers. Styles: .wave-edge in globals.css (the section sets --deep through .deep-1/.deep-2).
 */
const WAVES = [
  {
    back: "M0,22 C140,6 280,34 440,20 C620,4 760,30 920,16 C1060,6 1140,22 1200,14 L1200,64 L0,64 Z",
    front: "M0,40 C150,22 270,54 430,38 C610,20 720,52 880,36 C1030,22 1120,46 1200,32",
  },
  {
    back: "M0,16 C120,30 300,6 480,22 C640,36 760,8 940,20 C1060,30 1140,12 1200,20 L1200,64 L0,64 Z",
    front: "M0,34 C120,52 300,24 480,42 C640,56 760,28 940,40 C1060,50 1140,32 1200,40",
  },
];

export function WaveEdge({ variant = 0 }: { variant?: 0 | 1 }) {
  const w = WAVES[variant]!;
  return (
    <svg aria-hidden="true" focusable="false" className="wave-edge" viewBox="0 0 1200 64" preserveAspectRatio="none">
      <path className="wave-back" d={w.back} />
      <path className="wave-front" d={`${w.front} L1200,64 L0,64 Z`} />
      <path className="wave-crest" d={w.front} />
    </svg>
  );
}
