import type { Camera } from "../frame.d.ts";

/** What there is to know of its head by itself. */
export function headOf(name: string): {
  /** On the stage: how large it is with what grows on it, and how high its middle is. */
  view: { size: number; middle: number };
};
/** A camera that looks at its head alone, in a picture so many `heads` high. */
export function headView(
  name: string,
  aspect: number,
  how: { heads: number }
): Camera;
