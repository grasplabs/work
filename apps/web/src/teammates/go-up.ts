// In the end of the film the Soul goes up to its place over the chat.
import type { Place } from "@grasp-os/souls/making";

/** So long it is on its way, in ms, and in how many straight pieces it goes there. */
const WAY = 800;
const PIECES = 24;

/** Off at once, and slowly in. */
const ease = (u: number) => 1 - (1 - u ** 1.5) ** 3;

/**
 * Has the film, `film`, in which only a head is left, go up into the place of
 * that head over the chat, `head`. It arrives as large as it is there: `bare`
 * is how much of that place it covers.
 */
export const flyUp = async (
  film: HTMLElement,
  { x, y, r }: Place,
  head: HTMLElement,
  bare: { wide: number; y: number }
) => {
  const to = head.getBoundingClientRect();
  const room = film.getBoundingClientRect();
  const small = (to.width * bare.wide) / 2 / r;
  const goal = {
    x: to.left + to.width / 2 - room.left,
    y: to.top + to.height * (0.5 + bare.y) - room.top,
  };
  const way = Array.from({ length: PIECES + 1 }, (_, nth) => {
    const u = nth / PIECES;
    const done = ease(u);
    // Across first and then up: a bow, and into its place from below, not over its name.
    const across = 1 - (1 - done) ** 1.6;
    // By the same share in every moment: so it never seems to fall away.
    const k = small ** done;
    const at = { x: x + (goal.x - x) * across, y: y + (goal.y - y) * done };
    return {
      transform: `translate(${at.x - x * k}px, ${at.y - y * k}px) scale(${k})`,
    };
  });
  film.style.transformOrigin = "0 0";
  await film.animate(way, { duration: WAY, fill: "both" }).finished;
};
