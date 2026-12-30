// The same as making.js where nothing can be painted live: one still picture for every step, drawn with what every canvas can (plain.js).
// Stephen stands there with the light beside him, it grows with every answer, and then somebody stands there. All that is asked of it is true at
// once, so the chat goes on as it does everywhere else.
import { formOf, headSeen } from "./film/shapes.js";
import { isNight } from "./figure.js";
import { casting, split } from "./maker.js";
import { nameOf, partsOf } from "./mix.js";
import { plainOnes } from "./plain.js";
import { hold, release } from "./who.js";

const FEET = 0.36; // so far down the picture they stand: under it he speaks
const LIGHT = [19, 24, 29, 34]; // how large the light is after every answer, for a picture 700 high
const make = (tag, css) => Object.assign(document.createElement(tag), { style: css });

/** See mountMaking. */
export function mountStill(host, { theme, look = {}, from = null, bare = false } = {}) {
  const root = make("div", "position:absolute;inset:0;overflow:hidden;pointer-events:none");
  const night = make("div", "position:absolute;inset:0;background:radial-gradient(60% 70% at 50% 45%,#332f93,#15123a 55%,#05040f)");
  const canvas = make("canvas", "position:absolute;inset:0;width:100%;height:100%");
  root.setAttribute("aria-hidden", "true");
  root.append(...(bare ? [] : [night]), canvas);
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.prepend(root);

  const kept = new Set();
  const keep = (name) => {
    if (!kept.has(name)) hold(name);
    kept.add(name);
  };
  const cast = casting(keep);
  const him = from?.stephen?.name ?? nameOf(partsOf(look.stephen ?? { soul: "cairn" }));
  keep(him);
  const dark = theme === "dark" || (theme !== "light" && isNight(host) > 0.5);
  let grown = 0, it = null, day = false, left = false, gone = false;

  const places = () => {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w || !h) return null;
    // Between the words on the page and its upper edge, and the two of them beside each other on a phone too.
    const k = Math.min(h * 0.092, w * 0.11), y = h * FEET, x = w / 2;
    const stephen = [x - 1.5 * k, y], other = [x + 1.65 * k, y];
    const light = { x: x + 1.05 * k, y: y - 1.5 * k, r: ((LIGHT[Math.min(grown, 3)] * h) / 700) * Math.min(1, w / 600) };
    const soul = () => {
      const { build, skull } = formOf(it.name), [wide, over] = headSeen(it.name);
      return { x: other[0], y: y - ((build.seat[1] + skull.half[1]) * (build.size ?? 1) + over) * k, r: wide * k };
    };
    return { w, h, k, feet: { stephen, other }, stephen: { x: stephen[0], y: y - 2.3 * k, r: 0.5 * k }, light, ...(day && it ? { soul: soul() } : {}) };
  };
  function draw() {
    const p = places();
    if (!p || gone) return;
    const dpr = Math.min(2, devicePixelRatio || 1), at = (feet) => feet.map((v) => v * dpr);
    const them = [{ name: him, at: at(p.feet.stephen), unit: p.k * dpr, turn: 0 }];
    if (day && it) them.push({ name: it.name, at: at(p.feet.other), unit: p.k * dpr, turn: 0, whole: !left });
    if (left) them.shift();
    plainOnes(canvas, them, Math.round(p.w * dpr), Math.round(p.h * dpr));
    night.hidden = day && !dark;
    night.style.display = night.hidden ? "none" : "";
    if (day) return;
    const c = canvas.getContext("2d"), { x, y, r } = p.light, tint = it?.glow ?? "#ffeccd";
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const glow = c.createRadialGradient(x, y, 0, x, y, 2.2 * r);
    for (const [stop, colour] of [[0, "#fff"], [0.24, "#fff"], [0.42, `${tint}cc`], [0.62, `${tint}44`], [1, `${tint}00`]]) glow.addColorStop(stop, colour);
    c.fillStyle = glow;
    c.fillRect(x - 2.2 * r, y - 2.2 * r, 4.4 * r, 4.4 * r);
  }
  const whom = (design) => {
    if (!design) return;
    const { shape, dye } = split(design), light = design.lights?.[0]?.[1];
    it = { name: cast.named(shape, dye), glow: /^#[0-9a-f]{6}$/i.test(light) ? light : undefined };
  };
  const sized = new ResizeObserver(draw);
  sized.observe(root);
  draw();
  const nothing = () => {};
  return {
    there: Promise.resolve(),
    places,
    look: nothing, key: nothing, listen: nothing, think: nothing, say: nothing, hears: nothing,
    async grow(n, { design } = {}) {
      whom(design);
      grown = n;
      draw();
      return true;
    },
    async name() { return true; },
    async born({ design, theme: as } = {}) {
      whom(design);
      day = true;
      host.style.setProperty("--day", as === "dark" ? "0" : "1");
      draw();
      return true;
    },
    get soul() { return day ? { do: nothing, feel: nothing, say: nothing, listen: nothing, think: nothing } : null; },
    async home() {
      left = true;
      draw();
      return true;
    },
    film: null,
    stop() {
      if (gone) return;
      gone = true;
      sized.disconnect();
      for (const name of kept) release(name);
      host.style.removeProperty("--day");
      root.remove();
    },
  };
}
