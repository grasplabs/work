// In the end of the film the Soul goes up to its place over the chat.
import type { Place } from "@grasp-os/souls/making";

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
