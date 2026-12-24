// A ripe peach falls, bounces, and lies there: a ball with a stem, nothing more. Then something pushes from inside, and two eyes
// come up over her own edge. Caught, she is gone again, but for the stem, which gives her away, until that slips in as well. The
// second time she holds on to her edge, and is a little braver.
import { bell, span } from "../acts.js";
import { clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { rail, softly } from "./lines.js";

/** A line past these moments: [when, how much], without a jerk at any of them. */
const track = (keys, t, of = (v) => v) => {
  let i = 0;
  while (i < keys.length - 1 && t >= keys[i + 1][0]) i++;
  if (i === keys.length - 1) return of(keys[i][1]);
  const [a, x] = keys[i];
  const [b, y] = keys[i + 1];
  return x === y ? of(x) : mix(of(x), of(y), ease((t - a) / (b - a)));
};

// How deep her head is in her (`inside` in rig.js: so it fits whoever plays this, her head on another body as well).
const SHUT = 1.12; // only the stem looks out
const BULGE = 0.93; // it pushes against her skin from inside
const EDGE = -0.42; // the edge lies right under her eyes
const GONE = 2; // and now all of it is in
const DEEP = [
  [0, SHUT], [1.8, SHUT], [2.04, BULGE], [2.1, BULGE], [2.5, EDGE], [3.18, EDGE], [3.4, SHUT], [3.62, SHUT], [3.84, GONE], [3.98, GONE],
  [4.46, EDGE], [5.04, EDGE - 0.06], [5.64, null],
];
// She comes down beside her place, as a ripe fruit does: her foot stops, and all the rest of her goes on into it until she is flat (that is
// her own weight, `carry` in soul.js). Then she comes up again, and that takes her foot along: one small hop, to where she belongs.
const LAND = 0.52;
const FAST = 7; // how fast she comes down: as such a thing falls through the air, and not faster and faster
const G = 13.4;
const HOP = 0.86;
const UP = 2.1;
const DOWN = HOP + (2 * UP) / G;
const high = softly((t) => (t < LAND ? FAST * (LAND - t) : t > HOP && t < DOWN ? UP * (t - HOP) - (G / 2) * (t - HOP) ** 2 : 0), DOWN + 0.2, 0.11);
const over = rail([[0, -0.46], [HOP - 0.06, -0.46], [DOWN + 0.06, 0]]);

// Crossed behind her back: from the front nothing of her arms shows there, she is quite round.
const behind = { ...flatHands.back, x: -0.49, y: 1.16, z: -3.16, ax: -0.5, ay: -0.6, az: 0, ex: -0.57, ey: 0.26, ez: -0.54, reach: 1.7, open: 0.5 };
// They come apart there, where nobody sees it, and then go round her sides, not through her.
const apart = { ...behind, x: 1.05, y: 1.36, z: -2.2, ax: 0.2, ay: 0.2, az: -0.4, ex: 0.55, ey: -0.45, ez: -0.9, reach: 1.15 };
const beside = { ...flatHands.ready, x: 1.66, y: 1.74, z: -0.1, ax: 0.2, ay: 0.97, az: 0.1, px: -0.35, py: 0, pz: 0.94, ex: 1, ey: -0.7, ez: -0.3, reach: 0.9 }; // nearly straight: folded in two it would show through itself
// A hand on either side of the edge, as if it were a blanket she holds up to her nose: elbows out, so that you see a whole arm. It goes
// with her head (`head`), so it lies on that edge whoever plays her.
const edge = { ...flatHands.eyes, x: 0.6, y: 2.02, z: 0.5, ax: -0.35, ay: 0.9, az: -0.1, px: -0.8, py: 0, pz: -0.6, ex: 0.9, ey: -1, ez: 0.2, reach: 1.36, open: 0.8, curl: 0.3, head: 1 };
const belly = { ...flatHands.belly, x: 0.72, y: 0.81, z: 0.87 };
// No higher than her chin.
const small = { ...flatHands.ready, x: 1.42, y: 1.68, z: 0.54, ax: 0.1, ay: 0.98, az: 0.1, px: -0.1, py: 0, pz: 1, open: 1, curl: 0.05 };
const near = { ...flatHands.chin, x: 0.61, y: 1.59, z: 0.82, ax: -0.3, ay: 0.93, az: -0.1, open: 0.55, curl: 0.5, reach: 1.05, head: 0 };
const known = new WeakMap();
/**
 * How low her shoulders have to be for her arms to be out of sight behind her: where she is widest. And whether they can be: a stalk
 * is too thin to hide anything, so on one they hang beside it.
 */
const hides = (now) => {
  if (!known.has(now)) {
    const [, y] = now.line.reduce((a, b) => (b[0] > a[0] ? b : a));
    known.set(now, { low: (clamp(y, 0.3 * now.height, now.shoulder[1]) - now.shoulder[1]) / ((now.upper + now.fore) / 1.15), much: smooth(0.55, 0.72, now.wide) });
  }
  return known.get(now);
};
const SOFT = ["bellyX", "bellyY", "bellyZ", "swayX"];
const BEAT = [[5.7, 0.2], [5.92, 0.75], [6.14, -0.7], [6.34, 0.6], [6.51, -0.45], [6.68, 0]];
// How a shy one stands, said here and not as a feeling: a feeling would take her colour, and she has to stay a peach.
const SHY = [["turn", 0.24], ["leanX", -0.03], ["leanZ", 0.06], ["twist", 0.08], ["nod", -0.2], ["roll", 0.12], ["yaw", -0.06], ["squash", -0.03], ["eyeH", -0.1], ["upper", 0.12], ["slant", -0.12], ["cheek", 0.4]];
const NEAR = [[0, 0], [1.2, 0], [2.4, 1], [4.6, 1], [5.5, 0]];

export default {
  long: 8,
  named: 5.94,
  // One change of colour: as she dares to come out. When she hears herself it goes back in.
  feelings: [[0, "calm"], [5.26, "happy", 0.5], [6.62, "calm"]],
  blinks: [4.84, 6.72],
  camera: (t) => {
    const k = track(NEAR, t);
    return { zoom: 1 + 0.3 * k, at: [0, 1.32 - 0.12 * k, 0] };
  },
  run(t, p, me) {
    const { rig } = me;
    const deep = (v) => (v === null ? 0 : rig.inside(v));
    const at = track(DEEP, t, deep);
    me.at(0, () => {
      me.set("headUp", deep(SHUT));
      me.set("light", 0.9);
      me.set("tilt", -0.12);
    });
    // On a body with a high top her head has further to go before one sees it, and her arms wait for it.
    const late = 0.34 * Math.max(0, (deep(1) - deep(GONE)) / (deep(EDGE) - deep(GONE)) - 0.25);
    me.put({
      x: over(t), y: high(t), crown: 1 - 0.97 * ease((t - 3.64) / 0.24) * (1 - ease((t - 4.04) / 0.34)),
      // Her arms are quite in her until her head comes, so nobody sees two stumps on a ball: somebody climbs out, head first.
      bare: 0.9 * hides(rig.now).much * span(t, 2.9, 3.6, 3.94 + late, 4.52 + late),
    });
    me.at(LAND, () => { me.loose.push("sloshY", -5); me.ripple(0.9, [0, 0.1, 0.5], 4.6, 0.34); me.splash(1); });
    me.at(DOWN, () => { me.ripple(0.35, [0, 0.1, 0.5], 4.6, 0.34); me.splash(0.4); });
    p.tilt += 0.15 * span(t, 0.6, 0.98, 1.04, 1.42) - 0.12 * (1 - ease((t - 0.42) / 0.34)) - 0.06 * span(t, 1.26, 1.5, 1.52, 1.84);
    // A fruit is firm: as long as she is shut nothing in her hangs back or swings on, and she stays round in the air too.
    if (t < 1.8) for (const k of SOFT) {
      me.loose.v[me.loose.at[k]] *= 0.86;
      me.loose.y[me.loose.at[k]] *= 0.86;
    }
    p.headUp += at;

    // First only the stem: it turns this way and that, as if it could see.
    const about = span(t, 1.44, 1.62, 1.66, 1.84) - span(t, 1.66, 1.84, 1.88, 2.06);
    p.yaw += 0.8 * about;
    p.roll += 0.2 * about;
    // Then her eyes: to one side, to the other, and there you are.
    const right = span(t, 2.4, 2.48, 2.64, 2.72);
    const left = span(t, 2.66, 2.74, 2.9, 2.98);
    p.gazeX += 0.95 * (right - left);
    p.yaw += 0.26 * span(t, 2.44, 2.64, 2.66, 2.86) - 0.3 * span(t, 2.7, 2.9, 2.92, 3.12);
    p.roll += 0.06 * (right - left);
    // Her heart stands still, and so does her breath.
    const caught = span(t, 2.95, 3.04, 3.18, 3.28);
    me.at(2.99, () => me.ripple(0.55));
    p.breathDeep *= 1 - span(t, 2.8, 3.0, 3.8, 4.1);
    p.eyeH += 0.45 * caught;
    p.eyeW += 0.2 * caught;
    p.headUp += 0.05 * caught;
    p.squash += 0.04 * caught;
    // Gone, faster than she came. All of her feels it.
    me.at(3.27, () => {
      me.body.push("squash", -1.3);
      me.loose.push("bellyY", -0.9);
    });
    p.squash -= 0.05 * span(t, 3.18, 3.38, 3.5, 3.86);
    // But the stem is still there. It trembles, and then that goes in too.
    p.roll += 0.12 * Math.sin((t - 3.44) * 36) * span(t, 3.4, 3.5, 3.56, 3.68);
    me.at(3.82, () => {
      me.body.push("squash", 0.7);
      me.loose.push("bellyY", 0.7);
    });

    // Two hands on the edge, one after the other, and then the eyes between them.
    const { low, much } = hides(rig.now);
    const hid = (1 - ease((t - 4.7) / 0.6)) * much;
    hold(p, "L", belly, ease((t - 4.7) / 0.6));
    hold(p, "R", belly, ease((t - 4.7) / 0.6));
    hold(p, "L", behind, hid);
    hold(p, "R", behind, hid);
    // Behind her they hang as low as her shoulders are.
    p.Ly += 0.93 * low * hid;
    p.Ry += 0.93 * low * hid;
    hold(p, "L", apart, much * span(t, 3.44, 3.9, 4.7, 5.3));
    hold(p, "R", apart, much * span(t, 3.56, 4.04, 4.7, 5.3));
    hold(p, "L", beside, span(t, 3.76, 4.24, 4.7, 5.3));
    hold(p, "R", beside, span(t, 3.84, 4.34, 4.7, 5.3));
    hold(p, "L", edge, span(t, 4.08, 4.48, 5.1, 5.6));
    hold(p, "R", edge, span(t, 4.2, 4.6, 5.04, 5.5));
    p.Llift += low * much * (1 - ease((t - 3.68) / 0.6));
    p.Rlift += low * much * (1 - ease((t - 3.82) / 0.6));
    const wary = span(t, 4.2, 4.56, 5.06, 5.5);
    p.roll += 0.2 * wary;
    p.nod -= 0.1 * wary;
    p.upper += 0.1 * wary;
    p.gazeX += 0.85 * span(t, 4.5, 4.58, 4.72, 4.8);
    p.gazeY += 0.12 * wary;
    // All the way up, in one breath.
    p.squash += -0.05 * span(t, 4.8, 5.03, 5.08, 5.32) + 0.05 * span(t, 5.16, 5.56, 5.7, 6.1);
    p.chest += 0.04 * span(t, 5.16, 5.6, 5.8, 6.3);

    const smile = 0.5 * span(t, 5.32, 5.52, 6.5, 6.7);
    p.open = mix(p.open, 0.2, smile);
    p.bend += 1.44 * smile;
    p.eyeW += 0.2 * smile;
    p.cheek += smile;
    // A wave no higher than her chin.
    const on = span(t, 5.44, 5.86, 6.58, 7.0);
    const beat = track(BEAT, t);
    hold(p, "R", small, on);
    p.Rax += 1.05 * beat * on;
    p.Rx += 0.3 * beat * on;
    p.Ry -= 0.06 * Math.abs(beat) * on;
    p.roll += (0.1 + 0.07 * beat) * on;
    p.leanX -= 0.03 * on;
    // And then she hears herself: eyes down, a hand at her chin; and up at you from under her lids.
    hold(p, "R", near, smooth(6.62, 6.96, t));
    const down = span(t, 6.68, 6.78, 7.02, 7.14);
    const end = span(t, 6.66, 7.04, 7.48, 8);
    p.gazeY += -0.8 * down + 0.6 * span(t, 7.06, 7.2, 7.6, 7.9);
    p.gazeX -= 0.4 * down;
    for (const [k, much_] of SHY) p[k] += much_ * end;
    p.nod -= 0.14 * down;
    // And she lets go: first the one, then the other. They sink home by themselves.
    if (t > 7.42) hold(p, "R", "rest");
    if (t > 7.55) hold(p, "L", "rest");
    // Half light, until she dares.
    const dares = smooth(4.8, 5.8, t);
    p.light *= mix(0.9, 1, dares) + 0.04 * caught;
    p.aura *= mix(0.65, 1, dares);
  },
};
