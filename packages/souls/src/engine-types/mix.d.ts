/** What a design comes down to: whose head, whose body and whose colours. */
export interface Parts {
  soul: string;
  head: string;
  body: string;
  colours: string[];
  wears: string | null;
}

export function partsOf(design: {
  soul: string;
  palette: readonly string[];
}): Parts;
/** The name the engine knows that by. */
export function nameOf(parts: Parts): string;
/** A colour as lightness and two hues, and back to how a page writes it. */
export function lab(colour: string): [number, number, number];
export function toHex(colour: readonly [number, number, number]): string;
