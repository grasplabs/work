// One painter for the whole page: a hidden canvas with the only WebGL2 context, because a browser allows few of them.
// Whoever wants to be seen asks. Once all who run in this frame have asked, they are painted side by side on that canvas, all in
// one go, and then each picture is copied onto the 2D canvas it is for. Whoever is out of sight costs nothing: he is not made
// ready before he is almost in view, and when too many have gone by, the first of them is forgotten.
import { painted, skin as usual } from "./film/look.js";
import { createKeeper } from "./film/pace.js";
import { createPainter } from "./film/paint.js";
import { formOf } from "./film/shapes.js";
import { hold, onGone, release, roll, say } from "./who.js";

const SMOOTH = { antialias: (globalThis.devicePixelRatio || 1) < 1.75 }; // on large pixels his hands and what grows on him would end in steps
let sheet = null;
let painter = null;
let refused = false; // no WebGL2 here
const places = new Set();
const asked = new Set();
const ready = new Map(); // whose surfaces are on the graphics card, and when he was last painted
const cards = new Map(); // what each Soul has of his own there

function open() {
  if (painter || refused || sheet || typeof document === "undefined") return painter;
  sheet = document.createElement("canvas");
  sheet.width = sheet.height = 64;
  painter = createPainter(sheet, SMOOTH);
  refused = !painter;
  // The graphics card can be taken away, and given back. Then everything on it is made anew.
  sheet.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    painter = null;
  });
  sheet.addEventListener("webglcontextrestored", () => {
    painter = createPainter(sheet, SMOOTH);
    cards.clear();
    ready.clear();
    for (const p of places) {
      p.painted = 0;
      p.lost?.();
      p.ask();
    }
  });
  return painter;
}
/** Whether this browser can paint them at all. */
export const supported = () => typeof document !== "undefined" && !refused && (open() !== null || !refused);

// ------------------------------------------------------------ how much fits in a frame
// The one on a stage is painted in every frame, whatever happens. The others are painted in every frame as well, as long as that
// goes well. Where frames come late they are painted in every second frame, or every third or fourth: always evenly, half of them
// now and the other half next time, so that nobody stutters. And if that is not enough, all of them a little less finely.
// What goes first is what nobody misses: that they are painted as strokes where they move fast (`smear` in paint.js). moments: of
// how many moments one picture may be made then, for the one on the stage and for the others. fine: how finely they are painted. At the very
// end the one on the stage is painted in every second frame as well (`beat`): that is even, and one late now and then is not.
const step = (every, moments, fine = 1, beat = 1) => ({ every, moments, fine, beat });
const LEVELS = [step(1, [8, 4]), step(1, [4, 1]), step(2, [3, 1]), step(3, [1, 1]), step(4, [1, 1]), step(4, [1, 1], 0.8), step(4, [1, 1], 0.6), step(4, [1, 1], 0.6, 2)];
// On a screen of 120 pictures a second every second one is as smooth as others ever are. So that comes long before anything looks worse.
const QUICK = [step(1, [8, 4]), step(1, [4, 1]), step(2, [8, 4], 1, 2), step(2, [4, 1], 1, 2), step(4, [3, 1], 1, 2), step(8, [1, 1], 1, 2), step(8, [1, 1], 0.8, 2), step(8, [1, 1], 0.6, 2)];
const now_ = () => (pace.keeper.best < 11 ? QUICK : LEVELS)[pace.keeper.level];
// count: the frames so far. busy, load: whether somebody performs, and how many are painted, more or less.
const pace = { keeper: createKeeper({ levels: LEVELS.length }), every: 1, beat: 1, moments: [8, 4], count: 0, frame: -1, spare: 0, free: 0, longest: 0, cost: 0, busy: false, load: 0 };
export const fine = () => now_().fine;
function begin(others, first, busy) {
  const now = document.timeline?.currentTime ?? performance.now();
  if (now === pace.frame) return;
  const gap = now - pace.frame;
  pace.frame = now;
  pace.count++;
  pace.busy = busy;
  pace.load += (others - pace.load) * 0.04;
  const { every, beat, moments } = now_();
  pace.every = every;
  pace.beat = beat;
  // All of them together may take half of a frame.
  const fits = pace.cost ? painter.momentsIn(0.5 * pace.keeper.best, pace.cost) : 8;
  pace.moments = [Math.min(moments[0], fits), fits < 3 ? 1 : moments[1]];
  shrink();
  // A third of a frame may go into somebody new. Where frames take longer than they should anyway, that is a third of those:
  // else he would never come. While somebody performs on a stage it is less.
  const { best } = pace.keeper;
  pace.spare = Math.min(16, Math.max(2, (first ? 0.16 : 0.35) * best, gap < 1000 ? 0.3 * gap * (first ? 0.5 : 1) : 0));
}

/**
 * How long a frame takes in which somebody was painted: from that one to the next. Whether anybody asks to be painted again then is another matter.
 * In the middle of a performance nothing is tried out. And where nothing was painted it is the screen's own pace.
 */
let watched = 0, since = 0, paintedThen = false;
const next = (now) => {
  watched = 0;
  if (paintedThen) pace.keeper.frame(now - since, pace.busy, pace.load);
  else pace.keeper.idle(now - since);
};
function watch(painted) {
  if (watched && pace.frame > since) {
    cancelAnimationFrame(watched);
    next(pace.frame);
  }
  if (watched) return;
  [since, paintedThen] = [pace.frame, painted];
  watched = requestAnimationFrame(next);
}
/**
 * Whether it is his turn in this frame. Everybody keeps the same turn, and there are as many in each: so all of them are painted at the same
 * even pace, however many there are and whoever else comes or goes.
 */
function due(p) {
  const { every, beat, count } = pace;
  if (p.first) return count % beat === 0 || !p.painted;
  if (every === 1 || !p.painted) return true;
  if (p.of !== every) {
    const many = new Array(every).fill(0);
    for (const o of places) if (o.of === every && pace.frame - o.last < 1000) many[o.turn]++;
    [p.of, p.turn] = [every, many.indexOf(Math.min(...many))];
  }
  return (count + p.turn) % every === 0;
}

/** The hidden canvas grows with the largest picture there is, such as one of the hug. When nobody needs that any more it is given back. */
const used = { wide: 64, high: 64, frames: 0 };
function shrink() {
  if (++used.frames < 600) return;
  if (sheet.width * sheet.height > 2.5 * used.wide * used.high) [sheet.width, sheet.height] = [used.wide, used.high];
  used.wide = used.high = 64;
  used.frames = 0;
}

// ------------------------------------------------------------ making somebody ready
// His outline first, and in the last step his skin: twenty-five thousand places, which take less than a millisecond (film/core.js),
// and three or so where that is not to be had. Between them, only once on a page, what everybody has alike: that takes longer.
const pots = new Map();
function* cook(name) {
  formOf(name);
  yield;
  while (painter.share()) yield;
  yield;
  painter.warm(name);
}
/** Goes on with him for so many milliseconds. Says whether he is ready. */
function prepare(name, ms) {
  if (!pots.has(name)) pots.set(name, cook(name));
  const pot = pots.get(name);
  const end = performance.now() + ms;
  do if (pot.next().done) {
    pots.delete(name);
    ready.set(name, pace.frame);
    makeRoom();
    return true;
  } while (performance.now() < end);
  return false;
}
/** So many stay ready though nobody sees them now, for when they come back. */
const KEPT = 40;
function makeRoom() {
  if (ready.size <= KEPT) return;
  const seen = new Set();
  for (const p of places) if (p.host ? p.near : pace.frame - p.last < 4000) for (const n of p.names()) seen.add(n);
  const idle = [...ready].filter(([n]) => !seen.has(n)).sort((a, b) => a[1] - b[1]);
  for (const [name] of idle.slice(0, ready.size - KEPT)) forget(name);
}
/** His surfaces go off the graphics card, and his pictures off the page: he is out of sight. When he comes back he is made ready again. */
function forget(name) {
  pots.delete(name);
  if (!ready.delete(name) || !painter) return;
  for (const [soul, card] of cards) if (soul.name === name) {
    painter.drop(card);
    cards.delete(soul);
  }
  painter.forget(name);
  for (const p of places) if (p.painted && p.host && p.names().includes(name)) {
    p.painted = 0;
    p.awake = false;
    p.rest?.();
  }
}
onGone(forget);

/** There will be no picture of him: whoever put him here shows something else instead. */
function fail(p) {
  if (p.broken) return;
  p.broken = true;
  asked.delete(p);
  p.failed?.();
}

let soon = false;
let later = 0;
let whose = null; // whose picture is being asked for
const wait = () => (later ||= requestAnimationFrame(flush));
function flush() {
  soon = false;
  if (later) cancelAnimationFrame(later);
  later = 0;
  if (!asked.size) return;
  if (!open()) {
    if (refused) asked.clear();
    return;
  }
  // Taken away a moment ago, and nobody has said so yet: a picture now would be an empty one.
  if (painter.lost()) return;
  const rest = pace.free - performance.now();
  if (rest > 0 && rest <= REST) return wait();
  let others = 0;
  for (const p of asked) if (!p.first) others++;
  begin(others, asked.size > others, [...asked].some((p) => p.first && (p.busy?.() ?? true)));
  let compiled = false;
  try {
    compiled = painter.ready();
  } catch (e) {
    // This graphics card does not take the shaders. The page goes on without them.
    say(`nobody can be painted here (${e.message.slice(0, 200)}).`);
    refused = true;
    asked.clear();
    for (const p of [...places]) fail(p);
    return;
  }
  if (!compiled) watch(false);
  // The screen is asked how fast it is by itself (film/pace.js): everybody waits for a frame or two.
  if (compiled && pace.keeper.hold > 0) {
    watch(false);
    return wait();
  }
  // A stage comes first. Then whoever was never painted, and of those who can be seen first.
  const line = [...asked].sort((a, b) => b.first - a.first || (a.painted ? 1 : 0) - (b.painted ? 1 : 0) || (a.painted ? 0 : (b.seen ? 1 : 0) - (a.seen ? 1 : 0)));
  const fresh = new Set();
  for (const p of line) for (const name of p.names()) {
    if (ready.has(name) || pace.spare <= 0) continue;
    const from = performance.now();
    const more = ready.size > 0; // the first of all also pays for what everybody shares
    const done = prepare(name, p.first ? Math.max(pace.spare, 10) : pace.spare);
    const took = performance.now() - from;
    if (took > 1) pace.keeper.excuse();
    if (more) pace.longest = Math.max(pace.longest, took);
    // One is ready: the last step is the largest, so that is enough for this frame.
    if (done) fresh.add(name);
    pace.spare = done ? 0 : pace.spare - took;
  }
  let waking = 0; // milliseconds spent in this frame on making somebody
  for (const p of line) {
    if (!due(p)) continue;
    if (!compiled || p.names().some((n) => !ready.has(n) || (fresh.has(n) && !p.first))) continue;
    // Whatever goes wrong with one of them, the others go on.
    try {
      if (p.wake && !p.awake) {
        // He himself is made in a frame of its own as well, and not too many of them in one.
        if (!p.first && waking > 4) continue;
        const from = performance.now();
        p.wake();
        p.awake = true;
        waking += performance.now() - from;
        if (waking > 1) pace.keeper.excuse();
        if (!p.first) continue;
      }
      asked.delete(p);
      whose = p;
      p.paint(brush);
    } catch (e) {
      say(`${p.names()[0]} cannot be painted (${e.message}).`);
      fail(p);
    }
    for (const n of p.names()) ready.set(n, pace.frame);
    p.painted++;
    p.last = pace.frame;
  }
  whose = null;
  try {
    finish();
  } catch (e) {
    round.length = 0;
    say(`this round cannot be painted (${e.message}).`);
  }
  if (asked.size) wait();
}

// ------------------------------------------------------------ all of them in one go
const round = []; // the pictures of this frame that are still to be painted
/** Finds each of them a place on the hidden canvas, the tall ones first, row after row. Says how large that has to be. */
function spread(jobs) {
  const wide = Math.max(1024, ...jobs.map((j) => j.w), Math.min(2560, Math.sqrt(jobs.reduce((n, j) => n + j.w * j.h, 0) * 1.1)));
  let [x, y, row, right] = [0, 0, 0, 0];
  for (const j of [...jobs].sort((a, b) => b.h - a.h)) {
    if (x + j.w > wide) [x, y, row] = [0, y + row, 0];
    j.x = x;
    j.y = y;
    x += j.w;
    right = Math.max(right, x);
    row = Math.max(row, j.h);
  }
  return [right, y + row];
}
const LARGEST = 6e6; // so many pixels in one go, and no more
const HEAVY = 25; // where one go takes so many milliseconds there is no graphics card, and it is the page's own time
const REST = 250; // so many milliseconds are left to the page after one at most: the very first also makes ready what all of them share
/** Paints all that is waiting, and hands every picture to the canvas it is for. */
function finish() {
  if (!round.length) return;
  watch(true);
  const from = performance.now();
  while (round.length) {
    let n = 0;
    for (let area = 0; n < round.length && (n === 0 || area + round[n].w * round[n].h < LARGEST); n++) area += round[n].w * round[n].h;
    const jobs = round.splice(0, n);
    const [w, h] = spread(jobs);
    const [W, H] = [w, h].map((v) => Math.ceil(v / 128) * 128);
    if (sheet.width < w || sheet.height < h) [sheet.width, sheet.height] = [Math.max(sheet.width, W), Math.max(sheet.height, H)];
    used.wide = Math.max(used.wide, W);
    used.high = Math.max(used.high, H);
    const list = jobs.map((j) => {
      j.how.x = j.x;
      j.how.y = j.y;
      return j.how;
    });
    const go = () => painter.drawAll(list);
    go();
    // What a stage costs here is found out once, while he on it is not to be seen yet.
    if (jobs[0].first && !pace.cost && painter.ready()) {
      pace.cost = painter.cost(go);
      pace.keeper.excuse(6);
    }
    for (const { out, width, height, w: from, h: high, x, y, then } of jobs) {
      if (out.width !== width || out.height !== height) {
        out.width = width;
        out.height = height;
      }
      const page = out.getContext("2d");
      page.setTransform(1, 0, 0, 1, 0, 0);
      page.globalAlpha = 1;
      page.globalCompositeOperation = "copy";
      page.imageSmoothingQuality = "high";
      page.drawImage(sheet, x, sheet.height - y - high, from, high, 0, 0, width, height);
      page.globalCompositeOperation = "source-over";
      then?.();
    }
  }
  // The page has as much time for itself then as this took, before anybody is painted again: else whatever else is on it stands still.
  const now = performance.now();
  if (now - from > HEAVY) pace.free = now + Math.min(now - from, REST);
}

const brush = {
  /** What this Soul has of his own on the graphics card. */
  card(soul) {
    if (!cards.has(soul)) cards.set(soul, painter.add(soul.name));
    return cards.get(soul);
  },
  get painter() { return painter; },
  /**
   * Paints `pictures` (what Souls hand out, paint.js) at that size for the canvas `out`. That happens at the end of this round, together
   * with all others; `then` is called when it is there, and `now()` does not wait for the others. how: the rest of what painter.draw
   * wants to know. finer: painted that many times as large as `out` and made smaller again, for a very small one. edge: over how
   * many pixels he runs out at the sides, the top and the bottom of his picture.
   */
  lay(out, pictures, { width, height, finer = 1, edge = null, then = null, ...how }) {
    // Nobody can be in two pictures of one go: his numbers are only there once.
    if (round.some((j) => j.pictures.some((p) => pictures.some((q) => q.gpu.block === p.gpu.block)))) finish();
    const [w, h] = [Math.round(width * finer), Math.round(height * finer)];
    // `how` goes on to the brush as it is: what the brush wants to know besides is written into it.
    how.souls = pictures;
    how.width = w;
    how.height = h;
    how.edge = edge && finer !== 1 ? edge.map((e) => e * finer) : edge;
    if (finer > 1) how.share = 0.5;
    round.push({ first: Boolean(whose?.first && !whose.painted), out, pictures, width, height, w, h, x: 0, y: 0, then, how });
  },
  now: () => finish(),
  /**
   * How the shutter stands for whoever is being painted now, for `lay`. It stays open while he moves, but not over a pause: what he was
   * before that has nothing to do with now.
   */
  shutter(skin = null) {
    const moments = pace.moments[whose?.first ? 0 : 1];
    return { moments, smear: whose?.painted && moments > 1 && pace.frame - whose.last < 150 ? skin?.smear ?? usual.smear : 0 };
  },
  /** How soft he is and how far his glow goes, where one of the stage's units is `unit` pixels: a small one has a small glow. */
  how(soul, unit, reach = 1) {
    const { skin } = soul.stance;
    return painted({ ...skin, reach: (skin?.reach ?? usual.reach) * reach }, unit * 3.673 * (soul.rig.form.build.size ?? 1));
  },
  /** Paints one Soul as he stands now. floor: with his shadow and his light on the floor. reach: a share of the usual glow. */
  paint(out, soul, { unit, floor = true, reach = 1, ...rest }) {
    const picture = soul.picture(brush.card(soul));
    picture.floor = floor;
    brush.lay(out, [picture], { ...brush.shutter(soul.stance.skin), ...brush.how(soul, unit, reach), ...rest });
  },
};

// ------------------------------------------------------------ what is on the page, and how large
const hosts = new Map();
let eyes = []; // everything that watches the hosts
const NEAR = "100% 0px"; // one more window above it, and one below
function observe(p) {
  if (!eyes.length) {
    const each = (f) => (list) => {
      for (const e of list) if (hosts.has(e.target)) f(hosts.get(e.target), e);
    };
    // Who is about to be seen: because the page scrolls, or because he is in a list that scrolls by itself. That takes one each.
    // Some browsers count the margin of a list for the page as well, and with both margins in one they look three windows far.
    const close = (by) => each((p, e) => {
      p.by[by] = e.isIntersecting;
      p.near = p.by.page || p.by.list;
      first(p);
    });
    eyes = [
      new IntersectionObserver(each((p, e) => {
        p.seen = e.isIntersecting;
        if (p.seen) p.shown?.();
      })),
      new IntersectionObserver(close("page"), { rootMargin: NEAR }),
      new IntersectionObserver(close("list"), { scrollMargin: NEAR }),
      new ResizeObserver(each((p, e) => {
        p.wide = e.contentRect.width;
        p.high = e.contentRect.height;
        p.sized?.();
        first(p);
      })),
    ];
  }
  hosts.set(p.host, p);
  for (const o of eyes) o.observe(p.host);
}
/** Whoever is almost in view gets his first picture, whether anybody moves him or not. */
function first(p) {
  if (!p.near || !(p.wide > 0) || p.painted) return;
  p.coming?.();
  p.ask();
}

/**
 * A place at the painter for something on the page.
 * host: the element it stands in, or none for what is drawn wherever it is asked for. names(): which Souls it needs; as long as
 * it has its place the engine knows them. paint(brush): paints it now. first: it never waits. busy(): whether it is in the middle of
 * something that must not stutter.
 * wake(): makes whatever he needs before his first picture. coming(), sized(), shown(): told when he is about to come into view
 * for the first time, when its host has another size, and when it comes into view. rest(): he is far out of sight, and his
 * picture is needed no longer. lost(): the graphics card has forgotten everything. failed(): he cannot be painted here.
 * left(painter): the place is given up; now is the time to let go of what is on the card.
 */
export function takePlace({ host = null, names, paint, first: early = false, busy, wake, coming, sized, shown, rest, lost, failed, left }) {
  let gone = false;
  const mine = names();
  mine.forEach(hold);
  const p = {
    host, names, paint, busy, wake, coming, sized, shown, rest, lost, failed, first: early ? 1 : 0, painted: 0, last: -1, of: 0, turn: 0, awake: false, broken: false, seen: !host, near: !host, by: {}, wide: host ? 0 : 1, high: host ? 0 : 1,
    /** Whether it is worth moving on: something of it can be seen. */
    get live() { return !gone && !p.broken && p.wide > 0 && !document.hidden && (p.painted ? p.seen : p.near); },
    ask() {
      if (gone || p.broken || !(p.wide > 0) || !(p.painted ? p.seen : p.near)) return;
      asked.add(p);
      // In a hidden tab the browser calls for no frames: he waits until somebody looks.
      if (document.hidden) return wait();
      if (soon) return;
      soon = true;
      queueMicrotask(flush);
    },
    /** Lets go of it, and of these Souls. */
    leave(...souls) {
      if (gone) return;
      gone = true;
      places.delete(p);
      asked.delete(p);
      if (host) {
        hosts.delete(host);
        for (const o of eyes) o.unobserve(host);
      }
      if (painter) left?.(painter);
      for (const s of souls) if (s) p.drop(s);
      mine.forEach(release);
      if (places.size) return;
      // The last one closes the door: nothing runs or listens any more, and the hidden canvas is small again.
      for (const o of eyes) o.disconnect();
      eyes = [];
      if (later) cancelAnimationFrame(later);
      later = 0;
      pace.keeper.level = 0;
      if (!sheet || !painter) return;
      sheet.width = sheet.height = 64;
      painter.rest();
    },
    drop(soul) {
      if (painter && cards.has(soul)) painter.drop(cards.get(soul));
      cards.delete(soul);
    },
  };
  places.add(p);
  if (host) observe(p);
  return p;
}
/** Whether a frame that took so long came in time, on this screen. */
export const inTime = (gap) => gap < Math.max(30, 1.4 * pace.keeper.best);
/** Something else takes its time in this frame, and that passes: nobody is to conclude from it that this machine is slow. */
export const excuse = () => pace.keeper.excuse();
/** Whether somebody performs on a stage just now: what can wait, waits. */
export const performing = () => pace.busy;
/** Makes somebody ready ahead of time, in quiet slices like anybody else. */
export const warm = (name) => new Promise((done) => {
  const leave = () => {
    p.leave();
    done();
  };
  const p = takePlace({ names: () => [name], paint: () => queueMicrotask(leave), failed: leave });
  p.ask();
});
/** For tests: what the theatre is doing. */
export const state = () => ({
  places: places.size, asked: asked.size, waiting: later !== 0, sheet: sheet && [sheet.width, sheet.height], every: pace.every, beat: pace.beat, moments: pace.moments, cost: pace.cost, late: pace.keeper.late, warm: [...ready.keys()], cooking: pots.size, cards: cards.size, longest: pace.longest, ...roll(), lost: painter?.lost() ?? null,
});
