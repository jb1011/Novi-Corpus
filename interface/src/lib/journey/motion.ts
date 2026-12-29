/** How long things move, in milliseconds (the design, section 6). The style file has the same
 *  times for what it moves itself. */
export const MOTION = {
  /** A step leaving, and the next one arriving: arriving takes a little longer. */
  leave: 180,
  arrive: 280,
  /** The arrival's large words, out of the way before the panel is over them. */
  clear: 120,
  /** The lines of the mark moving into another mark. */
  weave: 380,
  /** A large move: the card going to its place. */
  move: 400,
  /** Before the card goes to the map: its seal closes first, where it stands. */
  hold: 400,
} as const;

/** Ease-out, for anything arriving. */
export const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
export const easeOut = (share: number): number => 1 - (1 - share) ** 3;

/** Whether this browser asks for no motion. True where there is no browser. */
export function prefersStill(): boolean {
  return (
    typeof window === "undefined" ||
    !window.matchMedia("(prefers-reduced-motion: no-preference)").matches
  );
}
