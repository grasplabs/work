// What flies while a Soul is made: every word somebody says gets up from where
// it stands and goes into the light, and in the end the Soul goes up to its place
// over the chat.
import type { Place } from "@grasp-os/souls/making";

import { upTo } from "./answers.ts";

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
  const words = upTo(text, 600).match(/\S+|\s+/gu) ?? [];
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

/** How much of Stephen is there, from 0 to 1. */
const HE = "--making-stephen";
let known = false;
/** Has the browser know it as a number: only then it can go from one to the other. */
const fades = () => {
  if (known || typeof CSS === "undefined" || !("registerProperty" in CSS)) {
    return;
  }
  known = true;
  CSS.registerProperty({
    name: HE,
    syntax: "<number>",
    inherits: true,
    initialValue: "1",
  });
};

/** Has the film, `film`, go up into the pill over the chat with whom it is about, at `from`: Stephen stays behind. */
export const flyUp = async (
  film: HTMLElement,
  { x, y, r }: Place,
  stephen: Place | undefined,
  to: DOMRect
) => {
  const room = film.getBoundingClientRect();
  const scale = to.width / 2.3 / r;
  const end = {
    x: to.left + to.width / 2 - room.left,
    y: to.top + to.height / 2 - room.top,
  };
  const at = (px: number, py: number, k: number, tall = 1) =>
    `translate(${px - x * k}px, ${py - y * k * tall}px) scale(${k}, ${k * tall})`;
  if (stephen !== undefined) {
    // He fades out: whatever is on his side of this share of the room.
    const between = (stephen.x * 0.42 + x * 0.58) / room.width;
    fades();
    film.style.maskImage = `linear-gradient(to right, rgb(0 0 0 / var(${HE})) ${between * 100 - 3}%, black ${between * 100 + 3}%)`;
    const gone = film.animate([{ [HE]: "1" }, { [HE]: "0" }], {
      duration: 600,
      easing: "ease-in-out",
      fill: "both",
    });
    await gone.finished;
  }
  film.style.transformOrigin = "0 0";
  const down = y + 0.12 * r;
  const up = film.animate(
    [
      { transform: at(x, y, 1), easing: "ease-out" },
      {
        transform: at(x, down, 1, 0.93),
        offset: 0.2,
        easing: "cubic-bezier(.3,0,.4,1)",
      },
      {
        transform: at(
          x + (end.x - x) * 0.55,
          end.y + (y - end.y) * 0.3,
          1 + (scale - 1) * 0.62
        ),
        offset: 0.62,
        easing: "cubic-bezier(.3,0,.5,1)",
      },
      { transform: at(end.x, end.y, scale) },
    ],
    { duration: 950, fill: "both" }
  );
  await up.finished;
  film.style.visibility = "hidden";
};
