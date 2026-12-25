// In the end of the film the Soul is in its own chat, and stands there as it stood.
import type { Place } from "@grasp-os/souls/making";

/** So long the one takes the other's place, and so long it steps to the middle, in ms. */
const TURNS = 250;
const STEPS = 700;

/** Where a figure's head is in its square, from the top, and half as wide. */
const HEAD = { y: 0.3, r: 0.18 };

/**
 * Has `figure`, a Soul's own, take the place of the one in `film`, whose head
 * is at `at`, and from there step to where it stands.
 */
export const stepsIn = async (
  film: HTMLElement,
  { x, y, r }: Place,
  figure: HTMLElement
) => {
  const goes = film.animate(
    { opacity: 0 },
    { duration: TURNS, fill: "forwards" }
  ).finished;
  const { left, top, width, height } = figure.getBoundingClientRect();
  // In a low window it isn't there: its words are.
  if (height === 0) {
    await goes;
    return;
  }
  const room = film.getBoundingClientRect();
  figure.style.transformOrigin = `50% ${HEAD.y * 100}%`;
  const from = {
    transform: `translate(${room.left + x - left - width / 2}px, ${room.top + y - top - height * HEAD.y}px) scale(${r / (HEAD.r * height)})`,
  };
  await Promise.all([
    goes,
    figure.animate({ opacity: [0, 1] }, TURNS).finished,
    figure.animate([from, { transform: "none" }], {
      delay: TURNS,
      duration: STEPS,
      easing: "cubic-bezier(.3,0,.2,1)",
      fill: "backwards",
    }).finished,
  ]);
};
