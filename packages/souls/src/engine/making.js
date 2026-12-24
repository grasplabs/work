// The chat in which somebody gets a colleague. What happens is film/making.js; here is what the page has to do with it: the room, where in the
// window everything is, what the page says (somebody types, an answer is there), and whom it is to become. The words are the page's own.
import { createMaking, eggOf } from "./film/making.js";
import { clamp, smooth } from "./film/math.js";
import { isNight } from "./figure.js";
import { onStage } from "./loop.js";
import { mountStill } from "./making-still.js";
import { casting, split } from "./maker.js";
import { nameOf, partsOf } from "./mix.js";
import { fine, supported, takePlace, warm } from "./theatre.js";
import { hold, own, release } from "./who.js";

const MOST = 3.2e6; // it is never larger than this, in pixels
const CSS = `
.making{position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict}
.making>*,.making-night>*{position:absolute}
.making-night{inset:0;overflow:hidden;background:#05040f}
.making-air{inset:0;background:radial-gradient(120% 95% at 50% 34%,#15123a,#0a0820 58%,#05040f)}
.making-room{left:0;top:0;width:200px;height:200px;margin:-100px;border-radius:50%;will-change:transform,opacity}
.making-wall{background:radial-gradient(closest-side,#4d49cc 0,#332f93b8 34%,#211d6266 62%,#0000)}
.making-floor{background:radial-gradient(closest-side,#7d8cffcc 0,#5a4fe07a 38%,#3a2fae3d 66%,#0000)}
.making canvas{left:0;top:0;width:100%;height:100%}
.making [hidden]{display:none!important}
`;
const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });

/**
 * Plays it over all of `host`, behind whatever else is in there; clicks go through it. theme: "dark" or "light", how the page is under it: that is
 * what comes when it is born. look: { stephen }, how he looks. from: what the first meeting hands on (meet.js), so that nobody sees where the one
 * ends and the other begins. All places are in px of the host.
 * calm: nothing moves, there is a still picture for every step.
 * While it gets light the host has `--day`, from 0 to 1.
 */
export function mountMaking(host, options = {}) {
  // Whether he can be painted here is certain only with the first picture. Until then nobody asks anything of it but whether it is there.
  let up;
  const there = new Promise((done) => (up = done));
  const stands = () => {
    const calm = mountStill(host, options);
    up();
    return calm;
  };
  let now = supported() && !options.calm ? mountLive(host, options, up, () => {
    now.stop();
    now = stands();
  }) : stands();
  const pass = (key) => [key, (...all) => now[key](...all)];
  return Object.defineProperties(Object.fromEntries(["places", "look", "key", "listen", "think", "say", "take", "grow", "name", "born", "home", "stop"].map(pass)), {
    /** Comes true with the first picture. */
    there: { value: there },
    /** He himself, once he is there. */
    soul: { get: () => now.soul },
    film: { get: () => now.film },
  });
}
/** arrived(): the first picture is there. fails(): there will be none. */
function mountLive(host, { theme, look = {}, seed = 1, from = null }, arrived, fails) {
  const root = make("div", "making"), sheet = Object.assign(document.createElement("style"), { textContent: CSS });
  root.setAttribute("aria-hidden", "true");
  const night = make("div", "making-night"), air = make("div", "making-air"), wall = make("div", "making-room making-wall"), floor = make("div", "making-room making-floor");
  const behind = make("canvas", "making-behind"), canvas = make("canvas", "making-souls"), glow = make("canvas", "making-glow");
  night.append(air, wall, floor);
  root.append(night, behind, canvas, glow);
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.prepend(sheet, root);

  // Whoever is needed here is kept for as long as this is there, and made ready before he is to be seen.
  const kept = new Set(), called = new Map();
  const keep = (name) => {
    if (kept.has(name)) return;
    kept.add(name);
    hold(name);
  };
  const cast = casting(keep);
  const egg = (dye) => eggOf(cast.named({ key: "cairn" }, dye), (name, build) => { own(name, build); keep(name); });
  const comes = (name) => {
    if (!called.has(name)) called.set(name, warm(name));
    return called.get(name);
  };
  const him = from?.stephen?.name ?? nameOf(partsOf(look.stephen ?? { soul: "cairn" }));

  let w = root.clientWidth || innerWidth, h = root.clientHeight || innerHeight, sharp = 1;
  const film = createMaking({ names: { stephen: him }, seed, aspect: w / h, from, eggOf: egg, named: cast.named });
  const paper = (as) => (as === "dark" ? 1 : as === "light" ? 0 : isNight(host));
  film.ends = paper(theme);
  const put = (el, key, value) => { if (el.style[key] !== value) el.style[key] = value; };
  function fit() {
    w = root.clientWidth;
    h = root.clientHeight;
    sharp = Math.min(Math.min(2, devicePixelRatio || 1) * fine(), Math.sqrt(MOST / Math.max(1, w * h)));
  }

  // ------------------------------------------------------------ the room
  const px = (p) => { const [x, y, u] = film.seen(p); return [x * w, y * h, u * h]; };
  let day = -1;
  function room() {
    const { gone, dim } = film, near = (a) => a.toFixed(1);
    const [x, y, u] = px([0, 1.3, -1.5]), k = (u * 9.5) / 200;
    put(wall, "transform", `translate3d(${near(x)}px,${near(y)}px,0) scale(${(k * 1.25).toFixed(3)},${k.toFixed(3)})`);
    const [fx, fy, fu] = px([0, 0, 0.6]), q = (fu * 7.5) / 200;
    put(floor, "transform", `translate3d(${near(fx)}px,${near(fy)}px,0) scale(${(q * 1.35).toFixed(3)},${(q * 0.24).toFixed(3)})`);
    put(floor, "opacity", (0.85 * (1 - 0.8 * dim)).toFixed(3));
    put(wall, "opacity", (1 - 0.86 * dim).toFixed(3));
    if (gone === day) return;
    day = gone;
    host.style.setProperty("--day", gone.toFixed(3));
    // The day opens out of it: from there the night runs away over the edges, and what was under it all the time is the page.
    if (gone > 0) {
      const { light } = film.places, [lx, ly] = [light.x * w, light.y * h];
      const far = 1.75 * Math.hypot(Math.max(lx, w - lx), Math.max(ly, h - ly)) * gone;
      const mask = `radial-gradient(circle at ${lx.toFixed(0)}px ${ly.toFixed(0)}px,#0000 ${(0.42 * far).toFixed(0)}px,#000 ${(far + 1).toFixed(0)}px)`;
      put(night, "maskImage", mask);
      put(night, "webkitMaskImage", mask);
    }
    night.hidden = gone >= 0.999;
  }
  const [back, front] = [behind, glow].map((c) => c.getContext("2d"));
  const at3 = [0, 0, 0], see = (x, y, z) => { at3[0] = x; at3[1] = y; at3[2] = z; return px(at3); };
  function shine() {
    const k = Math.min(2, devicePixelRatio || 1), W = Math.round(w * k), H = Math.round(h * k);
    for (const [c, p] of [[glow, front], [behind, back]]) {
      if (c.width !== W || c.height !== H) [c.width, c.height] = [W, H];
      p.setTransform(k, 0, 0, k, 0, 0);
      p.globalCompositeOperation = "source-over";
      p.clearRect(0, 0, w, h);
      p.globalCompositeOperation = "lighter";
    }
    film.sparks.paint(back, front, see, { much: 0.85 * (1 - film.gone) });
    words();
  }
  /** The words that go into it, as dust: a grain, and behind it the way it has just come. */
  function words() {
    const { dust, flown, flies } = film;
    if (flown > 6) return;
    for (const g of dust) {
      const u = (flown - g.at) / g.long;
      if (u <= 0 || u >= 1) continue;
      const [x, y, k] = px(flies(g, u)), [bx, by] = px(flies(g, Math.max(0, u - 0.035)));
      const a = smooth(0, 0.12, u) * (1 - 0.6 * smooth(0.86, 1, u)), r = Math.max(1.2, g.r * k * (1 - 0.35 * u)), tint = g.tint < 0.45 ? "255,255,255" : g.tint < 0.8 ? "255,214,150" : "196,176,255";
      if (Math.hypot(x - bx, y - by) > r) {
        front.globalAlpha = 0.34 * a;
        front.strokeStyle = `rgb(${tint})`;
        front.lineWidth = r * 1.1;
        front.lineCap = "round";
        front.beginPath();
        front.moveTo(bx, by);
        front.lineTo(x, y);
        front.stroke();
      }
      front.globalAlpha = a;
      front.drawImage(spot(tint), x - r * 3.2, y - r * 3.2, r * 6.4, r * 6.4);
    }
  }
  const spots = {};
  function spot(tint) {
    if (spots[tint]) return spots[tint];
    const c = make("canvas", ""), g = (c.width = c.height = 64, c.getContext("2d")), f = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (let i = 0; i <= 8; i++) {
      const x = i / 8, w = Math.exp(-((x / 0.2) ** 2));
      f.addColorStop(x, `rgba(${tint.split(",").map((v) => Math.round(+v + (255 - v) * w))},${clamp(w + 0.34 * Math.exp(-((x / 0.42) ** 2)) * (1 - x)).toFixed(3)})`);
    }
    g.fillStyle = f;
    g.fillRect(0, 0, 64, 64);
    return (spots[tint] = c);
  }

  // ------------------------------------------------------------ painting
  let told = null;
  const place = takePlace({
    host: root, first: true, busy: () => true, names: () => film.names, paint,
    sized: () => { fit(); place.painted && place.ask(); },
    shown: () => place.painted && place.ask(),
    // Out of the painter's own round: it is still counting who is there.
    failed: () => queueMicrotask(() => gone || fails()),
  });
  function paint(brush) {
    if (!film.cam) return;
    const [W, H] = [Math.round(w * sharp), Math.round(h * sharp)];
    const pictures = film.cast.map((soul) => {
      const p = soul.picture(brush.card(soul));
      p.floor = true;
      return p;
    });
    const how = brush.how(film.stephen, Math.min(H / film.cam.high, 420 * sharp), 0.9);
    // What lies over them has to be where they are in this very picture.
    const then = () => {
      room();
      shine();
      told?.();
      told = null;
      arrived();
    };
    brush.lay(canvas, pictures, { ...brush.shutter(), ...how, width: W, height: H, night: film.night, then });
  }
  const moves = (dt) => film.step(dt, { aspect: w / h, width: Math.round(w * sharp), height: Math.round(h * sharp) });
  function step(dt) {
    if (!film.cam) fit();
    if (!w || !h) return;
    if (!place.painted) {
      if (!film.cam) moves(1e-3);
      return place.ask();
    }
    moves(dt);
    place.ask();
  }
  const off = onStage(root, step);

  // ------------------------------------------------------------ what the page says
  let last = null; // whom it will be, as said last
  let gone = false;
  /** Whom it is to be: he is made ready long before he is there. */
  async function whom(design) {
    last = design ?? last;
    if (!last) return undefined;
    const to = split(last);
    comes(cast.named(to.shape, to.dye));
    await comes(egg(to.dye));
    return to;
  }
  return {
    places() {
      if (!film.stephen.out || !film.cam) return null;
      return Object.fromEntries(Object.entries(film.places).map(([k, v]) => [k, { x: v.x * w, y: v.y * h, r: v.r * h }]));
    },
    look(point) { film.look(point && [point.x / w, point.y / h]); },
    key() { film.key(); },
    listen(on, loud = 0) { film.listen(on, loud); },
    think(on) { film.think(on); },
    say(on) { film.say(on); },
    /** The words in this box go up into the light. text: what they are; the more there are the longer that takes. */
    async take(r, text = "") {
      return film.take({ x: r.x / w, y: r.y / h, w: r.w / w, h: r.h / h }, Math.min(2.2, 1.35 + 0.055 * text.trim().split(/\s+/).length));
    },
    async grow(n, { design } = {}) {
      const to = await whom(design);
      return gone ? false : film.grow(n, to);
    },
    async name(text) { return film.name(text); },
    async born({ design, theme: as } = {}) {
      const to = await whom(design);
      if (to) await comes(cast.named(to.shape, to.dye));
      if (as) film.ends = paper(as);
      return gone ? false : film.born(to);
    },
    get soul() {
      const { it } = film;
      return it && { do: (move) => it.do(move), feel: (name) => it.feel(name), say: (on) => film.its("mySay", on), listen: (on) => film.its("myListen", on), think: (on) => film.its("myThink", on) };
    },
    async home() { return film.home(); },
    /** For tests and films: lets it go on by so many seconds, and comes true when that has been painted. */
    film: {
      making: film, stop: () => off(),
      go(seconds) {
        for (let left = seconds; left > 1e-6; left -= 1 / 60) moves(Math.min(1 / 60, left));
        return new Promise((done) => { told = done; place.ask(); });
      },
    },
    stop() {
      if (gone) return;
      gone = true;
      off();
      place.leave(film.stephen, film.it);
      for (const name of kept) release(name);
      host.style.removeProperty("--day");
      sheet.remove();
      root.remove();
    },
  };
}
