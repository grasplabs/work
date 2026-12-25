// Lines through time, for whatever an introduction puts somewhere by hand. An eye does not see where something is as well as it
// sees that its speed changes at once: so every corner in a line is rounded here. Each is worked out once, before he comes in, and
// after that it is only read.
import { clamp } from "../math.js";

const RATE = 240; // places a second

/** What f(t) says between `from` and `to`, with every corner in it rounded over about `wide` seconds. Before and after it nothing moves. */
export function softly(f, to, wide = 0.1, from = 0) {
  const half = Math.max(1, Math.round((wide * RATE) / 6)); // three times over so many places on either side
  const room = 3 * half;
  const n = Math.ceil((to - from) * RATE) + 1 + 2 * room;
  let line = new Float64Array(n);
  let next = new Float64Array(n);
  for (let i = 0; i < n; i++) line[i] = f(from + clamp((i - room) / RATE, 0, to - from));
  for (let k = 0; k < 3; k++) {
    let sum = (half + 1) * line[0];
    for (let i = 1; i <= half; i++) sum += line[i];
    for (let i = 0; i < n; i++) {
      next[i] = sum / (2 * half + 1);
      sum += line[Math.min(i + half + 1, n - 1)] - line[Math.max(i - half, 0)];
    }
    [line, next] = [next, line];
  }
  return (t) => {
    const x = clamp((t - from) * RATE + room, 0, n - 1.001);
    const i = Math.floor(x);
    return line[i] + (line[i + 1] - line[i]) * (x - i);
  };
}

/** A line past these moments, [when, how much]: level where it turns, never past what is asked, and without a corner. */
export function rail(keys, wide = 0.12) {
  const n = keys.length - 1;
  const slope = keys.map(([x, y], i) => {
    if (i === 0 || i === n) return 0;
    const a = (y - keys[i - 1][1]) / (x - keys[i - 1][0]);
    const b = (keys[i + 1][1] - y) / (keys[i + 1][0] - x);
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  });
  const cubic = (t) => {
    let i = 0;
    while (i < n - 1 && t >= keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0];
    const v = clamp((t - keys[i][0]) / h);
    const w = 1 - v;
    return keys[i][1] * (1 + 2 * v) * w * w + slope[i] * h * v * w * w + keys[i + 1][1] * v * v * (3 - 2 * v) - slope[i + 1] * h * v * v * w;
  };
  return softly(cubic, keys[n][0] + wide / 2, wide, keys[0][0] - wide / 2);
}

/**
 * The smoothest line past these moments, [when, ...numbers]: as a thin strip of steel would go, with nothing in it that changes at
 * once. It may swing a little past what is asked, as whatever flies does. Hands back the same list every time.
 */
export function flight(keys) {
  const n = keys.length;
  const many = keys[0].length - 1;
  const bends = Array.from({ length: many }, (_, j) => {
    // How much it bends at each of them, so that it goes from one stretch into the next without anyone seeing it. It begins and ends level.
    const a = new Float64Array(n), b = new Float64Array(n), c = new Float64Array(n), d = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const h = i ? keys[i][0] - keys[i - 1][0] : 0;
      const k = i < n - 1 ? keys[i + 1][0] - keys[i][0] : 0;
      a[i] = h;
      b[i] = 2 * (h + k);
      c[i] = k;
      d[i] = 6 * ((k ? (keys[i + 1][j + 1] - keys[i][j + 1]) / k : 0) - (h ? (keys[i][j + 1] - keys[i - 1][j + 1]) / h : 0));
    }
    for (let i = 1; i < n; i++) {
      const m = a[i] / b[i - 1];
      b[i] -= m * c[i - 1];
      d[i] -= m * d[i - 1];
    }
    for (let i = n - 1; i >= 0; i--) d[i] = (d[i] - (i < n - 1 ? c[i] * d[i + 1] : 0)) / b[i];
    return d;
  });
  const out = new Array(many).fill(0);
  return (t) => {
    let i = 0;
    while (i < n - 2 && t > keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0];
    const v = clamp((t - keys[i][0]) / h);
    const w = 1 - v;
    for (let j = 0; j < many; j++) {
      out[j] = w * keys[i][j + 1] + v * keys[i + 1][j + 1] + ((w * w * w - w) * bends[j][i] + (v * v * v - v) * bends[j][i + 1]) * h * h / 6;
    }
    return out;
  };
}

/** What happens once, each at its own moment: [[when, (me) => ...], ...]. */
export function once(cues, t, me) {
  for (let i = 0; i < cues.length; i++) {
    const [when, what] = cues[i];
    if (t >= when && t < when + 0.4) me.at(when + i * 1e-7, () => what(me));
  }
}

/** How far he is pressed or drawn out this moment, all together: by what he does, and by his own weight (soul.js). 1 is as he is. */
export function pressed({ body, loose }) {
  const x = body.get("squash") + loose.get("flat") - 1;
  const over = Math.abs(x) - 0.24;
  return 1 + (over <= 0 ? x : Math.sign(x) * (0.24 + 0.16 * (1 - Math.exp(-over / 0.16))));
}
/** And his head, which gives along with him a little. */
export const pressedHead = (me) => me.body.get("headSquash") * (1 + (pressed(me) - 1) * 0.35);
