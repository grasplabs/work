// The group hug has the lead: hug.js says for every moment where he stands, how he is squeezed and which way he looks, and here
// that becomes a pose of our own Soul. Where he is and how he is squeezed is followed exactly, because the others touch him
// there; his head, his eyes and his hands go by their own weight and come after. He bends as a soft body does, instead of
// turning like a picture, and whatever is loose on him feels that he is being dragged along.
import { clamp, mix, smooth, unit as unitOf } from "./film/math.js";
import { feelings as stances, flatHands, hold, still } from "./film/poses.js";
import { slots } from "./film/shaders.js";
import { formOf } from "./film/shapes.js";

const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k of Object.keys(by)) h[k] += by[k];
  return h;
};
// Where his hands go for each word of the choreography.
const fling = moved("wide", { x: -0.08, y: -0.12, ay: 0.1 });
const cheer = { L: moved("up", { x: 0.1, y: -0.06 }), R: moved("up", { x: 0.02 }) };
const clasp = { L: "over", R: "clasp" };
const REST = flatHands.rest;
const SIDES = ["L", "R"];
// What he feels is in how he stands and looks. Of its colours he takes a hint only: wholly, everybody in the hug would have the
// same ones, and at half strength they mix with his own to grey.
const MUCH = 0.5;
const TINT = 0.15;
const KEYS = Object.keys(still);
const AHEAD = 0.07; // his hands come that much later than they are told, so they are told that much earlier

const none = { x: 0, y: 0, rotation: 0, sx: 1, sy: 1, lookX: 0, lookY: 0, gazeX: 0, gazeY: 0, lean: 0, headRoll: 0, openL: 1, openR: 1 };
const numbers = Object.keys(none);

/** unit(): how many of the page's pixels one of his units is on his card. */
export function createLed(soul, { unit }) {
  let on = false;
  let was = none;
  let now = none;
  let begin = 0; // the moments, since he is led, between which he goes from the one pose to the other
  let end = 0;
  let wide = 2;
  let feeling = "calm";
  let felt = 0; // how strongly, in his pose
  let far = 0;
  const feelings = [];
  const { arms: built, size = 1 } = formOf(soul.name).build;
  const long = built.upper + built.fore;

  const follow = {
    long: Infinity, named: 0, feelings, blinks: [],
    firm: 0.8, // the others touch him: he gives as he is told to, and only a little by himself (`carry` in film/soul.js)
    run(t, p, me) {
      const u = end > begin ? clamp((t - begin) / (end - begin)) : 1;
      const at = {};
      for (const k of numbers) at[k] = mix(was[k] ?? none[k], now[k] ?? none[k], u);
      // He takes the lead over within a third of a second, and is not pulled into it.
      const firm = smooth(0, 0.3, t);
      const exactly = (k, v) => {
        p[k] = v;
        me.set(k, mix(soul.body.get(k), v, firm));
      };
      if (feeling !== "calm") for (const k of KEYS) p[k] += (stances[feeling][k] - still[k]) * (felt - TINT);
      const { rotation, sx, sy } = at;
      // Half of a tilt he rocks, the other half he bends, and his head keeps itself a little upright on it.
      const tilt = 0.45 * rotation;
      exactly("squash", sy * (1 + 0.3 * (p.squash - 1)));
      exactly("tilt", tilt);
      exactly("leanX", 0.95 * rotation + 1.3 * at.lean);
      p.wide += sx * Math.sqrt(sy) - 1;
      p.leanZ *= 0.5;
      p.turn = p.twist = 0;
      p.x = p.z = 0;
      p.roll = at.headRoll - 0.4 * rotation;
      p.yaw = 0.6 * at.lookX;
      p.nod = 0.45 * at.lookY;
      p.gazeX = 0.9 * at.gazeX;
      p.gazeY = 0.8 * at.gazeY;
      p.open *= (at.openL + at.openR) / 2;
      // He turns round his feet, so the place he rocks on is taken back.
      me.put({ x: at.x / unit() - tilt * 0.75 * (soul.rig.now.wide / 1.095) * size, y: -at.y / unit() });

      // Of what a feeling does with his hands only a hint is left: here the choreography has the say.
      const { cue, arms } = now;
      for (const s of SIDES) hold(p, s, "rest", 0.7);
      if (cue) {
        const much = clamp(cue.amount);
        for (const s of cue.hand === "both" ? SIDES : [cue.hand]) {
          if (cue.gesture === "clasp") hold(p, s, clasp[s], much);
          else if (cue.gesture === "cheer") hold(p, s, cheer[s], much);
          else if (cue.gesture === "wave") hold(p, s, moved("wave", { x: 0.2 * Math.sin(t * 13), ax: 0.6 * Math.sin(t * 13) }), much);
          else hold(p, s, fling, much);
        }
      }
      if (arms?.length === 2) embrace(p, arms, was.arms ?? arms, at, tilt, Math.max(end - begin, 1 / 120));
    },
  };

  /** Stephen's arms, given as points on the page, put into his own space: as long as they have to be, round everybody. */
  function embrace(p, arms, before, { rotation, sx, sy }, tilt, dt) {
    const k = unit() * size;
    const [l, r] = arms;
    // His shoulders are said from his middle and from the floor, so those can be found back from them (createHug in hug.js).
    const high = k * 2.66;
    const cx = (l.shoulder[0] + r.shoulder[0]) / 2 - rotation * 0.51 * high;
    const floor = (l.shoulder[1] + r.shoulder[1]) / 2 + 0.506 * high * sy;
    const [c, s] = [Math.cos(tilt + 0.4 * rotation), Math.sin(tilt + 0.4 * rotation)];
    // From the page to him as he is at rest, not yet tilted or squeezed.
    const own = ([x, y], d) => {
      const X = (x - cx) / k;
      const Y = (floor - y) / k;
      return [(d * (X * c - Y * s)) / mix(sx, 1, 0.4), (X * s + Y * c) / sy];
    };
    arms.forEach((a, i) => {
      const d = i ? 1 : -1;
      const b = before[i] ?? a;
      const go = [0, 1].map((j) => ((a.wrist[j] - b.wrist[j]) / dt) * AHEAD);
      const wrist = own([a.wrist[0] + go[0], a.wrist[1] + go[1]], d);
      const elbow = own(a.elbow, d);
      // Open they are beside him, and closing they come round in front of everyone.
      const round = clamp((1 - (a.front ?? 1)) * 2);
      const S = built.shoulder;
      const W = [wrist[0], wrist[1], mix(0.5, 1.7, round)];
      const E = [elbow[0], elbow[1], mix(0.35, 1.05, round)];
      const far = Math.hypot(...E.map((v, j) => v - S[j])) + Math.hypot(...W.map((v, j) => v - E[j]));
      const fore = unitOf(W.map((v, j) => v - E[j]));
      const way = unitOf(W.map((v, j) => v - S[j]));
      const pole = E.map((v, j) => v - S[j]);
      const along = pole.reduce((n, v, j) => n + v * way[j], 0);
      const out = unitOf(pole.map((v, j) => v - along * way[j]));
      const inwards = unitOf([-1, 0.1, 0.05]);
      const aim = unitOf(fore.map((v, j) => mix(v + (j === 1 ? 0.35 : 0), inwards[j], round)));
      const h = {
        x: W[0], y: W[1], z: W[2], ax: aim[0], ay: aim[1], az: aim[2],
        px: mix(-0.2, 0, round), py: mix(0.1, 0, round), pz: mix(1, -1, round), ex: out[0], ey: out[1], ez: out[2],
        reach: Math.max(REST.reach, (1.03 * far) / long), open: 1, curl: mix(0.05, 0.22, round), lift: 0.05, head: 0,
      };
      hold(p, i ? "R" : "L", h, clamp(a.grow ?? 1));
    });
    room = Math.max(room, (Math.max(...arms.flatMap((a) => [a.elbow, a.wrist]).map(([x]) => Math.abs(x - cx))) / k + 0.6) * size);
  }
  let room = 0; // how far from his middle his picture has to go, in his own units

  return {
    get on() { return on; },
    /** Whether his arms are told where to go: he is the one who holds the others. */
    get arms() { return on && now.arms?.length === 2; },
    /** The next pose, `dt` seconds after the last one; null when he is on his own again. */
    take(pose, dt) {
      if (!pose) {
        if (!on) return;
        on = false;
        soul.stop();
        soul.feel("calm");
        was = now = none;
        wide = 2;
        room = 0;
        return;
      }
      if (!on) {
        on = true;
        was = now = { ...none };
        begin = end = 0;
        feeling = soul.feeling;
        feelings.length = 0;
        soul.play(follow);
      }
      now = pose;
      end += dt;
      const { name, strength } = pose.feeling ?? { name: "calm", strength: 0 };
      const next = strength > 0.12 ? name : "calm";
      felt = MUCH * (0.55 + 0.45 * Math.min(1, strength));
      if (next !== feeling) {
        feeling = next;
        feelings.push([0, next, next === "calm" ? 1 : TINT]);
      }
    },
    /** He has been painted as he is now: the next picture goes on from here. */
    painted() {
      was = now;
      begin = end;
    },
    /** How many times as large as his card his picture is now: [across, up]. It grows in steps and never shrinks on the way. */
    more(view) {
      if (!on) return [1, 1];
      if (!now.arms) return [1.7, 1.3];
      // His arms fly open: as soon as they do there is room for where they are going.
      while (wide < 12 && wide * view < 2.6 * room) wide += 2;
      return [Math.max(2, wide), 1.25];
    },
    /**
     * The lights inside him reach no further than he is wide, and arms as long as this would end in the dark. So for as long as
     * he is led two of his lights go out into them, one to either side: far away and faint, they are all there is out there.
     */
    light(U) {
      far += ((on && now.arms ? 1 : 0) - far) * 0.12;
      if (far < 0.004) return;
      for (const [i, side] of [[4, 1], [5, -1]]) {
        const lamp = slots.uLamp + i * 4;
        const tint = slots.uTint + i * 4;
        U[lamp] += far * side * 2.4;
        U[lamp + 3] *= 0.003 ** far;
        U[tint + 3] *= (0.09 / U[tint + 3]) ** far;
      }
    },
    /** Where he has gone, for the camera to go along, and the same for the page. */
    get shift() { return on ? [now.x / unit(), -now.y / unit()] : [0, 0]; },
    get moved() { return on ? `translate(${now.x}px,${now.y}px)` : ""; },
  };
}
