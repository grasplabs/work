// Where a page has nothing to show: one of them plays in a few seconds why that is, and then rests there (film/empty.js). While he
// rests nothing is painted.
import { castOf, createEmpty, moods, scenes } from "./film/empty.js";
import { FOOT, alone, isNight } from "./figure.js";
import { lens, roomOf } from "./frame.js";
import { onStage, still } from "./loop.js";
import { nameOf, partsOf } from "./mix.js";
import { plain } from "./plain.js";
import { fine, supported, takePlace } from "./theatre.js";
import { say } from "./who.js";

export { moods };

const HIGH = 180; // of a host that has no height of its own
const UNDER = 0.4; // so much of the floor is seen before his feet, in units
const SOFT = 0.8; // beside all he needs his picture runs out over this much, so that no light on the floor ever ends in a line
const MOST = 2200; // it is never more pixels wide
const REACH = 1.5; // so many heights away the pointer still matters to him

/**
 * Where his picture lies over a host of w by h, and a camera for it. The host says how large he is; what he reaches out for goes on
 * past it on all sides, so nothing of him is cut off: over it, and below it. page: as wide as it may get.
 */
export function lay(view, w, h, page = Infinity) {
  const { high, over = 0, below = 0.1, wide } = view;
  const unit = Math.min(h / high, page / wide);
  const tall = high + over + below;
  const width = Math.min(page, (wide + 2 * SOFT) * unit);
  const height = tall * unit;
  const side = Math.min(SOFT * unit, 0.24 * width);
  return {
    unit, width, height, round: view.round ?? { at: 0.45, high: 0.8, from: 0.62 }, rises: 0.36 * unit, left: (w - width) / 2, top: h - (high + over) * unit,
    camera: lens(tall, (tall - UNDER - below) / tall)(width / height),
    /** Over how much of itself it runs out: at its sides, at the top and at the bottom. */
    edge: [side, 0.12 * unit, 0.2 * unit],
  };
}
/** What a scene needs of the stage when this one plays it. */
export const viewFor = (mood, name) => scenes[mood].view(roomOf(name));

/**
 * mood: "nothing" yet, nothing found by a "search", all "done", "locked", "offline", "broken", or "lost": no page here. soul: who plays
 * it, any design; left out, the one it was written for. night: as in mountFigure.
 */
export function mountEmpty(host, { mood = "nothing", soul: who = null, seed = 1, night } = {}) {
  if (!scenes[mood]) {
    say(`there is no empty screen called ${JSON.stringify(mood)}. The one for nothing yet stands there.`);
    mood = "nothing";
  }
  const name = who === null ? scenes[mood].who : nameOf(partsOf(who));
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true"); // the words under it say the same
  canvas.width = canvas.height = 1;
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  if (!host.clientHeight) host.style.height = `${HIGH}px`;
  host.replaceChildren(canvas);

  const quiet = still();
  let own = supported();
  let empty = null;
  let box = null;
  let owed = 0;
  let was = 0; // where he was in the last picture
  let dark = night ?? 0;
  let darkNow = dark;
  let asked = 0; // when he last looked whether the page is dark
  let since = 0;
  let near = 0;
  let seen = null;
  const place = takePlace({
    host, names: () => castOf(mood, name), paint,
    wake() {
      empty = createEmpty(mood, { name, seed });
      dark = darkNow = night ?? isNight(host);
      if (!box) fit();
      if (box) empty.step(0, box.camera, [box.width, box.height]); // his first pose, in a frame of its own
    },
    coming: glow, sized: fit, shown: () => place.painted && place.ask(),
    failed() {
      own = false;
      fit();
    },
  });

  function fit() {
    const { wide: w, high: h } = place;
    if (!(w > 0) || !(h > 0)) return;
    if (!own) return stand(w, h);
    // Past his host, but never past the page: that would begin to scroll sideways.
    const r = host.getBoundingClientRect();
    const middle = r.left + r.width / 2;
    box = lay(viewFor(mood, name), w, h, Math.max(w, 2 * Math.min(middle, document.documentElement.clientWidth - middle)));
    // Light on a floor lies there as a pool. In a box it would be a band, and the painter's last thousandth of it still a line on a dark screen.
    const { round, rises } = box;
    const mask = `radial-gradient(50% ${100 * round.high}% at 50% ${100 * round.at}%,#000 ${100 * round.from}%,#0000),linear-gradient(0deg,#0000,#000 ${rises}px)`;
    canvas.style.cssText = `position:absolute;max-width:none;pointer-events:none;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;-webkit-mask-image:${mask};-webkit-mask-composite:source-in;mask-image:${mask};mask-composite:intersect`;
    if (place.painted) place.ask();
  }
  /** While he is made ready a light in his colours stands where he will. */
  function glow() {
    fit();
    if (!own || !box) return;
    const [, light, deep] = partsOf(who ?? { soul: name }).colours;
    canvas.style.background = `radial-gradient(${0.9 * box.unit}px ${1.1 * box.unit}px at 50% 62%,${deep}3d,${light}1f 55%,${light}00)`;
  }
  /** Without WebGL2 he simply stands there. */
  function stand(w, h) {
    canvas.style.cssText = `position:absolute;max-width:none;pointer-events:none;left:${(w - h) / 2}px;top:0;width:${h}px;height:${h}px`;
    plain(canvas, name, { view: alone(name), ground: FOOT }).draw(h);
  }

  function paint(brush) {
    if (!box) fit();
    if (!box) return;
    const dpr = devicePixelRatio || 1;
    const sharp = Math.min(Math.min(2.5, dpr >= 1.5 ? dpr : 2) * fine(), MOST / box.width);
    const [w, h] = [Math.round(box.width * sharp), Math.round(box.height * sharp)];
    // With less motion one picture is enough: the one that says it best.
    if (quiet && !place.painted) for (const to = scenes[mood].still; empty.time < to; ) empty.step(1 / 30, box.camera, [w, h]);
    for (const soul of empty.souls) soul.stance.night = darkNow;
    empty.step(owed, box.camera, [w, h]);
    owed = 0;
    const pictures = empty.souls.map((soul) => soul.picture(brush.card(soul)));
    // Whoever went out on one side and is on the other now did not fly there: no stroke is painted from here to there.
    const [x] = empty.soul.stance.at;
    const leapt = Math.abs(x - was) > 1;
    was = x;
    brush.lay(canvas, pictures, { ...brush.shutter(), ...(leapt && { smear: 0 }), ...brush.how(empty.soul, box.unit * sharp, 0.8), width: w, height: h, night: darkNow, edge: box.edge.map((e) => e * sharp) });
    if (place.painted) return;
    canvas.style.background = "";
    if (!quiet) canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }

  function step(dt, pointer) {
    if (!own || !place.live) return;
    if (!place.painted) return place.ask();
    since += dt;
    // The page may have turned dark under him.
    if (night === undefined && since > asked) {
      asked = since + 0.4;
      dark = isNight(host);
    }
    const turns = dark !== darkNow;
    if (turns) {
      darkNow += (dark - darkNow) * (1 - Math.exp(-dt * 7));
      if (Math.abs(dark - darkNow) < 0.004 || quiet) darkNow = dark;
    }
    if (!quiet) {
      watch(pointer);
      owed += empty.pass(dt);
    }
    if (turns || owed > 0) place.ask();
  }
  /** He looks at the pointer when it is near him, and only a little. When it lies still he does too: it lies there while somebody reads. */
  function watch(pointer) {
    if (pointer === seen) return;
    seen = pointer;
    let [x, y, on] = [0, 0, 0];
    if (pointer.x > -9000) {
      const r = host.getBoundingClientRect();
      x = (pointer.x - r.left - r.width / 2) / r.height;
      y = (r.top + 0.35 * r.height - pointer.y) / r.height;
      on = Math.max(0, Math.min(1, 2 * (REACH - Math.hypot(x, y))));
    }
    if (on > 0 || near > 0) empty.look(Math.tanh(1.2 * x), Math.tanh(1.2 * y), on);
    near = on;
  }
  const clicked = () => empty?.poke();
  if (!quiet) host.addEventListener("click", clicked);
  const off = onStage(host, step);
  addEventListener("resize", fit); // the page can become narrower while his host stays as it is

  return {
    canvas,
    get mood() { return mood; },
    /** For whoever wants more of him than this (film/empty.js). */
    get playing() { return empty; },
    /** Tells it once more. */
    again() {
      if (!own || !place.painted || quiet) return;
      place.drop(empty.soul);
      for (const s of empty.souls) place.drop(s);
      empty = createEmpty(mood, { name, seed: ++seed });
      owed = 0;
      canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
      place.ask();
    },
    /** What was missing is there again. Comes true when he has been glad of it, and the page can go on. */
    back() {
      if (!own || quiet || !empty) return Promise.resolve();
      return empty.back();
    },
    stop() {
      off();
      removeEventListener("resize", fit);
      host.removeEventListener("click", clicked);
      place.leave(...(empty?.souls ?? []));
      canvas.remove();
    },
  };
}
