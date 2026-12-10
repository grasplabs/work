/**
 * The colours the thinking picture paints its dots with (thinking/dive-painters.ts): any CSS
 * colour as numbers a canvas or WebGL takes, and a theme colour as it resolves where it stands.
 */

let probe: CanvasRenderingContext2D | null | undefined;

const seen = new Map<string, [number, number, number, number]>();

/** Any CSS colour as red, green, blue and alpha, by letting a canvas paint it; remembered, as pages repeat their colours. */
const rgba = (color: string): [number, number, number, number] => {
  const known = seen.get(color);
  if (known) {
    return known;
  }
  if (probe === undefined) {
    probe = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
  }
  if (!probe) {
    // The ink, near enough, where there is no canvas to paint with.
    return [6, 45, 34, 1];
  }
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 255] = probe.getImageData(0, 0, 1, 1).data;
  const found: [number, number, number, number] = [r, g, b, a / 255];
  seen.set(color, found);
  return found;
};

/** Any CSS colour as red, green and blue. */
export const rgb = (color: string): [number, number, number] => {
  const [r, g, b] = rgba(color);
  return [r, g, b];
};

/**
 * A theme colour where `element` stands, resolved for light or dark: a canvas
 * paints with what the theme says, never with a copy of its colours. The
 * theme's colours are `light-dark()` pairs, which a custom property hands on
 * unresolved and a canvas can't paint (it paints black), so the colour is read
 * from an element that uses it, as the browser computes it.
 */
export const token = (element: Element, name: string): string => {
  const sample = document.createElement("span");
  sample.style.setProperty("color", `var(${name})`);
  (element.parentElement ?? element).append(sample);
  const { color } = getComputedStyle(sample);
  sample.remove();
  return color;
};
