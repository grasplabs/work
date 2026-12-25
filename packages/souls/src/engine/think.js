// His own head beside the words that say what he is doing. The thinking itself is the engine's (film/working.js); here it gets
// the calls the app knows from souls-thinking/think.js, on canvases the app hands in and changes as it likes.
import { slots } from "./film/shaders.js";
import { builds } from "./film/shapes.js";
import { smooth } from "./film/math.js";
import { acts, createHead, createWorker, headOf, thinkerOf, thinkers } from "./film/working.js";
import { nameOf, partsOf } from "./mix.js";
import { plainHead } from "./plain.js";
import { supported, takePlace } from "./theatre.js";
import { hold, release } from "./who.js";

/** What a head can do, by name, and how each of the eleven thinks: as it always was handed out here. */
export { acts, supported, thinkers };

const WIDE = 2.5; // his canvas is that many heads wide: what grows on him, hops and tumbles have room
const ROOM = 15 / 28; // nothing of him goes further to the right of his middle than this, in heads: there the words begin
/** Small ones are painted larger than they are shown: that keeps his eyes and what grows on him crisp. */
const finer = (px) => (px <= 100 ? 3 : px <= 240 ? 2 : px <= 480 ? 1.5 : 1);

/**
 * A worker for this Soul (film/working.js): he thinks as he is by nature, with the eyes and the loose things of the head he
 * wears. parts: what his design comes down to (mix.js). ways: what he does differently from his kind.
 */
export function workerFor(soul, { soul: who, head }, { ways, ...more } = {}) {
  const known = thinkers[soul.name];
  const [him, its] = [who, head].map(thinkerOf);
  thinkers[soul.name] = { ...him, eyes: its.eyes, loose: its.loose, ...ways };
  const worker = createWorker(soul, more);
  if (known) thinkers[soul.name] = known;
  else delete thinkers[soul.name];
  return worker;
}

/** While he waits everybody melts into the same drop, and that divides. The engine keeps both with the others, but not where one finds them in a list. */
const drops = Object.getOwnPropertyNames(builds).filter((n) => !Object.prototype.propertyIsEnumerable.call(builds, n));
export const DROP = drops[0] ?? "cairn";

const PAGE = [["uVP", 16], ["uEye", 3], ["uScreen", 4]].map(([k, n]) => [slots[k], n]); // what belongs to the picture and not to him
const LIDS = [slots.uLidL, slots.uLidR];
const EYES = [slots.uFormL + 1, slots.uFormR + 1];
const BENDS = [slots.uFormL + 2, slots.uFormR + 2];
/** So that a canvas that was wiped can be told from one that still has its picture: making it another size sets this back to 10. */
const SIGN = 9;
/** Paints nothing: for whoever only wants to know how he looks. */
const nobody = { add: () => null, drop() {}, warm() {} };
let mounted = 0;

/**
 * seed: two with another seed never think alike; left out, everybody gets another one. outputs: [{ canvas, size }], size is the head in the page's pixels. ways: what
 * he does differently from his kind, such as { own: ["read"] }. front: he faces you and holds still until live(true).
 * lids: how far open his eyes are. eyes: false, and they do not grow when he notices something. night: 1 on a dark page; left
 * out he looks the same on every page, so that a still of him can be kept.
 */
export function mountThinking(design, { seed = 5 + mounted++, outputs = [], ways, front = false, lids = 1, eyes = true, night = 0 } = {}) {
  const src = {};
  const parts = partsOf(design);
  const name = nameOf(parts);
  if (!supported()) return standing(name, outputs, src, lids);

  // He is only made when he is drawn for the first time. What he was asked until then he does as soon as he is there.
  let soul = null;
  let worker = null;
  let view = null;
  let still = null;
  let box = null;
  let began = 0;
  let before = 0; // the time that went by without him
  let hushed = 0;
  function wake() {
    if (worker) return;
    soul = createHead(name, { seed: 1 });
    worker = workerFor(soul, parts, { seed, small: 1, room: ROOM, dots: false, ways });
    worker.start({ now: true });
    // Facing front he is one picture, always the same: whatever he does he comes out of it, and goes back into it.
    view = worker.view(1);
    soul.stance.night = night;
    soul.step(0, view, screen);
    still = Float32Array.from(worker.pictures(nobody, null)[0].numbers);
    began = soul.time;
    const { half, size } = headOf(name);
    box = [0.5, 0.5, half[0] / size / WIDE, half[1] / size / WIDE];
    if (hushed) worker.quiet(hushed);
    if (asked) worker.do(asked);
    for (let t = Math.min(before, 1); t > 1e-6; t -= 1 / 60) worker.step(Math.min(t, 1 / 60));
    owed = Math.min(before, 1);
  }

  const screen = [64, 64];
  let clock = 0;
  let owed = 0;
  let wanted = !front;
  let alive = front ? 0 : 1; // 0: that one picture, 1: as he moves now
  let asked = null;
  let eased = -0.7;
  let gone = false;

  /** What there is to know of each canvas: how large it is painted, and whether it has the picture of him facing front. */
  const sheets = new WeakMap();
  const pixels = (size) => Math.round(size * WIDE * Math.min(3, devicePixelRatio || 1));
  function sheetOf(canvas, px) {
    let sheet = sheets.get(canvas);
    if (sheet?.px === px) return sheet;
    const wide = Math.round(px * finer(px));
    sheet = {
      px, wide, page: null, front: false, there: false,
      how: {
        width: px, height: px, finer: wide / px, night, ...worker.paint(wide),
        then() {
          sheet.page ??= canvas.getContext("2d");
          sheet.page.miterLimit = SIGN;
          sheet.there = sheet.front;
          // The page takes this as the sign that he is there.
          src.box ??= box;
        },
      },
    };
    sheets.set(canvas, sheet);
    return sheet;
  }
  /** Whether nothing at all has to be painted: he faces front, and that is what is on every canvas. */
  function same() {
    if (alive > 0 || act() !== null) return false;
    for (let i = 0; i < outputs.length; i++) {
      const { canvas, size } = outputs[i];
      const sheet = sheets.get(canvas);
      if (!sheet?.there || sheet.px !== pixels(size) || canvas.width !== sheet.px || canvas.height !== sheet.px || sheet.page.miterLimit !== SIGN) return false;
    }
    return true;
  }

  const needs = [name, ...drops];
  const place = takePlace({
    names: () => needs,
    wake,
    paint(brush) {
      for (let i = 0; i < outputs.length; i++) {
        const { canvas, size } = outputs[i];
        const px = pixels(size);
        if (!px) continue;
        const sheet = sheetOf(canvas, px);
        const card = brush.card(soul);
        screen[0] = screen[1] = sheet.wide;
        soul.stance.night = night;
        soul.step(owed, view, screen);
        owed = 0;
        const pictures = worker.pictures(brush.painter, card);
        // What is behind him comes first in that list.
        for (const p of pictures) if (p.gpu === card) dress(p.numbers);
        sheet.front = alive <= 0;
        sheet.there = false;
        brush.lay(canvas, pictures, sheet.how);
        // For the next canvas his numbers are other ones, so this one cannot wait for the rest of the page.
        if (outputs.length > 1) brush.now();
      }
    },
    lost: () => worker?.forget(),
    left: (painter) => worker?.end(painter),
    failed() {
      Object.defineProperties(api, Object.getOwnPropertyDescriptors(standing(name, outputs, src, lids)));
      api.draw();
    },
  });

  /** How he is shown now: somewhere between that one picture and what he does. These numbers are made anew for every picture. */
  function dress(U) {
    const much = smooth(0, 1, alive);
    if (much < 1) for (let i = 0, k = 0; i < U.length; i++) {
      while (k < PAGE.length && i === PAGE[k][0]) i += PAGE[k++][1];
      U[i] = still[i] + (U[i] - still[i]) * much;
    }
    // The light in him wanders, but never far from where it is in the still.
    U[slots.uEye + 3] = began + 5 * Math.sin(clock * 0.2) * much;
    for (const k of LIDS) U[k] = Math.max(0.1, U[k] * lids);
    // Shut, they hang: he sleeps.
    for (const k of BENDS) U[k] -= 1.3 * smooth(0.3, 0, lids);
    if (!eyes && worker.act === "notice") for (const k of EYES) U[k] /= Math.max(1, worker.weight.get("high"));
  }
  const act = () => asked ?? worker?.act ?? null;

  const api = {
    outputs,
    src,
    get act() { return act(); },
    get settled() { return act() === null && src.box !== undefined && clock > 0.5 && clock - eased > 1.2 && (alive === 0 || worker.weight.get("open") > 0.9); },
    get front() { return act() === null && alive === 0; },
    get ready() { return true; },
    do(what, from = 0) {
      if (gone) return;
      // Reading, searching, writing and waiting he keeps up until he is told null.
      if (what === null) {
        if (!worker) asked = null;
        return worker?.do(null);
      }
      if (!acts[what] && what !== "wait") return;
      asked = what;
      worker?.do(what);
      if (from > 0) api.step(from);
    },
    quiet(seconds) {
      hushed = Math.max(hushed, seconds);
      worker?.quiet(seconds);
      if (asked) worker?.do(asked);
    },
    live(on) { wanted = on; },
    step(dt) {
      if (!(dt > 0) || gone) return;
      clock += dt;
      const busy = act() !== null;
      if (busy) eased = clock;
      const to = wanted || busy ? 1 : 0;
      alive += Math.max(-3 * dt, Math.min((busy ? 7 : 3) * dt, to - alive));
      if (alive <= 0) return;
      if (!worker) return (before += dt);
      worker.step(dt);
      owed += dt;
      if (asked && worker.act !== null) asked = null;
    },
    draw() { if (outputs.length && !gone && !same()) place.ask(); },
    stop() {
      if (gone) return;
      gone = true;
      place.leave(soul);
    },
  };
  return api;
}

/** Without WebGL2: a still of his head, on every canvas once. */
function standing(name, outputs, src, lids) {
  const drawn = new WeakSet();
  const nothing = () => {};
  hold(name);
  let gone = false;
  return {
    outputs, src, act: null, settled: true, front: true, ready: true, do: nothing, quiet: nothing, live: nothing, step: nothing,
    stop() {
      if (!gone) release(name);
      gone = true;
    },
    draw() {
      for (const { canvas, size } of outputs) {
        if (drawn.has(canvas) || gone) continue;
        drawn.add(canvas);
        plainHead(canvas, name, size, { wide: WIDE, lids });
        src.box = [0.5, 0.5, 0.2, 0.2];
      }
    },
  };
}

/** A still of his head alone, `size` pixels square: all that can be seen of it, in the middle. */
export async function headPicture(design, { size = 96, night = 0 } = {}) {
  const large = document.createElement("canvas");
  const head = mountThinking(design, { front: true, night, outputs: [{ canvas: large, size: size / Math.min(3, devicePixelRatio || 1) }] });
  while (head.src.box === undefined) {
    head.draw();
    await new Promise((r) => requestAnimationFrame(r));
  }
  head.stop();
  const { width: w } = large;
  const seen = large.getContext("2d").getImageData(0, 0, w, w).data;
  let [left, top, right, bottom] = [w, w, 0, 0];
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (seen[(y * w + x) * 4 + 3] > 40) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const side = Math.max(right - left, bottom - top, 1) / 0.88;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d");
  c.imageSmoothingQuality = "high";
  c.drawImage(large, (left + right - side) / 2, (top + bottom - side) / 2, side, side, 0, 0, size, size);
  return canvas;
}
