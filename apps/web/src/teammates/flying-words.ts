// What somebody says goes into the light: every word gets up from where it was
// written, and flies there.

/** So many words fly; whatever is said beyond that goes with them. */
const MOST = 60;

interface Spot {
  x: number;
  y: number;
}

/** Where each word of `text` stands, written as `field` writes it. */
const placed = (field: HTMLElement, text: string) => {
  const { left, top, width } = field.getBoundingClientRect();
  const { font, padding, letterSpacing } = getComputedStyle(field);
  const line = document.createElement("div");
  Object.assign(line.style, {
    position: "fixed",
    left: `${left}px`,
    top: `${top}px`,
    boxSizing: "border-box",
    width: `${Math.max(width, 40)}px`,
    font,
    padding,
    letterSpacing,
    whiteSpace: "pre-wrap",
    visibility: "hidden",
  });
  const words = text.slice(0, 600).match(/\S+|\s+/gu) ?? [];
  const spans = words.map((word) => {
    const span = document.createElement("span");
    span.textContent = word;
    return span;
  });
  line.append(...spans);
  document.body.append(line);
  const spots = spans
    .filter(({ textContent }) => textContent.trim() !== "")
    .slice(0, MOST)
    .map((span) => ({
      word: span.textContent,
      box: span.getBoundingClientRect(),
    }));
  line.remove();
  return { spots, font };
};

/**
 * Has the words of `text`, as `field` shows them, fly over `host` to where
 * `light` says it is then. `landed` is told of each. Answers the box they
 * stood in, in px of `host`, and when the last is in.
 */
export const flyWords = (
  host: HTMLElement,
  field: HTMLElement,
  text: string,
  { light, landed }: { light: () => Spot | undefined; landed: () => void }
): {
  box: { x: number; y: number; w: number; h: number };
  done: Promise<void>;
} => {
  const { spots, font } = placed(field, text);
  const room = host.getBoundingClientRect();
  const lefts = spots.map(({ box }) => box.left - room.left);
  const tops = spots.map(({ box }) => box.top - room.top);
  const x = Math.min(room.width, ...lefts);
  const y = Math.min(room.height, ...tops);
  const flights = spots.map(async ({ word, box }, nth) => {
    const span = document.createElement("span");
    span.textContent = word;
    span.setAttribute("aria-hidden", "true");
    Object.assign(span.style, {
      position: "absolute",
      left: "0",
      top: "0",
      zIndex: "2",
      font,
      whiteSpace: "pre",
      pointerEvents: "none",
      color: "#fff",
    });
    host.append(span);
    const from = { x: box.left - room.left, y: box.top - room.top };
    const to = light() ?? { x: room.width / 2, y: room.height * 0.3 };
    const away = {
      x: to.x - (from.x + box.width / 2),
      y: to.y - (from.y + box.height / 2),
    };
    // Each takes a way of its own: now to this side, now to that.
    const side = (nth % 2 === 0 ? -1 : 1) * (30 + 26 * ((nth * 7) % 5));
    const up = 26 + 10 * ((nth * 5) % 4);
    const at = (dx: number, dy: number, scale: number, turn: number) =>
      `translate(${from.x + dx}px, ${from.y + dy}px) rotate(${turn}deg) scale(${scale})`;
    const flight = span.animate(
      [
        {
          transform: at(0, 0, 1, 0),
          opacity: 1,
          easing: "cubic-bezier(.3,0,.5,1)",
        },
        {
          transform: at(side * 0.1, -up, 1.04, side * 0.04),
          opacity: 1,
          offset: 0.28,
          easing: "cubic-bezier(.45,0,.7,.6)",
        },
        {
          transform: at(away.x * 0.62 + side, away.y * 0.7, 0.62, side * 0.2),
          opacity: 0.95,
          offset: 0.74,
          easing: "cubic-bezier(.4,.2,.6,1)",
        },
        { transform: at(away.x, away.y, 0.1, side * 0.5), opacity: 0 },
      ],
      {
        duration: 1050 + 40 * ((nth * 3) % 6),
        delay: Math.min(900, nth * 55),
        fill: "both",
      }
    );
    await flight.finished;
    span.remove();
    landed();
  });
  const done = async () => {
    await Promise.all(flights);
  };
  return {
    box: {
      x,
      y,
      w: Math.max(40, ...spots.map(({ box }) => box.right - room.left - x)),
      h: Math.max(20, ...spots.map(({ box }) => box.bottom - room.top - y)),
    },
    done: done(),
  };
};
