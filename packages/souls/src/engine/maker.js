// The place where somebody makes a Soul of his own. What happens on it is film/maker.js; here is what the page has to do with it: which
// builds a choice comes down to, where on the stage a click on the page is, and that whoever is wanted next is made ready in time.
import { ballOf, createMaker } from "./film/maker.js";
import { createSoul } from "./film/soul.js";
import { lay } from "./empty.js";
import { FOOT, alone, isNight } from "./figure.js";
import { onStage, still } from "./loop.js";
import { nameOf, partsOf } from "./mix.js";
import { plain } from "./plain.js";
import { fine, supported, takePlace, warm } from "./theatre.js";
import { hold, own, release } from "./who.js";

/** Who he is before anybody has chosen: the same white one who stands there when the first meeting ends (meet.js). */
export const CLAY = { soul: "sol", palette: ["#ffffff", "#f4f5f7", "#e3e5ea", "#c9ccd5"] };
/** So much of the stage is to be seen: all of the tallest, a hop over him, and the colours below that the drops come from. */
export const VIEW = { high: 3.3, over: 1.05, below: 1.5, wide: 5 };
const HIGH = 260; // of a host that has no height of its own
const DOT = 11; // half as wide a dot is on the page, in px: so large is a drop when it jumps off
const FRONT = 0.9; // so far before him a drop begins
const MOST = 2000; // it is never more pixels wide
const REACH = 1.2; // so many heights away the pointer still matters to him
const SIDES = 0.09; // over this share of its width his picture runs out at its sides

/** A design as the two things that are chosen here: a shape, and a dye for it. Each has a key, so that it is known when it is another. */
export function split(design) {
  const { soul, head, body, colours, wears } = partsOf(design);
  return { shape: { key: `${soul} ${head} ${body}`, soul, head, body }, dye: { key: wears ?? colours.join(" "), colours, wears } };
}
const like = (soul) => ({ key: `${soul} ${soul} ${soul}`, soul, head: soul, body: soul });
const DROP = like("dew"); // his head is the roundest
const CAIRN = like("cairn");
/** What createMaker wants to know of builds. seen(name): told of each before it is used. */
export function casting(seen = () => {}) {
  const named = (shape, { colours, wears }) => {
    const name = nameOf({ ...(shape.key === "cairn" ? CAIRN : shape), colours, wears });
    seen(name);
    return name;
  };
  return { named, dropped: (dye) => named(DROP, dye) };
}
/** Where on the stage a place in his picture is, so far before him. x, y: in px, from the upper left corner of the picture. */
export function onto({ camera, width, height }, x, y, z = FRONT) {
  const { eye, x: a, y: b, z: c, f, aspect } = camera;
  const nx = ((2 * x) / width - 1) * (aspect / f), ny = (1 - (2 * y) / height) / f;
  const way = [0, 1, 2].map((k) => a[k] * nx + b[k] * ny - c[k]);
  const far = (z - eye[2]) / way[2];
  return [eye[0] + way[0] * far, eye[1] + way[1] * far, z];
}

/**
 * design: who he becomes when nobody chooses. Until somebody does he is white and sleeps. night: as in mountFigure.
 * What comes back: choose(design, from), surprise(design), typing(name, from), hello(), back(), stop(). from: { x, y } in the window.
 */
export function mountMaker(host, { design, seed = 1, night } = {}) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true"); // what he is and what he does is said by the words round him
  canvas.width = canvas.height = 1;
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  if (!host.clientHeight) host.style.height = `${HIGH}px`;
  host.replaceChildren(canvas);

  const quiet = still();
  const first = split(design);
  let able = supported();
  let gone = false;
  let maker = null;
  let calm = null; // with less motion he only stands there
  let box = null;
  let owed = 0;
  let dark = night ?? 0, darkNow = dark, asked = 0, since = 0, seen = null;
  let last = null; // what was chosen last
  const before = []; // what was asked of him before he was there

  // Whoever is needed here is kept for as long as this place is, and made ready before he is to be seen.
  const kept = new Set();
  const isReady = new Set();
  const keep = (name) => {
    if (kept.has(name)) return;
    kept.add(name);
    hold(name);
  };
  const cast = casting(keep);
  const add = (name, build) => {
    own(name, build);
    keep(name);
  };
  const called = new Set();
  function ready(name) {
    if (!called.has(name)) {
      called.add(name);
      warm(name).then(() => isReady.add(name));
    }
    return isReady.has(name);
  }
  const start = cast.named(split(CLAY).shape, split(CLAY).dye);

  const place = takePlace({
    host, names: () => (maker ? maker.names : [calm?.name ?? start]), paint,
    wake() {
      dark = darkNow = night ?? isNight(host);
      if (!box) fit();
      if (quiet) stand();
      else {
        maker = createMaker({ ...cast, clay: split(CLAY), first, ready, seed, add });
        maker.settles(box.camera, [box.width, box.height]);
        for (const go of before.splice(0)) go();
      }
    },
    coming: fit, sized: fit, shown: () => place.painted && place.ask(),
    failed() {
      able = false;
      fit();
    },
  });

  function fit() {
    const { wide: w, high: h } = place;
    if (!(w > 0) || !(h > 0)) return;
    if (!able) return draws(w, h);
    const r = host.getBoundingClientRect(), middle = r.left + r.width / 2;
    box = lay(VIEW, w, h, Math.max(w, 2 * Math.min(middle, document.documentElement.clientWidth - middle)));
    const mask = `linear-gradient(90deg,#0000,#000 ${100 * SIDES}%,#000 ${100 - 100 * SIDES}%,#0000)`;
    canvas.style.cssText = `position:absolute;z-index:1;max-width:none;pointer-events:none;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;-webkit-mask-image:${mask};mask-image:${mask}`;
    if (place.painted) place.ask();
  }
  /** Without WebGL2 he simply stands there, as whoever was chosen. */
  function draws(w, h) {
    const name = nameOf(partsOf(last ?? design));
    canvas.style.cssText = `position:absolute;max-width:none;pointer-events:none;left:${(w - h) / 2}px;top:0;width:${h}px;height:${h}px`;
    plain(canvas, name, { view: alone(name), ground: FOOT }).draw(h);
  }
  /** And with less motion too, but as he really looks. */
  function stand() {
    const { shape, dye } = split(last ?? CLAY);
    if (calm) place.drop(calm);
    calm = createSoul(cast.named(shape, dye), { seed });
    for (let i = 0; i < 20; i++) calm.step(1 / 30, box.camera, [box.width, box.height]);
  }

  function paint(brush) {
    if (!box) fit();
    if (!box) return;
    const dpr = devicePixelRatio || 1;
    const sharp = Math.min(Math.min(2.5, dpr >= 1.5 ? dpr : 2) * fine(), MOST / box.width);
    const [w, h] = [Math.round(box.width * sharp), Math.round(box.height * sharp)];
    const souls = quiet ? [calm] : maker.souls;
    for (const s of souls) s.stance.night = darkNow;
    if (quiet) calm.step(0, box.camera, [w, h]);
    else maker.step(owed, box.camera, [w, h]);
    owed = 0;
    const pictures = souls.map((s, i) => {
      const picture = s.picture(brush.card(s));
      picture.floor = i === 0 || s.stance.at[1] > 0.1; // what is below the floor throws no light on it
      return picture;
    });
    brush.lay(canvas, pictures, { ...brush.shutter(), ...brush.how(souls[0], box.unit * sharp, 0.8), width: w, height: h, night: darkNow, edge: box.edge.map((e) => e * sharp) });
    if (!place.painted) canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }
  function step(dt, pointer) {
    if (!able || !place.live) return;
    if (!place.painted) return place.ask();
    since += dt;
    if (night === undefined && since > asked) {
      asked = since + 0.4;
      dark = isNight(host);
    }
    const turns = dark !== darkNow;
    if (turns) {
      darkNow += (dark - darkNow) * (1 - Math.exp(-dt * 7));
      if (Math.abs(dark - darkNow) < 0.004 || quiet) darkNow = dark;
    }
    if (quiet) return turns && place.ask();
    watch(pointer);
    owed += dt;
    place.ask();
  }
  function watch(pointer) {
    if (pointer === seen) return;
    seen = pointer;
    if (pointer.x < -9000) return maker.look(0, 0, 0);
    const r = host.getBoundingClientRect();
    const x = (pointer.x - r.left - r.width / 2) / r.height, y = (r.top + 0.35 * r.height - pointer.y) / r.height;
    maker.look(Math.tanh(1.2 * x), Math.tanh(1.2 * y), Math.max(0, Math.min(1, 2 * (REACH - Math.hypot(x, y)))));
  }
  const clicked = () => maker?.poke();
  if (!quiet) host.addEventListener("click", clicked);
  const off = onStage(host, step);
  addEventListener("resize", fit);

  /** A place in the window, on his stage. */
  const spot = (at, z) => {
    const r = canvas.getBoundingClientRect();
    return onto(box, at.x - r.left, at.y - r.top, z);
  };
  /** Now, or as soon as he is there. */
  const soon = (go) => {
    if (gone) return;
    if (maker) go();
    else before.push(go);
  };
  return {
    canvas,
    /** For whoever wants more of him than this (film/maker.js). */
    get playing() { return maker; },
    choose(to, from = null) {
      last = to;
      const { shape, dye } = split(to);
      if (!able) return fit();
      if (quiet) {
        if (box && calm) stand();
        return place.ask();
      }
      soon(() => maker.choose(shape, dye, from && [...spot(from, FRONT), DOT / box.unit]));
    },
    surprise(to) {
      last = to;
      const { shape, dye } = split(to);
      if (!able) return fit();
      if (quiet) {
        if (box && calm) stand();
        return place.ask();
      }
      soon(() => maker.surprise(shape, dye));
    },
    typing(name, from = null) {
      if (able && !quiet) soon(() => {
        const at = from && spot(from, FRONT);
        maker.types(name, at && { x: at[0], y: at[1] });
      });
    },
    stop() {
      if (gone) return;
      gone = true;
      off();
      removeEventListener("resize", fit);
      host.removeEventListener("click", clicked);
      place.leave(...(maker ? [maker.soul, ...maker.drops] : [calm]));
      for (const name of kept) release(name);
      canvas.remove();
    },
  };
}
export { ballOf };
