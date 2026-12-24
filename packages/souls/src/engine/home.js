// Home, when everything is done: a person's own team. They come in from both sides, throw up their hands, and settle in one soft heap for as long
// as nothing is to be done (film/together/home.js). While they lie there only what can be seen to move is painted.
import { createSoul } from "./film/soul.js";
import { prepareHome } from "./film/together/home.js";
import { isNight } from "./figure.js";
import { onStage, still } from "./loop.js";
import { nameOf, partsOf } from "./mix.js";
import { plainOnes } from "./plain.js";
import { excuse, fine, supported, takePlace } from "./theatre.js";
import { say } from "./who.js";

const MANY = 8; // so many there are at most
const WORDS = 0.18; // so much of the host at its lower end stays free, for what the page has to say
const HIGH = 0.95; // their picture is no higher than this many times its width: over them there is only air
const MOST = 2.6e6; // and never more pixels than this
const LARGE = 0.25; // one unit of the stage is no more than this share of its width: somebody who sits there by himself does not fill all of it
const EDGE = 0.07; // over how much of it everything runs out at its sides, also the light on the floor
const SPARE = 8; // so many milliseconds of a frame go into making them ready
const CALM = 1 / 24; // when nothing happens they are only moved on so often
const SEEN = 0.4; // and painted when something has gone this far, in pixels of the page
const BORED = 5; // so long they look at a pointer that lies still
const PRESSES = [4, 3000]; // so many clicks in so many milliseconds tickle
const LAUGHS = 4000; // and for so long after that every click does
const LATE = 500; // so many milliseconds longer than it takes them they may be under way as something waits: then the page goes on without them

/**
 * people: { look or design, temper, big, id }, 1 to 8 of them, as `castFor` hands them out. Who is `big`, or else Cairn, sits in the middle. arrive:
 * they come in first; left out, they lie there already, and one of them sees you. onPick(id, { tickled }): somebody was clicked on.
 */
export function mountHome(host, people, { arrive = false, onPick = null, seed = 1, night } = {}) {
  const them = team(people);
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true"); // what it says is said in words beside it
  canvas.width = canvas.height = 1;
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.prepend(canvas);

  const quiet = still();
  let own = supported();
  let scene = null;
  let work = null; // what is still to be done before there is one
  let comes = arrive && own && !quiet;
  let ready = false;
  let shown = false;
  let box = null; // where the picture lies in the host, and how many of its pixels one of the page's is
  let leaves = null; // they are off to work: { at, come, done }
  let left = Promise.resolve(); // comes true when nobody is there any more
  let away = false; // something is to be done: nobody is here, or will not be soon
  let again = false; // and they come back as soon as they are gone
  let owed = 0;
  let dark = night ?? 0;
  let darkNow = dark;
  let since = 0;
  let asked = 0;
  let presses = [];
  let laughed = -LAUGHS;
  let pointer = null;
  let moved = -BORED; // when it last did
  let near = false;

  const place = takePlace({
    host, first: true, names: () => them.map((p) => p.name), busy: () => shown && scene.lively(), paint,
    sized: fit, shown: () => shown && place.ask(),
    failed() {
      // The one picture there is from now on shows them as they lie there, also where they were still coming in.
      own = comes = ready = shown = false;
      host.style.cursor = "";
      fit();
      if (leaves) return gone();
      settle();
    },
  });

  // ------------------------------------------------------------ where, and how large
  function fit() {
    const { wide: w, high: h } = place;
    if (!(w > 0) || !(h > 0)) return;
    const room = (1 - WORDS) * h;
    const high = Math.min(room, Math.max(HIGH * w, 200));
    // As sharp as the screen is, as long as that is not too many pixels.
    const dpr = devicePixelRatio || 1;
    const k = Math.min(Math.min(2.5, dpr >= 1.5 || w > 380 ? dpr : 2) * (own ? fine() : 1), Math.sqrt(MOST / (w * high)));
    box = { k, top: room - high, width: Math.round(w * k), height: Math.round(high * k) };
    const side = 100 * EDGE;
    const mask = `linear-gradient(90deg,#0000,#000 ${side}%,#000 ${100 - side}%,#0000),linear-gradient(0deg,#0000,#000 ${side}%)`;
    canvas.style.cssText = `position:absolute;left:0;top:${box.top}px;width:${w}px;height:${high}px;max-width:none;pointer-events:none;-webkit-mask-image:${mask};-webkit-mask-composite:source-in;mask-image:${mask};mask-composite:intersect`;
    if (!scene) {
      work = null;
      return quiet || !own ? settle() : undefined;
    }
    scene.resize(box.width, box.height);
    if (!own) draws();
    else if (shown) place.ask();
  }
  /** Without WebGL2 they are drawn, one behind the other, as they would lie there. */
  function draws() {
    if (!ready) return;
    scene.step(0);
    plainOnes(canvas, scene.drawn(), box.width, box.height);
  }

  // ------------------------------------------------------------ made ready, a little in every frame
  /** Says whether they are: the Souls, then who lies where, then the first moments, which nobody is to see. */
  function makes(ms) {
    const end = performance.now() + ms;
    const left = () => end - performance.now();
    for (const p of them) if (!p.soul) {
      p.soul = createSoul(p.name, { seed: p.seed + seed });
      if (left() <= 0) return false;
    }
    if (!scene) {
      if (!box) fit();
      if (!box) return false;
      work ??= prepareHome(them, { width: box.width, height: box.height, seed, arrive: comes, most: LARGE * box.width });
      if (work.go(left())) return false;
      scene = work.begin();
      work = null;
      scene.resize(box.width, box.height);
    }
    // One picture is all somebody who asked for less motion gets to see: a moment later, when all of them lie well.
    while (!comes && (!scene.settled() || ((quiet || !own) && scene.time < scene.T.rest + 0.6))) {
      scene.step(1 / 60);
      if (left() <= 0) return false;
    }
    return true;
  }

  // ------------------------------------------------------------ every frame
  function step(dt, at) {
    if (!own || !place.live || (away && !leaves)) return;
    // First what they are made of (theatre.js), then they themselves.
    if (!place.painted) return place.ask();
    if (!ready) {
      ready = makes(SPARE);
      excuse();
      return;
    }
    since += dt;
    // The page may have turned dark around them.
    if (night === undefined && since > asked) {
      asked = since + 0.4;
      dark = isNight(host);
      if (!shown) darkNow = dark;
    }
    const turns = dark !== darkNow;
    if (turns) {
      darkNow += (dark - darkNow) * (1 - Math.exp(-dt * 7));
      if (Math.abs(dark - darkNow) < 0.004) darkNow = dark;
    }
    owed += dt;
    watch(at);
    const lively = scene.lively();
    if (shown && !lively && !scene.busy() && !turns && since - moved > 0.5 && owed < CALM) return;
    scene.step(Math.min(owed, 0.1));
    owed = 0;
    if (leaves && scene.time >= leaves.at) stands();
    if (leaves && scene.over()) return gone();
    if (!shown || lively || turns || scene.moved(SEEN * box.k) > SEEN * box.k) place.ask();
  }
  function paint(brush) {
    if (!ready || !scene) return;
    const [pictures, how] = scene.picture(brush.card, { night: darkNow, reach: 0.7 });
    const { smear, moments } = brush.shutter();
    // Whoever lies there needs no strokes.
    const moves = scene.lively();
    brush.lay(canvas, pictures, { ...how, smear: moves ? smear : 0, moments: moves ? Math.min(4, moments) : 1 });
    if (shown) return;
    shown = true;
    if (!quiet && !comes) canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
  }

  // ------------------------------------------------------------ whoever sits before the screen
  const on = (x, y) => {
    const r = canvas.getBoundingClientRect();
    return [((x - r.left) * box.width) / r.width, ((y - r.top) * box.height) / r.height];
  };
  /** They look at the pointer when it is near, and get tired of it when it lies still. */
  function watch(at) {
    if (at !== pointer) {
      pointer = at;
      moved = since;
      const [x, y] = at.x > -9000 ? on(at.x, at.y) : [-9999, -9999];
      watch.x = x;
      watch.y = y;
      const over = x > 0 && y > 0 && x < box.width && y < box.height && scene.settled() && !leaves && scene.who(x, y) !== null;
      if (over !== watch.over) host.style.cursor = (watch.over = over) ? "pointer" : "";
    }
    const there = at.x > -9000 && since - moved < BORED;
    if (!there && !near) return;
    scene.look(watch.x, watch.y, there);
    near = there || scene.lively();
  }
  function clicked(e) {
    if (!shown || leaves) return;
    const who = scene.who(...on(e.clientX, e.clientY));
    if (who !== null) pick(who);
  }
  function pick(who) {
    const now = performance.now();
    presses = presses.filter((t) => now - t < PRESSES[1]);
    presses.push(now);
    const tickled = presses.length >= PRESSES[0] || now - laughed < LAUGHS;
    if (tickled) {
      laughed = now;
      presses = [];
      scene.tickle(who);
    } else scene.poke(who);
    onPick?.(who, { tickled });
  }
  if (!quiet) host.addEventListener("click", clicked);

  // ------------------------------------------------------------ off to work, and back again
  /** He stands before all of them: the page can go over to him. */
  function stands() {
    leaves.come?.();
    leaves.come = null;
  }
  function gone() {
    stands();
    const { done } = leaves;
    leaves = null;
    empty();
    done();
    if (again) returns();
  }
  /** Nobody is there. */
  function empty() {
    scene = work = null;
    ready = shown = false;
    owed = 0;
    host.style.cursor = "";
    canvas.width = canvas.height = 1;
  }
  function returns() {
    away = again = false;
    comes = own && !quiet;
    if (!comes) settle();
  }

  // With less motion, and without WebGL2, there is one picture, and the loop does not run: it is made in between.
  let later = 0;
  function settle() {
    clearTimeout(later);
    if (away || !box) return; // as soon as it has a size it begins (fit)
    if (own && !place.painted) place.ask();
    else if (ready || (ready = makes(SPARE))) {
      darkNow = night ?? isNight(host);
      return own ? place.ask() : draws();
    }
    later = setTimeout(settle, 16);
  }
  const theme = quiet && night === undefined && typeof MutationObserver === "function" ? new MutationObserver(settle) : null;
  theme?.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-mode", "data-theme"] });
  const off = quiet ? () => {} : onStage(host, step);
  if (quiet || !own) settle();

  return {
    canvas,
    /** Everything is done, again: they come in, and settle. While they are there nothing changes. */
    rest() {
      if (leaves) again = true;
      else if (away) returns();
    },
    /**
     * Something new is to be done, for `who` (an id; left out, for whoever keeps watch). All of them look up, he gets up, jumps over the others with his
     * hand in the air, and comes down before all of them: then this comes true, and the page can go over to him. The others leave to both sides.
     */
    call(who) {
      if (leaves) return leaves.promise;
      away = true;
      if (!own || quiet || !shown) {
        empty();
        comes = false;
        return Promise.resolve();
      }
      const { stands: soon, gone: long } = scene.call(who);
      leaves = { at: scene.time + soon };
      leaves.promise = new Promise((come) => (leaves.come = come));
      left = new Promise((done) => (leaves.done = done));
      // Where frames come slowly, or not at all as nobody looks, they get no further. Something is to be done: it does not wait for them.
      const mine = leaves;
      const latest = (seconds, then) => setTimeout(() => leaves === mine && then(), 1000 * seconds + LATE);
      latest(soon, stands);
      latest(long, gone);
      return mine.promise;
    },
    /** Comes true when nobody is there any more: about a second after `call` has. */
    get gone() { return left; },
    /** All of them laugh. */
    tickle() {
      if (shown && !leaves && !quiet) scene.tickle();
    },
    /** As a click on `who`, for whoever uses the keyboard: an id, or left out the one in the middle. */
    pick(who) {
      if (shown && !leaves && !quiet) pick(who ?? them.find((p) => p.big).id);
    },
    /** Where the head of `who` is in the host just now, in pixels of the page: { x, y, r }, or null. For what the page wants to say beside it. */
    head(who) {
      if (!shown || !box) return null;
      const [x, y, r] = scene.head(who);
      return { x: x / box.k, y: box.top + y / box.k, r: r / box.k };
    },
    /** For whoever wants more of them than this (film/together/home.js), or null. */
    get playing() { return shown ? scene : null; },
    stop() {
      off();
      theme?.disconnect();
      host.removeEventListener("click", clicked);
      host.style.cursor = "";
      clearTimeout(later);
      if (leaves) {
        const { come, done } = leaves;
        leaves = null;
        come?.();
        done();
      }
      place.leave(...them.map((p) => p.soul));
      canvas.remove();
    },
  };
}

/** Who they are for the engine. One of them is in the middle: whoever is said to be, or Cairn, or the first. */
function team(people) {
  const all = (people?.length ? people : [{ design: { soul: "cairn" } }]).map((p, i) => {
    const parts = partsOf(p.look ?? p.design ?? p);
    return { id: p.id ?? i, name: nameOf(parts), temper: p.temper, big: Boolean(p.big), cairn: parts.soul === "cairn", seed: 7 * i, at: [0, 0], soul: null };
  });
  const middle = all.find((p) => p.big) ?? all.find((p) => p.cairn) ?? all[0];
  for (const p of all) p.big = p === middle;
  if (all.length > MANY) say(`Home has room for ${MANY} of them. The others stay away.`);
  return [middle, ...all.filter((p) => p !== middle).slice(0, MANY - 1)];
}
