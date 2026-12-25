// A Soul on his card, the whole figure: he breathes, shifts his weight, looks about, and now and then waves. The app lets his
// time go by with `step`; the group hug takes the lead with `play`.
import { acts, span } from "./film/acts.js";
import { skin } from "./film/look.js";
import { lights } from "./film/poses.js";
import { ARM, SIZE, slots } from "./film/shaders.js";
import { formOf } from "./film/shapes.js";
import { createSoul } from "./film/soul.js";
import { lens, roomOf, viewOf } from "./frame.js";
import { createLed } from "./led.js";
import { still } from "./loop.js";
import { lab, nameFor, nameOf, partsOf, toHex } from "./mix.js";
import { plain } from "./plain.js";
import { fine, supported, takePlace, warm } from "./theatre.js";
import { hold, release } from "./who.js";

/** How all of them look: change a number and everybody follows (film/look.js). */
export { skin };

/** However far he reaches, his picture is no more pixels wide than this. */
const MOST = 3000;
const known = new WeakMap();
/** For the hug: whoever is drawn on this canvas (hug-arms.js). */
export const figureOf = (canvas) => known.get(canvas) ?? null;

/** Where his feet are in his picture, from the top. */
export const FOOT = 474 / 512;
/** Over how much of his picture his glow runs out: at the sides, at the top and at the bottom. */
const EDGE = [0.09, 0.08, 0.05];
/** How much of the stage a picture shows where several stand together, all on one scale: room for the widest and the tallest. */
const TOGETHER = 4.2;
/** And where one stands alone: as the engine frames him, and always all of him, also a wide one. */
export const alone = (name) => {
  const { side, top } = roomOf(name);
  return Math.max(viewOf(name).high, (2 * side) / (1 - 2 * EDGE[0]), top / (FOOT - EDGE[1]));
};

// What he does on his card that the engine has no act for: his hands folded before him, and his eyes down for a moment.
acts.clasp ??= {
  long: 2.9, feeling: "shy",
  run(t, p) {
    const on = span(t, 0, 0.5, 2, 2.6);
    p.nod += 0.1 * on;
    p.turn -= 0.16 * on;
    p.gazeY -= 0.5 * span(t, 0.1, 0.25, 0.9, 1.1);
    p.squash -= 0.01 * on;
  },
};
// By the app's names: which act of the engine that is. Any other act of the engine goes by its own.
const moves = { look: "glance", "look round": "look" };
/** What takes more room than his card has. For as long as it lasts his picture is that many times as large, across and up. */
const LARGE = [1.4, 1.5];
const AS_IS = [1, 1];
const large = new Set(["cheer", "hug", "flex", "show", "spin", "dance", "shake", "shrug", "laugh", "bow", "closer", "stretch"]);
/** What he does of himself now and then. The small things in between are the engine's own (idle.js). */
const ROUND = ["wave", "nod", "clasp", "look"];

/** Whether the page is dark where he stands: there the words are light. 1 or 0. */
export const isNight = (host) => {
  const c = getComputedStyle(host).color;
  const [a = 0, g = 0, b = 0] = (c.replace(/^color\(\S+/, "").match(/-?[\d.]+/g) ?? []).map(Number);
  // A browser may answer in any of these ways, and in most the first number is how light it is.
  const light = c.startsWith("okl") ? a : /^l(ab|ch)/.test(c) ? a / 100 : (0.3 * a + 0.59 * g + 0.11 * b) / (c.startsWith("color") ? 1 : 255);
  return light > 0.6 ? 1 : 0;
};

/**
 * Puts the Soul of this design in `host`, which should be square. design: as the app says it, or a whole Soul (new.js).
 * seed: two with another seed never move alike. night: 1 on a dark page, 0 on a light one; left out, he sees it by the colour
 * of the words there. together: for hosts of one size beside each other, all on one scale, so that a small one is really small
 * there. canvas: drawn on this one, which the page has already, instead of on a new one in the host (kit.js).
 */
export function mountFigure(host, design, { seed = 1, night, together = false, canvas: given = null } = {}) {
  const parts = partsOf(design);
  const name = nameOf(parts);
  const colors = Object.freeze(parts.colours);
  const canvas = given ?? document.createElement("canvas");
  if (given) canvas.style.objectFit = "contain";
  else {
    canvas.width = canvas.height = 1; // until his first picture
    canvas.style.cssText = `width:100%;height:100%;display:block;max-width:none;object-fit:contain;will-change:transform;transform-origin:50% ${FOOT * 100}%`;
    host.replaceChildren(canvas);
  }
  // A square for the page, whatever its picture is just now: a host may take its height from what is in it.
  canvas.style.aspectRatio = "1";
  let own = supported();
  const quiet = still();

  // He himself is only made shortly before he is seen: a page may hold hundreds of cards, and show a few.
  let soul = null;
  let view = 0;
  let cameraFor = null;
  let led = null;
  let kept = null;
  function wake() {
    if (soul) return soul;
    soul = createSoul(name, { seed });
    if (bearing) soul.lead(bearing);
    view = together ? TOGETHER : alone(name);
    cameraFor = lens(view, FOOT);
    led = createLed(soul, { unit: () => place.wide / view });
    // His hands stay on the card, however large his gesture: the nearer to its edge, the less further they go.
    const { arms } = formOf(name).build;
    const cairn = formOf("cairn").build.arms;
    const long = (arms.upper + arms.fore) / (cairn.upper + cairn.fore);
    const within = (x, most) => (x < most - 0.3 ? x : most - 0.3 * Math.exp((most - 0.3 - x) / 0.3));
    const { size: whole } = roomOf(name);
    const side = cairn.shoulder[0] + ((view * (0.5 - EDGE[0] * 0.7)) / whole - 0.16 * arms.hand - arms.shoulder[0]) / long;
    const high = cairn.shoulder[1] + ((view * (FOOT - EDGE[1] * 0.7)) / whole - 0.4 * arms.hand - arms.shoulder[1]) / long;
    kept = (run) => (_, p, me) => {
      run(_, p, me);
      p.Lx = within(p.Lx, side);
      p.Rx = within(p.Rx, side);
      p.Ly = within(p.Ly, high);
      p.Ry = within(p.Ry, high);
    };
    return soul;
  }
  let state = (Math.round(seed * 48271) % 2147483647) || 1;
  const rnd = () => (state = (state * 16807) % 2147483647) / 2147483647;

  let t = 0; // his own time, which begins with his first picture
  let owed = 0; // what has gone by since he was last painted
  let act = null;
  let since = 0;
  let length = 0;
  let roomy = 0; // until when his picture is the large one
  let eased = -9; // when he last did anything
  let until = 0.8 + seed * 1.3;
  let turn = Math.floor(seed);
  let dark = night ?? null; // seen when he comes into view
  let darkNow = 0;
  let asked = 0;
  let settled = false;
  let watching = 0; // how much he looks at the pointer
  let run = null;
  let toned = null; // his four colours as they are now, once somebody has asked
  let lent = false; // he is in the hug, and painted there
  let told = null; // who wants to know when he has been painted here again
  // While nobody leads him there are only two pictures of him, the usual and the large one: their cameras, and over how much of them his
  // glow runs out, are worked out once.
  const cameras = new Map();
  const from = (more) => (led.on ? cameraFor(1, { more, shift: led.shift }) : cameras.get(more) ?? cameras.set(more, cameraFor(1, { more })).get(more));
  let ends = { size: 0, edge: null };
  let worn = ""; // what his canvas was told last: telling it the same again in every picture costs time

  function paint(brush) {
    if (lent) return;
    if (dark === null) dark = isNight(host);
    if (!place.painted) darkNow = dark;
    // As sharp as the screen, and small ones on a coarse screen as sharp as on a fine one.
    const dpr = devicePixelRatio || 1;
    const more = led.on ? led.more(view) : roomy > t ? LARGE : AS_IS;
    const size = Math.max(8, Math.round(Math.min(place.wide * Math.min(2.5, dpr >= 1.5 || place.wide > 380 ? dpr : 2) * fine(), MOST / more[0])));
    const [w, h] = more.map((m) => Math.round(size * m));
    soul.stance.night = darkNow;
    if (worker?.on) return think(brush, size);
    soul.step(owed, from(more), [w, h]);
    owed = 0;
    led.light(soul.out.numbers);
    if (ends.size !== size) ends = { size, edge: EDGE.map((e) => e * size) };
    brush.paint(canvas, soul, { width: w, height: h, unit: size / view, night: darkNow, floor: false, reach: 0.7, edge: ends.edge, then: told });
    told = null;
    // When he reaches past his card his picture is larger than it, round the same middle. The page's own layout never hears of it.
    const wider = more[0] !== 1 || more[1] !== 1;
    const wears = led.moved + (wider ? ` scale(${more})` : "");
    if (worn !== wears || !place.painted) {
      worn = wears;
      canvas.style.pointerEvents = wider ? "none" : "";
      canvas.style.objectFit = wider ? "fill" : "contain";
      canvas.style.transformOrigin = wider ? "50% 50%" : `50% ${FOOT * 100}%`;
      canvas.style.transform = wears;
    }
    if (led.arms) canvas.ownArms = lying(cameraFor(1, { shift: led.shift }));
    if (over) {
      embrace(brush, size, more);
      if (!over.arms) over = null;
    }
    led.painted();
    if (place.painted) return;
    // He comes out of the light that stood there for him.
    canvas.style.background = "";
    if (!quiet) canvas.animate?.([{ opacity: 0.25 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
  }
  /** While he is made ready a light in his colours stands where he will. */
  function glow() {
    if (own) canvas.style.background = `radial-gradient(38% 34% at 50% 66%,${colors[2]}3d,${colors[1]}1f 55%,${colors[1]}00)`;
    else again();
  }

  // ---------------------------------------------------------------- at work: only his head is left of him
  let worker = null;
  let wanted = false;
  let away = false; // his body is in his head, or on its way in or out: until it is back the worker has the lead
  let bearing = null; // how he carries himself, from elsewhere (kit.js)
  function think(brush, size) {
    soul.step(owed, worker.view(1, { from: cameraFor(1) }), [size, size]);
    owed = 0;
    const pictures = worker.pictures(brush.painter, brush.card(soul));
    for (const p of pictures) p.floor = false;
    const { reach, ...how } = worker.paint(size, { whole: (size / view) * 3.673 * roomOf(name).size });
    brush.lay(canvas, pictures, { width: size, height: size, night: darkNow, edge: EDGE.map((e) => e * size), reach: reach * (0.7 - 0.22 * worker.near), ...how });
  }
  async function work(kind) {
    wanted = kind;
    if (!own || quiet) return;
    if (kind && !worker) {
      const thinking = await import("./think.js");
      await warm(thinking.DROP);
      worker ??= thinking.workerFor(wake(), parts, { seed });
    }
    if (wanted !== kind || !worker) return;
    if (!kind) worker.stop();
    else {
      worker.start();
      worker.do(kind === true ? null : kind);
    }
  }

  // ---------------------------------------------------------------- his arms, over whoever he holds
  let over = null; // where they are wanted: the page's layer, and how he stands on it
  let bare = null;
  /** Where his arms are, as three places each, in a picture of 512. */
  function lying(cam) {
    return [0, 1].map((i) => {
      const [shoulder, elbow, wrist] = [0, 7, 13].map((n) => line(i, n, cam, 512, 512));
      return { shoulder: shoulder.slice(0, 2), elbow: elbow.slice(0, 2), wrist: wrist.slice(0, 2), r: elbow[2] };
    });
  }
  /** Place n of 14 along an arm, or somewhere between two, and how thick it is there, in a picture of w by h. */
  function line(arm, n, cam, w, h) {
    const U = soul.out.numbers;
    const i = Math.min(ARM - 2, Math.floor(n));
    const at = slots.uArm + (arm * ARM + i) * 4;
    const [x, y, z, r] = [0, 1, 2, 3].map((k) => U[at + k] + (U[at + 4 + k] - U[at + k]) * (n - i));
    const v = cam.vp;
    const deep = v[3] * x + v[7] * y + v[11] * z + v[15];
    return [((v[0] * x + v[4] * y + v[8] * z + v[12]) / deep + 1) * w * 0.5, (1 - (v[1] * x + v[5] * y + v[9] * z + v[13]) / deep) * h * 0.5, (r * cam.f * h * 0.5) / deep];
  }
  let half = null;
  /** The numbers of an arm that only begins at `from` of its 14 places. Says where that is, or null if all of it is there. */
  function fold(arm, from) {
    const U = soul.out.numbers;
    half ??= new Float32Array(SIZE);
    if (!arm) half.set(U);
    const at = (n) => slots.uArm + (arm * ARM + n) * 4;
    const n = Math.min(ARM - 2, Math.floor(from));
    const f = Math.min(1, from - n);
    const p = [0, 1, 2, 3].map((k) => U[at(n) + k] + (U[at(n + 1) + k] - U[at(n) + k]) * f);
    const way = [0, 1, 2].map((k) => (U[at(n + 1) + k] - U[at(n) + k]) * 0.02);
    for (let i = 0; i <= n; i++) {
      for (let k = 0; k < 3; k++) half[at(i) + k] = p[k] - way[k] * (n - i + 1);
      half[at(i) + 3] = p[3] * (i === n ? 0.9 : 0.02);
    }
    return Math.min(ARM - 1, from);
  }
  function embrace(brush, size, more) {
    const { ctx, arms, dpr, pad, top, body } = over;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!arms) return;
    // Himself without his body and his head: with nothing before them his arms are all there is.
    const card = brush.card(soul);
    const only = { ...card, body: card.body.map((s) => ({ ...s, n: 0 })), head: card.head.map((s) => ({ ...s, n: 0 })) };
    const cam = cameraFor(1, { more, shift: led.shift });
    const [w, h] = more.map((m) => Math.round(size * m));
    // From his shoulder to his elbow he is behind them: that part is folded away into the place where the rest begins.
    const cuts = arms.map((a, i) => fold(i, 13 * Math.min(1.2, Math.max(0, 2 * a.front - 0.56))));
    bare ??= document.createElement("canvas");
    brush.lay(bare, [{ ...soul.picture(only), numbers: half, name: undefined, crown: false, floor: false }], { width: w, height: h, night: darkNow, ...brush.how(soul, size / view, 0.5) });
    brush.now();
    const c = bare.getContext("2d");
    c.globalCompositeOperation = "destination-out";
    cuts.forEach((at, i) => {
      if (at === null) return;
      const [x, y, r] = line(i, at, cam, w, h);
      const g = c.createRadialGradient(x, y, r * 0.6, x, y, r * 3);
      g.addColorStop(0, "#000");
      g.addColorStop(1, "#0000");
      c.fillStyle = g;
      c.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
    });
    const k = body.w * dpr;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bare, (body.x + pad) * dpr - (k * more[0]) / 2, (body.y + top) * dpr - (FOOT - 0.5) * k - (k * more[1]) / 2, k * more[0], k * more[1]);
  }

  const mine = [name];
  const place = takePlace({
    host, names: () => mine, paint, wake, coming: glow, sized: () => again(), shown: () => again(),
    /** Far out of sight he is let go of. When he comes back he begins anew, as if he had only just been put there. */
    rest() {
      if (api.led || worker?.on) return;
      soul = led = null;
      owed = 0;
      act = null;
      canvas.width = canvas.height = 1;
    },
    lost: () => worker?.forget(), left: (painter) => worker?.end(painter),
    failed() {
      own = false;
      canvas.style.background = "";
      again();
    },
  });
  let picture = null;
  function again() {
    if (own) return place.painted && place.ask();
    // Without WebGL2: his still, once he is almost in view.
    if (place.near && place.wide > 0) (picture ??= plain(canvas, name, { view: together ? TOGETHER : alone(name), ground: FOOT })).draw(place.wide);
  }

  function go(dt, pose) {
    if (!own || !place.live) return;
    // His time begins with his first picture.
    if (!place.painted) return place.ask();
    if (quiet && !pose) return settle();
    t += dt;
    owed += dt;
    // Where so many live at once that he gets less than eight pictures a second, he is rather slow than jerky; and all the time
    // he would have to make up for would only make him later still.
    if (!pose && !led.on) owed = Math.min(owed, 0.125);
    if (worker?.on) {
      away = true;
      worker.step(dt);
      eased = t;
      until = Math.max(until, t + 3);
      return place.ask();
    }
    if (away) {
      away = false;
      soul.lead(bearing);
    }
    led.take(pose, dt);
    if (soul.acting.length) eased = t;
    if (act && t - since >= length) {
      act = null;
      until = t + 6 + rnd() * 9;
    }
    if (pose) {
      act = null;
      eased = t;
      until = Math.max(until, t + 1.5);
    } else if (!act && t > until && !led.on) api.do(ROUND[turn++ % ROUND.length]);
    // The page can turn dark under him.
    if (night === undefined && t > asked) {
      asked = t + 0.4;
      dark = isNight(host);
    }
    darkNow += (dark - darkNow) * (1 - Math.exp(-dt * 7));
    if (Math.abs(dark - darkNow) < 0.004) darkNow = dark;
    if (toned) tint(dt);
    place.ask();
  }
  // With less motion he takes his stand, and that is all.
  function settle() {
    if (settled) return;
    settled = true;
    owed += 0.4;
    place.ask();
  }
  /** His light goes over into that of what he feels, and so do the colours that somebody else paints with. */
  function tint(dt) {
    const to = lights[soul.feeling]?.[0];
    const much = soul.stance.turning.whole * (formOf(name).build.moody ?? 0.7);
    toned.forEach((c, i) => {
      const goal = to ? lab(to[i]).map((v, k) => run[i][k] + (v - run[i][k]) * much) : run[i];
      for (let k = 0; k < 3; k++) c[k] += (goal[k] - c[k]) * (1 - Math.exp(-dt * 4));
    });
  }

  const api = {
    canvas,
    colors,
    /** That colour of his as his feeling turns it now. */
    tone(colour) {
      run ??= colors.map(lab);
      toned ??= run.map((c) => [...c]);
      const c = lab(colour);
      // Which of his four it is, or is most like.
      const i = run.reduce((best, k, n) => (Math.abs(k[0] - c[0]) < Math.abs(run[best][0] - c[0]) ? n : best), 0);
      const off = toned[i].map((v, k) => v - run[i][k]);
      return Math.hypot(...off) < 0.002 ? colour : toHex(c.map((v, k) => v + off[k]));
    },
    get act() { return worker?.on ? worker.act ?? "work" : act ?? soul?.acting[0] ?? null; },
    get settled() {
      if (!own || quiet) return true;
      if (!soul || !place.painted) return false;
      const { face, head, turning } = soul.stance;
      return api.act === null && !led.on && watching < 0.03 && t > 0.4 && t - eased > 1.4 && face.L.open > 0.97 && Math.abs(face.gazeX) < 0.25 && Math.abs(head.yaw) < 0.16 && turning.skin > 4;
    },
    led: false,
    do(what) {
      const name = moves[what] ?? what;
      if (api.led || !own || quiet || worker?.on) return;
      wake();
      const run = !large.has(name) && acts[name]?.run;
      // He feels it wholly: a feeling at half strength mixes its colours with his to grey.
      soul.do(name, { hand: rnd() < 0.7 ? "R" : "L", ...(run && { run: kept(run) }) });
      act = what;
      since = t;
      length = acts[name]?.long ?? 3;
      // And a little longer, for his hands to come home.
      if (large.has(name)) roomy = t + length + 0.9;
    },
    look(x, y, on = 1) {
      watching = on * (Math.abs(x) + Math.abs(y));
      soul?.look(x, -y, on);
    },
    step(dt) { if (!api.led) go(dt, null); },
    play(dt, pose) { go(dt, pose ?? null); },
    /** true: he goes to work, and only his head is left of him. A kind of work, "read", "search", "write" or "wait", as well. false: he comes back. */
    work,
    /** f(time, pose, dt) is added to how he stands, until null: listening, say. */
    bear(f) {
      bearing = f;
      if (!worker?.on) soul?.lead(f);
    },
    /** The engine's own Soul behind him (film/soul.js), for whoever wants more of him than this. */
    get soul() { return wake(); },
    stop() {
      place.leave(soul);
      known.delete(canvas);
      if (!given) return canvas.remove();
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
      for (const k of ["aspectRatio", "background", "objectFit", "pointerEvents", "transform", "transformOrigin"]) canvas.style[k] = "";
    },
  };
  known.set(canvas, {
    front: (what) => (over = what),
    /** Whether he has come to stand here. */
    get there() { return soul !== null && place.painted > 0; },
    /** How much of the stage his picture shows. */
    get view() {
      wake();
      return view;
    },
    /** The hug takes him along (together.js): until he is back nobody paints him here. */
    leave() {
      wake();
      lent = api.led = true;
    },
    /** He is back, and stands here as he stood there. then: called once he has been painted. */
    back(then) {
      lent = api.led = false;
      told = then;
      owed = 0;
      until = Math.max(until, t + 2.5 + 3 * rnd());
    },
    get night() { return night ?? isNight(host); },
  });
  return api;
}

/**
 * A still of him at rest on a canvas of its own, `size` pixels square: for a list, a mail, or wherever a picture is enough.
 * head: only his head, close up. background: a colour behind him; left out, there is nothing.
 */
export async function picture(design, { size = 420, night = 0, together = false, head = false, background = null } = {}) {
  let canvas;
  if (head) {
    const { headPicture } = await import("./think.js");
    canvas = await headPicture(design, { size, night });
  } else canvas = await whole(nameFor(design), { size, night, together });
  if (background) {
    const c = canvas.getContext("2d");
    c.globalCompositeOperation = "destination-over";
    c.fillStyle = background;
    c.fillRect(0, 0, size, size);
  }
  return canvas;
}
function whole(name, { size, night, together }) {
  const canvas = document.createElement("canvas");
  if (!supported()) {
    hold(name);
    plain(canvas, name, { view: together ? TOGETHER : alone(name), ground: FOOT }).draw(size / Math.max(2, devicePixelRatio || 1));
    release(name);
    return canvas;
  }
  let soul;
  let view;
  return new Promise((done) => {
    const place = takePlace({
      names: () => [name],
      failed() {
        plain(canvas, name, { view: together ? TOGETHER : alone(name), ground: FOOT }).draw(size / Math.max(2, devicePixelRatio || 1));
        place.leave(soul);
        done(canvas);
      },
      wake() {
        soul = createSoul(name, { seed: 1 });
        soul.stance.night = night;
        view = together ? TOGETHER : alone(name);
      },
      paint(brush) {
        soul.step(0, lens(view, FOOT)(1), [size, size]);
        brush.paint(canvas, soul, { width: size, height: size, unit: size / view, night, floor: false, reach: 0.7, edge: EDGE.map((e) => e * size) });
        queueMicrotask(() => {
          place.leave(soul);
          done(canvas);
        });
      },
    });
    place.ask();
  });
}
