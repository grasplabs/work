// Light that is nobody yet: the stars in the room, the small sun they gather into, the line it draws in the air, and the floor where that is
// water for a moment. All of it is somewhere in the room, in the same units as the Souls. It is painted on two sheets: one lies behind them and
// one before them, so that a star that goes round somebody is gone for as long as he is before it.
import { TAU, clamp, mix, random, smooth } from "./math.js";

const TINTS = { cool: [176, 208, 255], lilac: [196, 176, 255], warm: [255, 190, 140], gold: [255, 214, 150], white: [255, 255, 255] };
const KINDS = Object.keys(TINTS);
const HIGH = 5.6; // how high the room is that they float in
const DUST = 420; // so many grains there can be at once that somebody has shed

/** One soft round light in each colour, painted once and laid down as often as it is wanted. */
const spots = {};
const spot = (tint) => (spots[tint] ??= soften(document.createElement("canvas"), TINTS[tint]));
function soften(c, [r, gg, b]) {
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const f = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  // Light in air: bright in the middle, and then less and less for a long way.
  for (let i = 0; i <= 12; i++) {
    const x = i / 12, a = Math.exp(-((x / 0.17) ** 2)) + 0.32 * Math.exp(-((x / 0.42) ** 2)) * (1 - x) ** 1.2, w = Math.exp(-((x / 0.2) ** 2));
    f.addColorStop(x, `rgba(${[r, gg, b].map((v) => Math.round(mix(v, 255, w)))},${Math.min(1, a).toFixed(4)})`);
  }
  g.fillStyle = f;
  g.fillRect(0, 0, 128, 128);
  return c;
}

export function createSparks({ seed = 1, many = 260 } = {}) {
  const rnd = random(seed + 41);
  // ---------------------------------------------------------------- the stars
  const X = new Float32Array(many), Y = new Float32Array(many), Z = new Float32Array(many), UP = new Float32Array(many), R = new Float32Array(many), PH = new Float32Array(many);
  const LATE = new Float32Array(many), LONG = new Float32Array(many), ROUND = new Float32Array(many), WIDE = new Float32Array(many), BORN = new Float32Array(many), KIND = new Uint8Array(many), GONE = new Uint8Array(many);
  const OX = new Float32Array(many), OY = new Float32Array(many), VX = new Float32Array(many), VY = new Float32Array(many); // how far a hand has stirred them out of their way
  const PX = new Float32Array(many), PY = new Float32Array(many), PZ = new Float32Array(many), LIT = new Float32Array(many), SPEED = new Float32Array(many * 3);
  const settle = (i, born) => {
    X[i] = (rnd() - 0.5) * 13;
    Y[i] = rnd() * HIGH;
    Z[i] = -4.5 + 8.5 * rnd();
    UP[i] = 0.02 + 0.06 * rnd();
    R[i] = 0.009 + 0.017 * rnd() ** 2.2;
    PH[i] = rnd() * TAU;
    KIND[i] = rnd() < 0.62 ? 0 : rnd() < 0.72 ? 1 : 2;
    BORN[i] = born;
    GONE[i] = 0;
    OX[i] = OY[i] = VX[i] = VY[i] = 0;
    PX[i] = NaN;
  };
  for (let i = 0; i < many; i++) {
    settle(i, 0);
    LATE[i] = 0.62 * rnd() ** 1.4; // when it is off, how long it takes, and how often it goes round before it is in
    LONG[i] = 1.78 + 0.62 * rnd() - 0.5 * LATE[i];
    ROUND[i] = 2.1 + 0.9 * rnd();
    WIDE[i] = 0.26 + 0.5 * rnd() ** 0.8;
  }
  // The plane they turn in between his hands leans towards you: so it is a small galaxy, and no line.
  const N = [0.16, 0.76, 0.63], E = [0.9785, -0.206, 0], F = [N[1] * E[2] - N[2] * E[1], N[2] * E[0] - N[0] * E[2], N[0] * E[1] - N[1] * E[0]];
  let time = 0;
  let come = 0; // how many of them are in the sun already, from 0 to 1
  let disc = 0; // how many go round it
  let hum = 0; // and how much that one has just been given

  // ---------------------------------------------------------------- what is shed
  const G = Array.from({ length: DUST }, () => ({ life: 0, age: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0, tint: "white", falls: 0, drag: 0, bright: 1 }));
  const drops = Array.from({ length: 34 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0 })); // round ones, of the water itself
  let next = 0;
  /** A grain of light, from here and that fast. tint: one of ours, or "sun", the colour that one has just now. falls: how much it weighs; what weighs something hops once where it meets the floor. */
  function shed(x, y, z, vx, vy, vz, { life = 0.9, r = 0.014, tint = "white", falls = 0, drag = 1.6, bright = 1 } = {}) {
    const g = G[(next = (next + 1) % DUST)];
    g.life = life; g.age = 0; g.x = x; g.y = y; g.z = z; g.vx = vx; g.vy = vy; g.vz = vz; g.r = r; g.tint = tint; g.falls = falls; g.drag = drag; g.bright = bright;
  }

  /** Dust that comes to a place from all round it, in curves, for as long as it is on, and goes along with that place. wide: from how far. tint, other: its two colours. */
  const swarm = { at: [0, 0, 0], on: 0, wide: 0.8, tint: "lilac", other: "cool" };
  const COMING = 54, COMES = Array.from({ length: COMING }, () => { const a = rnd() * TAU, up = 2 * rnd() - 1, r = Math.sqrt(1 - up * up); return { x: r * Math.cos(a), y: up, z: r * Math.sin(a), far: 0.45 + 0.75 * rnd(), long: 0.55 + 0.5 * rnd(), late: rnd(), r: 0.008 + 0.011 * rnd() ** 2, turns: (rnd() < 0.5 ? -1 : 1) * (0.9 + 1.4 * rnd()) }; });
  const water = { at: [0, 0, 0], since: -1, tint: "gold", skin: ["#fff1c4", "#ffae70", "#ff6d8b", "#bd54df"] };
  const line = { on: 0, way: null, from: 0, to: 0, thin: 0.02, tint: "lilac" };
  /** The small sun: a ball of light that is never quite still. tint: one of ours, or any colour as [r, g, b]; it goes over into it softly. grains: how many go round it, 0 to 1. */
  const sun = { at: [0, 0, 0], on: 0, r: 0, tint: "gold", grains: 1 };
  const hue = { now: [...TINTS.gold], off: 0, spot: null, of: [-9, 0, 0] }; // the colour it has on the way there
  /** It is given something: a star, a word. It hums. */
  const give = (much = 0.5) => { hum += much; };

  /**
   * gather: since when they are called to `to`, or less than nought. hand: { at: [x, y], v: [x, y], on } where the pointer is, in the plane of the
   * room it is in, and how fast it goes: they swerve round it.
   */
  function step(dt, { gather = -1, to = null, hand = null } = {}) {
    time += dt;
    let there = 0, now = 0, turning = 0;
    const calm = Math.exp(-dt * 1.7), home = Math.exp(-dt * 0.8);
    for (let i = 0; i < many; i++) {
      if (GONE[i]) { there++; continue; }
      let x = X[i] + 0.2 * Math.sin(time * 0.31 + PH[i]), y = (Y[i] + UP[i] * time) % HIGH, z = Z[i] + 0.16 * Math.cos(time * 0.27 + PH[i] * 1.7);
      let lit = (0.42 + 0.42 * Math.sin(time * (0.7 + UP[i] * 6) + PH[i])) * smooth(BORN[i], BORN[i] + 1.4, time) * Math.sin((Math.PI * y) / HIGH) ** 0.6;
      if (gather > 0) {
        const u = clamp((gather - LATE[i]) / LONG[i]);
        if (u >= 1) { GONE[i] = 1; now++; continue; }
        if (u > 0) {
          // In long curves to a ring round the middle, and then as water goes into a drain: round and round, nearer and faster.
          const dx = x - to[0], dy = y - to[1], dz = z - to[2];
          const a = dx * E[0] + dy * E[1] + dz * E[2], b = dx * F[0] + dy * F[1] + dz * F[2], h = dx * N[0] + dy * N[1] + dz * N[2];
          const far = Math.hypot(a, b), in_ = smooth(0, 0.66, u), w = Math.atan2(b, a) - ROUND[i] * TAU * u ** 3.4 - 0.5 * in_;
          const r = mix(far, WIDE[i], in_ * in_ * (3 - 2 * in_)) * (u < 0.62 ? 1 : 1 - ((u - 0.62) / 0.38) ** 1.7), up = h * (1 - smooth(0, 0.6, u));
          const c = r * Math.cos(w), s = r * Math.sin(w);
          x = to[0] + c * E[0] + s * F[0] + up * N[0];
          y = to[1] + c * E[1] + s * F[1] + up * N[1];
          z = to[2] + c * E[2] + s * F[2] + up * N[2];
          lit = mix(Math.max(lit, 0.34), 1.35, smooth(0.1, 0.75, u));
          turning += smooth(0.45, 0.8, u);
        }
      }
      // A hand goes through them as through dust in the light: they swerve, turn round it, and float back.
      if (hand && hand.on > 0.02) {
        const ax = x + OX[i] - hand.at[0], ay = y + OY[i] - hand.at[1], d = Math.hypot(ax, ay) + 1e-3, near = Math.exp(-((d / 0.85) ** 2)) * hand.on;
        if (near > 0.004) {
          const fast = Math.min(7, Math.hypot(hand.v[0], hand.v[1])), spin = hand.v[0] * ay - hand.v[1] * ax > 0 ? 1 : -1;
          VX[i] += dt * near * ((ax / d) * (2.2 + 3 * fast) + (ay / d) * spin * 4.5 * fast + hand.v[0] * 1.8);
          VY[i] += dt * near * ((ay / d) * (2.2 + 3 * fast) - (ax / d) * spin * 4.5 * fast + hand.v[1] * 1.8);
          lit += 0.6 * near;
        }
      }
      OX[i] = (OX[i] + VX[i] * dt) * home; OY[i] = (OY[i] + VY[i] * dt) * home;
      VX[i] *= calm; VY[i] *= calm;
      x += OX[i]; y += OY[i];
      const j = i * 3, known = PX[i] === PX[i] && dt > 1e-5 && Math.abs(y - PY[i]) < 1.5; // (one that leaves by the ceiling comes in by the floor)
      SPEED[j] = known ? (x - PX[i]) / dt : 0; SPEED[j + 1] = known ? (y - PY[i]) / dt : 0; SPEED[j + 2] = known ? (z - PZ[i]) / dt : 0;
      PX[i] = x; PY[i] = y; PZ[i] = z; LIT[i] = lit;
    }
    come = (there + now) / many;
    const want = TINTS[sun.tint] ?? sun.tint, soon = sun.on < 0.01 ? 1 : 1 - Math.exp(-dt * 2.6);
    hue.off = 0;
    for (let k = 0; k < 3; k++) {
      hue.off += Math.abs(want[k] - hue.now[k]);
      hue.now[k] += (want[k] - hue.now[k]) * soon;
    }
    disc += (turning / many - disc) * (1 - Math.exp(-dt * 10));
    hum += (now * 0.09 - hum) * (1 - Math.exp(-dt * 9));
    for (const g of G) {
      if (g.age >= g.life) continue;
      g.age += dt;
      const slow = Math.exp(-g.drag * dt);
      g.vx *= slow; g.vz *= slow;
      g.vy = g.vy * slow - g.falls * dt;
      g.x += g.vx * dt; g.y += g.vy * dt; g.z += g.vz * dt;
      if (g.falls > 0 && g.y < 0.015 && g.vy < 0) { g.y = 0.015; g.vy *= -0.26; g.vx *= 0.5; g.vz *= 0.5; }
    }
    if (water.since >= 0) water.since += dt;
    for (const d of drops) {
      if (d.r <= 0) continue;
      // Up like a ball that is thrown; at the top it hangs for a moment, and then it falls.
      d.vy -= (Math.abs(d.vy) < 0.7 ? 3.4 : 7.4) * dt;
      d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      if (d.y < 0 && d.vy < 0) {
        d.r = 0;
        for (let i = 0; i < 3; i++) shed(d.x, 0.02, d.z, 0.9 * (rnd() - 0.5), 0.7 + 0.6 * rnd(), 0.9 * (rnd() - 0.5), { life: 0.4, r: 0.009, tint: water.tint, falls: 7, drag: 0.4 });
      }
    }
  }
  /** New ones come up in the room, a few at a time, in place of those that are in the sun. */
  function refill() {
    for (let i = 0; i < many; i++) if (GONE[i]) settle(i, time + 3.2 * rnd());
  }

  // ---------------------------------------------------------------- how it is painted
  const lay = (page, tint, x, y, r, a) => {
    if (a <= 0.004 || !(r > 0.15)) return;
    page.globalAlpha = Math.min(1, a);
    page.drawImage(tint === hue ? hue.spot : spot(tint), x - r, y - r, 2 * r, 2 * r);
  };
  /** The light of the sun as it is now: one of ours, or, on its way to another colour or in one of its own, one that is painted for it. */
  function sunny() {
    if (typeof sun.tint === "string" && hue.off < 5) return sun.tint;
    if (hue.of.some((v, k) => Math.abs(v - hue.now[k]) > 1.5)) {
      hue.of = [...hue.now];
      hue.spot = soften(hue.spot ?? document.createElement("canvas"), hue.now);
    }
    return hue;
  }
  /** A stroke that is thin where it began, and gone there: three of them in each other, each shorter and brighter than the last. */
  function streak(page, ax, ay, bx, by, wide, tint, a) {
    const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
    if (l < wide * 0.6) return;
    const nx = (-dy / l) * wide * 0.5, ny = (dx / l) * wide * 0.5, w = Math.atan2(ny, nx);
    page.fillStyle = `rgb(${(tint === hue ? hue.now : TINTS[tint]).map((v) => Math.round(mix(v, 255, 0.3)))})`;
    for (const [far, k] of STROKES) {
      page.globalAlpha = Math.min(1, a * k);
      page.beginPath();
      page.moveTo(bx - dx * far, by - dy * far);
      page.lineTo(bx + nx, by + ny);
      page.arc(bx, by, wide * 0.5, w, w - Math.PI, true);
      page.closePath();
      page.fill();
    }
  }
  const STROKES = [[1, 0.22], [0.66, 0.24], [0.36, 0.34]];
  function stars(back, front, see, split, much, by) {
    for (let i = 0; i < many; i++) {
      if (GONE[i] || PX[i] !== PX[i]) continue;
      const j = i * 3, [x, y, u] = see(PX[i], PY[i], PZ[i]), page = PZ[i] < split ? back : front;
      // In the dark only what is near a light is seen of them.
      const a = LIT[i] * (by ? by.on * Math.exp(-(((x - by.x) ** 2 + (y - by.y) ** 2) / (by.r * by.r))) : much);
      if (!(u > 0) || a <= 0.004) continue;
      const r = R[i] * u * (0.8 + 0.35 * Math.min(1.5, LIT[i])), fast = Math.hypot(SPEED[j], SPEED[j + 1], SPEED[j + 2]);
      if (fast > 0.5) {
        // Where it was a thirtieth of a second ago: a stroke, and not a row of points.
        const back_ = Math.min(0.036, 0.42 / fast), [ax, ay] = see(PX[i] - SPEED[j] * back_, PY[i] - SPEED[j + 1] * back_, PZ[i] - SPEED[j + 2] * back_);
        streak(page, ax, ay, x, y, Math.max(1.1, r * 1.9), KINDS[KIND[i]], a * 0.6);
      }
      lay(page, KINDS[KIND[i]], x, y, Math.max(1.6, r * 3.4), a);
      if (LIT[i] > 0.9) lay(page, KINDS[KIND[i]], x, y, r * 9, 0.16 * a * (LIT[i] - 0.6));
    }
  }
  function grains(back, front, see, split) {
    const own = sunny();
    for (const g of G) {
      if (g.age >= g.life) continue;
      const tint = g.tint === "sun" ? own : g.tint, v = g.age / g.life, a = g.bright * (1 - v) ** 1.4 * smooth(0, 0.06, g.age), page = g.z < split ? back : front;
      const [x, y, u] = see(g.x, g.y, g.z);
      if (!(u > 0)) continue;
      const r = Math.max(1.3, g.r * u * (1 - 0.45 * v));
      const [ax, ay] = see(g.x - g.vx * 0.028, g.y - g.vy * 0.028, g.z - g.vz * 0.028);
      streak(page, ax, ay, x, y, r * 1.5, tint, a * 0.6);
      lay(page, tint, x, y, r * 3.1, a);
    }
  }
  function swarms(back, front, see) {
    if (swarm.on <= 0.004) return;
    const { at: [cx, cy, cz], on, wide } = swarm;
    const where = (g, u) => {
      const r = g.far * wide * (1 - u) ** 1.35, w = g.turns * u * u * 2.4, c = Math.cos(w), s = Math.sin(w);
      return see(cx + r * (g.x * c - g.z * s), cy + r * g.y, cz + r * (g.x * s + g.z * c));
    };
    COMES.forEach((g, i) => {
      const u = (time / g.long + g.late) % 1, a = on * smooth(0, 0.22, u) * (1 - smooth(0.9, 1, u)) * mix(0.45, 1, u);
      if (a <= 0.004) return;
      const [x, y, k] = where(g, u), [bx, by] = where(g, Math.max(0, u - 0.034 / g.long)), tint = i % 5 === 0 ? "white" : i % 2 ? swarm.tint : swarm.other, r = Math.max(1.3, g.r * k), page = g.z * (1 - u) < -0.25 ? back : front;
      streak(page, bx, by, x, y, r * 1.5, tint, 0.6 * a);
      lay(page, tint, x, y, r * 3.2, a);
    });
  }
  function shines(front, see) {
    const [x, y, u] = see(...sun.at);
    // The light of all that goes round there, before there is a sun.
    if (disc > 0.01) {
      front.save();
      front.translate(x, y);
      front.rotate(0.2);
      front.scale(1, 0.62);
      lay(front, "gold", 0, 0, 1.15 * u, 0.42 * Math.min(1, disc * 1.8));
      lay(front, "cool", 0, 0, 1.9 * u, 0.2 * Math.min(1, disc * 1.8));
      front.restore();
    }
    if (sun.on <= 0.004) return;
    const r = sun.r * u * (1 + 0.035 * Math.sin(time * 5.3) + 0.03 * Math.sin(time * 8.1 + 1) + 0.22 * hum), a = sun.on, own = sunny();
    lay(front, own === "gold" ? "warm" : own, x, y, r * 17, 0.3 * a);
    lay(front, own, x, y, r * 8, 0.55 * a);
    lay(front, own, x, y, r * 4.4, 0.85 * a);
    // A soft ball that is never quite still: light goes about in it.
    for (let i = 0; i < 4; i++) {
      const w = time * (1.1 + 0.37 * i) * (i % 2 ? -1 : 1) + i * 1.9, d = r * (0.42 + 0.14 * Math.sin(time * 1.7 + i * 2.3));
      lay(front, i % 2 ? "white" : own, x + d * Math.cos(w), y + d * 0.85 * Math.sin(w), r * (1.5 + 0.3 * Math.sin(time * 2.6 + i * 1.4)), 0.42 * a);
    }
    lay(front, "white", x, y, r * 2.3, a);
    // And a few grains go round it, each on a way of its own.
    for (let i = 0; i < 9; i++) {
      const w = time * (2.4 + 0.5 * (i % 4)) * (i % 3 ? 1 : -1) + i * 2.2, there = clamp(sun.grains * 9 - i), d = r * (2 + 0.24 * i) * mix(0.3, 1, there), lean = 0.35 + 0.28 * Math.sin(i * 1.7), c = Math.cos(i * 0.9), s = Math.sin(i * 0.9), px = d * Math.cos(w), py = d * lean * Math.sin(w);
      lay(front, i % 3 ? "white" : own, x + px * c - py * s, y + px * s + py * c, Math.max(1.6, r * 0.24), (0.5 + 0.4 * Math.sin(w)) * a * there);
    }
  }
  /** The line, thin, swelling and thin again, as one stroke of a brush. Its edge is many edges, each a little further out and fainter: so it is soft. */
  const BRUSH = [[2.1, "lilac", 0.07], [1.85, "lilac", 0.09], [1.62, "lilac", 0.12], [1.42, "lilac", 0.16], [1.26, "lilac", 0.22], [1.12, "cool", 0.3], [1, "cool", 0.4], [0.88, "white", 0.5], [0.76, "white", 0.7], [0.62, "white", 1]];
  const SAMPLES = 110, SX = new Float32Array(SAMPLES), SY = new Float32Array(SAMPLES), SU = new Float32Array(SAMPLES), SW = new Float32Array(SAMPLES);
  function draws(front, see) {
    if (line.on <= 0.004 || !line.way || line.to <= line.from) return;
    for (let i = 0; i < SAMPLES; i++) {
      const [x, y, z] = line.way(mix(line.from, line.to, i / (SAMPLES - 1))), q = see(x, y, z);
      SX[i] = q[0]; SY[i] = q[1]; SU[i] = q[2];
    }
    for (let i = 0; i < SAMPLES; i++) {
      const v = i / (SAMPLES - 1), s = mix(line.from, line.to, v), own = line.straight ? smooth(line.straight - 0.24, line.straight + 0.04, s) : 0;
      // Pressed once, in the middle of its great curve. Its beginning is a point, and so is the end that is already gone.
      const swells = 0.022 + 0.1 * Math.exp(-(((s - 0.42) / 0.13) ** 2)) + 0.02 * Math.exp(-(((s - 0.13) / 0.07) ** 2));
      SW[i] = mix(swells, 0.052, own) * mix(smooth(0, 0.16, v), 1, own * smooth(0, 0.02, line.from - line.straight + 0.02)) * SU[i];
    }
    // Its light in the air: many faint ones close together are one even glow, and the closer they are the fainter each.
    for (let i = 2; i < SAMPLES; i += 2) {
      const r = 0.3 * SU[i] + SW[i] * 3;
      lay(front, line.tint, SX[i], SY[i], r, Math.min(0.2, (0.36 * Math.hypot(SX[i] - SX[i - 2], SY[i] - SY[i - 2])) / r) * line.on);
    }
    for (const [wide, tint, a] of BRUSH) {
      front.globalAlpha = a * line.on;
      front.fillStyle = `rgb(${TINTS[tint]})`;
      front.beginPath();
      for (let pass = 0; pass < 2; pass++) for (let j = 0; j < SAMPLES; j++) {
        const i = pass ? SAMPLES - 1 - j : j, p = Math.max(0, i - 1), q = Math.min(SAMPLES - 1, i + 1), dx = SX[q] - SX[p], dy = SY[q] - SY[p], l = Math.hypot(dx, dy) || 1, w = (pass ? -0.5 : 0.5) * Math.max(0.7, SW[i] * wide);
        front.lineTo(SX[i] - (dy / l) * w, SY[i] + (dx / l) * w);
      }
      front.closePath();
      front.fill();
    }
  }
  /** One round drop of it: its own colours, light where the light comes from, and a small gleam. */
  let round_ = null;
  function bead(page, x, y, r, a) {
    if (!(r > 0.4) || a <= 0) return;
    if (!round_) {
      round_ = document.createElement("canvas");
      round_.width = round_.height = 96;
      const g = round_.getContext("2d"), [light, orange, pink, deep] = water.skin, f = g.createRadialGradient(38, 34, 2, 48, 48, 44);
      f.addColorStop(0, light); f.addColorStop(0.35, orange); f.addColorStop(0.74, pink); f.addColorStop(1, deep);
      g.fillStyle = f;
      g.beginPath(); g.arc(48, 48, 44, 0, TAU); g.fill();
      const s = g.createRadialGradient(35, 31, 0, 35, 31, 12);
      s.addColorStop(0, "#fff"); s.addColorStop(1, "#fff0");
      g.fillStyle = s;
      g.fillRect(0, 0, 96, 96);
    }
    lay(page, "warm", x, y, r * 4.2, 0.4 * a);
    page.globalCompositeOperation = "source-over";
    page.globalAlpha = a;
    page.drawImage(round_, x - r * 1.09, y - r * 1.09, 2.18 * r, 2.18 * r);
    page.globalCompositeOperation = "lighter";
  }
  const ROUNDS = 56;
  /** A ring on the floor: half of it lies behind what stands in its middle. */
  function ring(page, see, [cx, , cz], r, from, to, wide, a, tint) {
    if (a <= 0.004) return;
    page.beginPath();
    for (let i = 0; i <= ROUNDS; i++) {
      const w = mix(from, to, i / ROUNDS), [x, y] = see(cx + r * Math.cos(w), 0, cz + r * Math.sin(w));
      if (i) page.lineTo(x, y); else page.moveTo(x, y);
    }
    page.lineWidth = wide;
    page.globalAlpha = Math.min(1, a);
    page.strokeStyle = `rgb(${TINTS[tint].map((v) => Math.round(mix(v, 255, 0.35)))})`;
    page.stroke();
  }
  function waters(back, front, see) {
    const h = water.since;
    if (h < 0 || h > 3.2) return;
    const { at, tint } = water, [cx, cy, u] = see(...at);
    // Rings run out over the whole floor, one after another, each lower than the one before.
    for (let j = 0; j < 4; j++) {
      const t = h - 0.05 - 0.2 * j;
      if (t <= 0) continue;
      const r = 0.12 + 3.3 * t - 0.3 * t * t, a = (1 - 0.2 * j) * (Math.exp(-1.35 * t) + 1.3 * Math.exp(-((t / 0.32) ** 2))) * smooth(0, 0.06, t) * (1 - smooth(1.9, 2.9, h)), broad = 1 + 0.8 * t;
      for (const [wide, k] of [[0.2, 0.07], [0.12, 0.1], [0.06, 0.16], [0.024, 0.42]]) ring(back, see, at, r, 0, TAU, Math.max(1, wide * broad * u), k * a, tint);
    }
    // Where it went in there is light in the floor.
    back.save();
    back.translate(cx, cy);
    back.scale(1, 0.24);
    lay(back, tint, 0, 0, 1.25 * u * (0.4 + 0.8 * smooth(0, 0.3, h)), 0.9 * (1 - smooth(0.1, 0.9, h)) * smooth(0, 0.04, h));
    back.restore();
    // A small crown of light goes up all round it, opens, and falls.
    const up = h / 0.86;
    if (up < 1) {
      const rise = Math.sin(Math.PI * up ** 0.62), r0 = 0.16 + 0.5 * up ** 0.7, TIPS = 11, [light, orange, pink] = water.skin;
      // Each of its tips is a tongue of water that runs out into a drop; they lean outward, and no two are of one height.
      for (let i = 0; i < TIPS * 2; i++) {
        const w = ((i + 0.5) / (TIPS * 2)) * TAU + 0.2, page = Math.sin(w) < 0 ? back : front, high = rise * (0.98 + 0.62 * Math.abs(Math.sin(i * 2.4 + 1))) * (i % 2 ? 0.55 : 1), out = r0 + (0.14 + 0.42 * up) * (0.6 + 0.4 * rise), half = (0.92 * Math.PI) / TIPS / 1.3;
        const a = see(at[0] + r0 * Math.cos(w - half), 0, at[2] + r0 * Math.sin(w - half)), b = see(at[0] + r0 * Math.cos(w + half), 0, at[2] + r0 * Math.sin(w + half));
        const m = see(at[0] + (r0 + 0.05) * Math.cos(w), high * 0.5, at[2] + (r0 + 0.05) * Math.sin(w)), t = see(at[0] + out * Math.cos(w), high, at[2] + out * Math.sin(w));
        const glow_ = page.createLinearGradient(0, a[1], 0, t[1]);
        glow_.addColorStop(0, pink);
        glow_.addColorStop(0.5, orange);
        glow_.addColorStop(1, light);
        page.globalAlpha = 0.62 * (1 - up ** 2.2);
        page.fillStyle = glow_;
        page.beginPath();
        page.moveTo(a[0], a[1]);
        page.bezierCurveTo(mix(a[0], m[0], 0.2), m[1], mix(m[0], t[0], 0.45), mix(m[1], t[1], 0.55), t[0], t[1]);
        page.bezierCurveTo(mix(m[0], t[0], 0.45), mix(m[1], t[1], 0.55), mix(b[0], m[0], 0.2), m[1], b[0], b[1]);
        page.closePath();
        page.fill();
        if (up < 0.72) bead(page, t[0], t[1], 0.05 * u * (i % 2 ? 0.7 : 1), 1 - smooth(0.5, 0.72, up));
      }
    }
    for (const d of drops) {
      if (d.r <= 0) continue;
      const [x, y, v] = see(d.x, d.y, d.z);
      bead(d.z < at[2] ? back : front, x, y, d.r * v, 1);
    }
  }

  return {
    sun, line, water, swarm, shed, step, refill, give,
    /** How many of the stars are in the sun by now, 0 to 1, and how it hums as they come in. */
    get come() { return come; },
    get hum() { return hum; },
    get disc() { return disc; },
    /** The floor is water: something heavy fell in there. */
    drop(at, tint) {
      water.at = [...at];
      water.since = 0;
      water.tint = tint;
      // What it throws up: round drops from the rim of the crown, and fine ones between them.
      drops.forEach((d, i) => {
        const w = ((i + 0.5 * rnd()) / drops.length) * TAU * 2, out = 0.42 + 0.75 * rnd(), high = 3.0 + 2.3 * rnd() ** 1.3;
        Object.assign(d, { x: at[0] + 0.2 * Math.cos(w), y: 0.05, z: at[2] + 0.2 * Math.sin(w), vx: out * Math.cos(w), vy: high, vz: out * Math.sin(w), r: 0.026 + 0.05 * rnd() ** 1.8 });
      });
      for (let i = 0; i < 50; i++) {
        const w = TAU * rnd(), out = 0.5 + 1.5 * rnd(), high = 1.8 + 3.6 * rnd() ** 1.5;
        shed(at[0] + 0.12 * Math.cos(w), 0.05, at[2] + 0.12 * Math.sin(w), out * Math.cos(w), high, out * Math.sin(w), { life: 0.9 + 0.7 * rnd(), r: 0.009 + 0.012 * rnd(), tint: rnd() < 0.35 ? "white" : tint, falls: 7.4, drag: 0.35, bright: 1.1 });
      }
    },
    /** back, front: two pages to paint on. much: how bright the stars are; by: { x, y, r, on } in the picture, or only those round there.  see(x, y, z): where that is in the picture, and how large one unit is there. split: how near the one is they go round. */
    paint(back, front, see, { much = 1, split = 0.4, by = null } = {}) {
      waters(back, front, see);
      stars(back, front, see, split, much, by);
      grains(back, front, see, split);
      swarms(back, front, see);
      draws(front, see);
      shines(front, see);
    },
  };
}
