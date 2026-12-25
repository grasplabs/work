// Weight. A number that follows another the way something with mass does.
import { TAU, clamp, mix } from "./math.js";

/** How long something with this much calm takes to get nearly there, in its own time. */
const takes = (calm) => 1.55 + 2.35 * Math.min(calm, 1.2) ** 3.2;

/** How soft what he is told comes in: a share of the time his own weight takes. And how long a push takes, in seconds. */
const SOFTLY = 0.27;
const PUSH = 0.028;
/** Whoever has gone a little too far into a pose sinks back into it, in about this many seconds: so he never stands frozen in one. */
const SINKS = 0.7;
const MOST = 0.05; // however large the pose is, never further than this

/**
 * Many of them at once, each with its own character: [quick, calm, eager, start, sink].
 * quick: how many swings a second it would make. calm: 1 comes to rest without swinging past, less swings on.
 * eager: how it starts. Above 0 it goes at once, below 0 it first draws back, as a body does before it moves.
 * sink: how much further than he was told he goes at first, a share of the way.
 */
export function createFollowers(traits) {
  const names = Object.keys(traits);
  const n = names.length;
  const at = Object.fromEntries(names.map((k, i) => [k, i]));
  const y = new Float64Array(n);
  const v = new Float64Array(n);
  const to = new Float64Array(n); // where each is told to go
  const last = new Float64Array(n);
  const k1 = new Float64Array(n);
  const k2 = new Float64Array(n);
  const k3 = new Float64Array(n);
  const gain = new Float64Array(n).fill(1);
  // What he is told comes in softly, and so does every push: nothing on him ever begins to move from one frame to the next.
  const w = new Float64Array(n);
  const kick = new Float64Array(n);
  const near = new Float64Array(n); // where he is told to be, softened once
  const sink = Float64Array.from(names, (k) => traits[k][4] ?? 0);
  const slow = new Float64Array(n); // where he was told to be, some time ago
  // Worked out once for a length of step, which is nearly always the same.
  let long = 0;
  const by = new Float64Array(n); // how much of the way it goes in one step
  const pull = new Float64Array(n);
  let give = 0;
  let late = 0;
  names.forEach((k, i) => (to[i] = y[i] = last[i] = near[i] = slow[i] = traits[k][3] ?? 0));
  /**
   * bounce: how much of its swinging each of them keeps. 1: all of it. 0: none, everything comes to rest where it goes.
   * What swings less starts a little quicker, so that he does not get slow of it.
   * faster, looser: he has become somebody else, who is quicker or looser than he was.
   */
  function tune(bounce, faster = 1, looser = 1) {
    names.forEach((k, i) => {
      const [quick, own_, eager = 0] = traits[k];
      const own = own_ < 1 ? Math.min(own_ / looser, 1) : own_;
      const calm = own < 1 ? 1 - (1 - own) * bounce : own;
      w[i] = TAU * quick * faster * Math.sqrt(takes(calm) / takes(own));
      k1[i] = (2 * calm) / w[i];
      k2[i] = 1 / (w[i] * w[i]);
      k3[i] = ((eager < 0 ? eager * mix(0.5, 1, bounce) : eager) * calm) / w[i];
      gain[i] = own < 1 ? mix(0.55, 1, bounce) : 1;
    });
    long = 0;
  }
  tune(1);
  function paced(dt) {
    long = dt;
    give = 1 - Math.exp(-dt / PUSH);
    late = 1 - Math.exp(-dt / SINKS);
    for (let i = 0; i < n; i++) {
      by[i] = 1 - Math.exp((-dt * w[i]) / SOFTLY);
      // Stable however quick it is and however long the step.
      pull[i] = dt / Math.max(k2[i], 1.1 * ((dt * dt) / 4 + (dt * k1[i]) / 2));
    }
  }
  /** One step towards `to`. */
  function go(dt) {
    if (dt !== long) paced(dt);
    for (let i = 0; i < n; i++) {
      // Softened twice: then it has a speed that grows and ends evenly, whatever was asked.
      const close = near[i] + (to[i] - near[i]) * by[i];
      const was = last[i];
      const x = was + (close - was) * by[i];
      near[i] = close;
      last[i] = x;
      let aim = x + (k3[i] * (x - was)) / dt;
      if (sink[i] !== 0) {
        slow[i] += (x - slow[i]) * late;
        aim += clamp(sink[i] * (x - slow[i]), -MOST, MOST);
      }
      const push = kick[i] * give;
      kick[i] -= push;
      const speed = v[i] + push;
      const place = y[i] + dt * speed;
      y[i] = place;
      v[i] = speed + pull[i] * (aim - place - k1[i] * speed);
    }
  }
  return {
    names, at, y, v, to, tune, go,
    get: (k) => y[at[k]],
    /** Gives it a push. */
    push(k, speed) {
      kick[at[k]] += speed * gain[at[k]];
    },
    /** Calls the same place by another number: after a full turn round, nought again. */
    shift(k, turn) {
      const i = at[k];
      y[i] += turn;
      last[i] += turn;
      near[i] += turn;
      slow[i] += turn;
    },
    set(k, value) {
      const i = at[k];
      y[i] = last[i] = near[i] = slow[i] = value;
      v[i] = kick[i] = 0;
    },
    step(dt, goal) {
      for (let i = 0; i < n; i++) to[i] = goal[names[i]];
      go(dt);
    },
  };
}
