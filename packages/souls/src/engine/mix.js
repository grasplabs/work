// Who he is. The app says it with a design: a Soul, or the head of one, the body of another and the colours of a third; and any
// of the eleven may as well be a whole Soul of the platform's own (who.js). Here that becomes the name of a build the engine
// knows. A mix is made the first time it is asked for, and kept for as long as somebody shows it.
import { along, hex, toLab } from "./film/colour.js";
import { builds, formOf } from "./film/shapes.js";
import { own, read, say } from "./who.js";

/** Of each Soul: what the app calls his head and his body, and his own four colours, light to dark. */
export const souls = {
  cairn: { crown: "small", bodyForm: "mountain", colours: ["#e2ffff", "#90e0f7", "#6b7bfc", "#5237c7"] },
  reed: { crown: "capsule", bodyForm: "column", colours: ["#fff7bd", "#96fbd6", "#1cbec3", "#294bb4"] },
  sol: { crown: "block", bodyForm: "square", colours: ["#fffbb5", "#ffbf85", "#f57b9e", "#903eab"] },
  drift: { crown: "pebble", bodyForm: "longneck", colours: ["#fff2e4", "#d9ceff", "#9b7cf6", "#573dd0"] },
  dew: { crown: "sweep", bodyForm: "egg", colours: ["#fff9c9", "#a3e6ce", "#61d9eb", "#6d59c5"] },
  peach: { crown: "curl", bodyForm: "orb", colours: ["#fff4c9", "#ffc188", "#e78dcc", "#6d59c5"] },
  veil: { crown: "wing", bodyForm: "taper", colours: ["#fff9ce", "#8baaff", "#8c6df8", "#6d59c5"] },
  bud: { crown: "sprig", bodyForm: "bell", colours: ["#fcffaf", "#99f59a", "#2dc6af", "#2c9ffd"] },
  puff: { crown: "cloud", bodyForm: "puff", colours: ["#ffeccf", "#ffb3cb", "#cf84fb", "#8b81f4"] },
  kite: { crown: "facet", bodyForm: "prism", colours: ["#befff9", "#76dfff", "#8798fe", "#6741d2"] },
  flare: { crown: "flame", bodyForm: "tail", colours: ["#fff8aa", "#ffae70", "#ff6d8b", "#bd54df"] },
};
/** The palettes that have a name. "natural" is his own. */
const named = {
  lagoon: ["#b6fffa", "#29dce9", "#5146ef", "#7061d9"],
  iris: ["#ffdcff", "#ac83ff", "#5332da", "#7061d9"],
  peony: ["#ffebed", "#ff80af", "#c438ae", "#7061d9"],
  ember: ["#fff4b1", "#ff9765", "#fa4c70", "#7061d9"],
  clover: ["#f1ffbd", "#68efb2", "#1b94ad", "#7061d9"],
};
const names = Object.keys(souls);
const isHex = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const guides = ["lyra", "arc", "muse"];
function soulOf({ soul }) {
  if (Object.hasOwn(souls, soul ?? "")) return soul;
  if (soul !== undefined && soul !== null && !guides.includes(soul)) say(`nobody here is called ${JSON.stringify(soul)}. Cairn stands in for him.`);
  return "cairn";
}

/** The four colours somebody has by himself, light to dark. */
function inkOf(name) {
  if (souls[name]) return souls[name].colours;
  // His six lights hang along one run of colour: these four of them, by how light they are, lie evenly on it.
  const run = builds[name].lights.map((l) => l[5].toLowerCase()).sort((a, b) => lab(b)[0] - lab(a)[0]);
  return [0, 2, 4, 5].map((i) => run[i]);
}
const wanted = ({ palette }) => {
  if (Array.isArray(palette) && palette.length === 4 && palette.every(isHex)) return palette.map((c) => c.toLowerCase());
  return named[palette] ?? null;
};

/** What a design comes down to: who he is, whose head and whose body he has, and whose colours he wears, if anybody's. */
export function partsOf(given) {
  const { design, id } = read(given);
  const soul = id ?? soulOf(design);
  const by = (key) => {
    // A whole Soul has a `crown` too, but there it is what grows on his head.
    if (typeof design[key] !== "string") return soul;
    const one = names.find((n) => souls[n][key] === design[key]);
    if (!one) say(`there is no ${key} called ${JSON.stringify(design[key])}. He keeps his own.`);
    return one ?? soul;
  };
  const asked = wanted(design);
  const colours = asked ?? [...inkOf(soul)];
  return { soul, head: by("crown"), body: by("bodyForm"), colours, wears: asked ? names.find((n) => souls[n].colours.every((c, i) => c === asked[i])) ?? null : soul };
}
/** His four colours, light to dark: what the design gives him, or his own. */
export const coloursOf = (given) => partsOf(given).colours;

// ------------------------------------------------------------ colours
const gamma = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
/** From Oklab back to the page's own way of writing a colour. */
export function toHex([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return `#${[
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => gamma(v).toString(16).padStart(2, "0")).join("")}`;
}
export const lab = (c) => toLab(hex(c));

/** Every way to put n things in a row. */
const orders = (n) => (n === 0 ? [[]] : orders(n - 1).flatMap((o) => Array.from({ length: n }, (_, i) => [...o.slice(0, i), n - 1, ...o.slice(i)])));
const ways = new Map(); // only worked out when somebody is mixed
const ordersOf = (n) => ways.get(n) ?? ways.set(n, orders(n)).get(n);
/** Which light of theirs hangs where each of mine does: the two lists laid on each other as closely as they go. */
function match(mine, theirs) {
  let best = 1e9;
  let found = null;
  for (const o of ordersOf(mine.length)) {
    let far = 0;
    for (let i = 0; i < o.length && far < best; i++) {
      const [a, b] = [mine[i], theirs[o[i]]];
      far += (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + 0.4 * (a[2] - b[2]) ** 2;
    }
    if (far < best) [best, found] = [far, o];
  }
  return found;
}
// Where each light hangs, as a share of the body it hangs in, so that a wide one and a narrow one can be compared.
const shares = (name) => {
  const { build, surface } = formOf(name);
  return build.lights.map(([x, y, z]) => [x / surface.wide, (2 * y) / surface.height - 1, z / (surface.wide * build.body.depth)]);
};
// Cairn shows how four colours become lights: light at his upper right, deep at his lower left and under him. How far down his
// four colours each light of his is.
const BODY = [0.47, 1.2, 2, 2.85, 1.25, 1.65];
const HEAD = [0.35, 1.1, 1.95, 2.4, 2.7];
/** How far down a run of colours another colour lies nearest to it. */
const nearest = (run, c) => {
  let best = [1e9, 0];
  for (let x = 0; x <= 3; x += 0.05) {
    const d = along(run, x).reduce((s, v, i) => s + (v - c[i]) ** 2, 0);
    if (d < best[0]) best = [d, x];
  }
  return best[1];
};

/**
 * The lights of one body or head in other colours. Whoever wears the colours of a Soul gets that Soul's own lights, each at the
 * place in this body that is most like where it hangs in his: so he glows exactly as strongly. Any other four colours are laid
 * out as Cairn's are.
 */
function dress(list, places, theirs, colour) {
  const o = match(places, theirs);
  return list.map((l, i) => [...l.slice(0, 5), colour(o[i])]);
}

/** A head that many times as large. What says how it is formed stays as it is. */
function larger(head, k) {
  const h = { ...head };
  for (const key of ["w", "h", "d", "point", "melt"]) if (h[key] !== undefined) h[key] *= k;
  if (h.lean) h.lean = h.lean.map((v) => v * k);
  if (h.balls) h.balls = h.balls.map((b) => b.map((v) => v * k));
  return h;
}

/** The name of the build that goes with a design. A Soul as he comes is just himself. */
export const nameFor = (given) => nameOf(partsOf(given));
/** The same, for whoever has found out already what the design comes down to. */
export function nameOf({ soul, head, body, colours, wears }) {
  if (head === soul && body === soul && wears === soul) return soul;
  const key = `${soul}: ${head}, ${body}, ${wears ?? colours.join(" ")}`;
  if (builds[key]) return key;
  const [who, top, under, light] = [builds[soul], builds[head], builds[body], builds[wears ?? "cairn"]];
  const run = colours.map(lab);
  // His head is as large for his body as heads are here, whoever it comes from.
  const k = Math.min(1.22, Math.max(0.8, (under.head.w / top.head.w) ** 0.6));
  const before = inkOf(head).map(lab);
  const lit = (from, i, key) => from[key][i][5];
  const { two } = light;
  own(key, {
    ...under,
    name: who.name,
    made: who.made ?? top.made ?? under.made,
    enters: who.enters,
    head: larger(top.head, k),
    // What grows on his head takes on the same step of the new colours that it had in the old ones.
    crown: top.crown?.map((c) => ({ ...c, long: c.long * k, wide: c.wide * k, light: wears === head ? c.light : toHex(along(run, Math.min(2.999, nearest(before, lab(c.light))))) })),
    eyes: top.eyes,
    nature: who.nature,
    mien: who.mien,
    moody: who.moody,
    rim: wears ? light.rim : undefined,
    lights: dress(under.lights, shares(body), shares(wears ?? "cairn"), (i) => (wears ? lit(light, i, "lights") : toHex(along(run, BODY[i])))),
    headLights: dress(top.headLights, top.headLights, light.headLights, (i) => (wears ? lit(light, i, "headLights") : toHex(along(run, HEAD[i])))),
    // Who wears the colours of somebody with two, has two.
    two: wears && two ? {
      ...two,
      lights: dress(under.lights, shares(body), shares(wears), (i) => lit(two, i, "lights")),
      headLights: dress(top.headLights, top.headLights, light.headLights, (i) => lit(two, i, "headLights")),
    } : undefined,
  });
  return key;
}
