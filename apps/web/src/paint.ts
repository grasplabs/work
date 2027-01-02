// The theme's colours for what a canvas paints, read from the page as it is
// drawn now, never a copy of them.

let probe: CanvasRenderingContext2D | null | undefined;

const seen = new Map<string, [number, number, number, number]>();

/** Any CSS colour as red, green, blue and alpha, by letting a canvas paint it; remembered, as pictures repeat their colours. */
export const rgba = (color: string): [number, number, number, number] => {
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

/** How light a colour is, 0 to 1, as the eye sees it. */
export const lightness = ([r = 0, g = 0, b = 0]: readonly number[]): number =>
  (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/**
 * The theme's colour `name` where `element` stands. Its colours are
 * `light-dark()` pairs, which a canvas can't paint, so it is read from an
 * element that uses it, as the browser computes it.
 */
export const themeColour = (element: Element, name: string): number[] => {
  const sample = document.createElement("span");
  sample.style.setProperty("color", `var(${name})`);
  element.append(sample);
  const { color } = getComputedStyle(sample);
  sample.remove();
  return rgba(color).slice(0, 3);
};
