// One loop for every live Soul on the page: only what is on screen is stepped, nothing runs in a hidden tab (the browser
// holds the frames back), and the loop ends with the last of them. The same contract as souls-alive/loop.ts had.
import { createClock } from "./film/pace.js";

const AWAY = { x: -9999, y: -9999 };
let pointer = AWAY;
const seen = new Set();
const turns = new Map();
let frame = 0;
let clock = null; // it turns the browser's frames into even steps (film/pace.js)

const moved = (e) => (pointer = { x: e.clientX, y: e.clientY });
const gone = () => (pointer = AWAY);

/** Whether this person asked for less motion. */
export const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Gives the turn of each kind to another once its Soul has acted, or left the screen. */
function passTurns() {
  const waiting = new Map();
  for (const actor of seen) {
    if (!actor.calm) continue;
    const { kind } = actor.calm;
    if (!waiting.has(kind)) waiting.set(kind, []);
    waiting.get(kind).push(actor);
  }
  for (const [kind, actors] of waiting) {
    const turn = turns.get(kind);
    if (turn && seen.has(turn.actor)) {
      if (turn.actor.calm.acting()) {
        turn.acted = true;
        continue;
      }
      if (!turn.acted) continue;
    }
    const others = actors.filter((a) => a !== turn?.actor);
    if (others.length) turns.set(kind, { actor: others[Math.floor(Math.random() * others.length)], acted: false });
    else turns.delete(kind);
  }
}
const live = ({ calm }, actor) => !calm || calm.pointed() || !calm.settled() || turns.get(calm.kind)?.actor === actor;

function tick(now) {
  // Asked for first: whatever goes wrong with one of them, the others go on.
  frame = requestAnimationFrame(tick);
  const dt = Math.min(0.05, (clock ??= createClock())(now));
  passTurns();
  for (const actor of [...seen]) if (seen.has(actor) && live(actor, actor)) actor.step(dt, pointer);
}
function rest() {
  if (seen.size || !frame) return;
  cancelAnimationFrame(frame);
  frame = 0;
  clock = null;
  turns.clear();
  removeEventListener("pointermove", moved);
  document.removeEventListener("pointerleave", gone);
}
function add(actor) {
  seen.add(actor);
  if (frame) return;
  addEventListener("pointermove", moved, { passive: true });
  document.addEventListener("pointerleave", gone);
  frame = requestAnimationFrame(tick);
}

/**
 * Runs `step(dt, pointer)` while `element` is on screen, until the returned function is called. With reduced motion it only
 * lets him take his first pose. `calm` holds him still between his moments, where many stand together.
 */
export function onStage(element, step, calm) {
  if (still()) {
    let left = 12;
    const settle = () => {
      if (left-- <= 0) return;
      step(0.001, AWAY);
      requestAnimationFrame(settle);
    };
    settle();
    return () => (left = 0);
  }
  const actor = { step, calm };
  const watch = new IntersectionObserver((entries) => {
    if (entries.at(-1).isIntersecting) add(actor);
    else {
      seen.delete(actor);
      rest();
    }
  });
  watch.observe(element);
  return () => {
    watch.disconnect();
    seen.delete(actor);
    rest();
  };
}
