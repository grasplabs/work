// How an arm gets where it is told to go. The hand goes round his shoulder by an arc, and sinks back when it goes home; the mitt
// turns as a wrist turns; the elbow goes round like a door on its hinges; and the middle of the arm gives way when the hand gets
// going, for an arm is no stick.
// This happens 240 times a second for every Soul that can be seen. So nothing is made here that would have to be thrown away
// again: everything is numbers in rows that stay, and a way is three of them (x, y, z).
import { clamp, mix, smooth } from "./math.js";
import { HANDS, flatHands, still } from "./poses.js";
import { createFollowers } from "./springs.js";

const { rest } = flatHands;
const MANY = HANDS.length;
const FROM = { L: Object.keys(still).indexOf("Lx"), R: Object.keys(still).indexOf("Rx") }; // where the numbers of a hand begin in a row (`toRow` in poses.js)
const TO = Uint8Array.from(HANDS, (_, i) => (i < 3 ? i : i + 1)); // and where they are among his springs: `far` comes after x, y and z
const [FAR, AIM, PALM, ELBOW, REACH, OPEN, CURL, LIFT, HEAD] = [3, 4, 7, 10, 13, 14, 15, 16, 17];
const [SUNK, SINKS, ROUND, LONG] = [0, 1, 2, 3]; // how much of it lies in him and how fast that changes, how fast his elbow goes round, and how far from his shoulder it goes
const OUTSIDE = [0.9, 0.1, 0.42]; // past this side a mitt turns when it has to go right round
const ARC = [1, 0.05, 0.42]; // and past this one a hand goes
const STIFF = 40; // how firmly a mitt is held, in turns of one radian a second
const MOST = 9.5; // how fast a wrist turns
const size = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
/** Makes a way in a row as long as one. */
const one = (v) => {
  const l = size(v[0], v[1], v[2]) || 1e-9;
  v[0] /= l;
  v[1] /= l;
  v[2] /= l;
};

/**
 * traits: how each number of it moves (springs.js), `far` after x, y and z. shoulder: where it begins, in the measures that poses are said in.
 * What it gives back has all that springs have (springs.js), and `go`, `begin` and `stand` of its own.
 */
export function createArm(side, traits, shoulder) {
  const from = FROM[side];
  const [SX, SY, SZ] = shoulder;
  const far0 = size(rest.x - SX, rest.y - SY, rest.z - SZ);
  const start = { ...rest, x: (rest.x - SX) / far0, y: (rest.y - SY) / far0, z: (rest.z - SZ) / far0, far: far0 };
  const springs = createFollowers(Object.fromEntries(Object.entries(traits).map(([k, [q, c, e]]) => [k, [q, c, e, start[k]]])));
  const { y: is, v: goes, to } = springs;
  const at = Float64Array.from(HANDS, (k) => rest[k]); // where each of its numbers is on its way
  const v = new Float64Array(MANY);
  const own = Float64Array.of(1, 0, 0, far0);
  const here = Float64Array.of(rest.x, rest.y, rest.z); // where the hand is
  const speed = new Float64Array(3);
  const pull = new Float64Array(3);
  const whip = new Float64Array(3);
  const elbow = Float64Array.of(rest.ex, rest.ey, rest.ez);
  const drag = new Float64Array(3); // the mitt comes after the wrist
  const turn = new Float64Array(4); // how the mitt is held: as one turn, and how fast that is turning
  const spin = new Float64Array(3);
  const aim = new Float64Array(3); // which way it points, and which way its palm faces
  const palm = new Float64Array(3);
  const line = new Float64Array(3);
  const Y = new Float64Array(3);
  const Z = new Float64Array(3);

  const asked = new Float64Array(4); // how it should be held
  /** The turn that carries up onto Y and to the front onto Z (`qbasis` in math.js). */
  function basis() {
    const x0 = Y[1] * Z[2] - Y[2] * Z[1], x1 = Y[2] * Z[0] - Y[0] * Z[2], x2 = Y[0] * Z[1] - Y[1] * Z[0];
    const all = x0 + Y[1] + Z[2];
    if (all > 0) {
      const s = Math.sqrt(all + 1) * 2;
      asked[0] = (Y[2] - Z[1]) / s; asked[1] = (Z[0] - x2) / s; asked[2] = (x1 - Y[0]) / s; asked[3] = s / 4;
    } else if (x0 > Y[1] && x0 > Z[2]) {
      const s = Math.sqrt(1 + x0 - Y[1] - Z[2]) * 2;
      asked[0] = s / 4; asked[1] = (Y[0] + x1) / s; asked[2] = (Z[0] + x2) / s; asked[3] = (Y[2] - Z[1]) / s;
    } else if (Y[1] > Z[2]) {
      const s = Math.sqrt(1 + Y[1] - x0 - Z[2]) * 2;
      asked[0] = (Y[0] + x1) / s; asked[1] = s / 4; asked[2] = (Z[1] + Y[2]) / s; asked[3] = (Z[0] - x2) / s;
    } else {
      const s = Math.sqrt(1 + Z[2] - x0 - Y[1]) * 2;
      asked[0] = (Z[0] + x2) / s; asked[1] = (Z[1] + Y[2]) / s; asked[2] = s / 4; asked[3] = (x1 - Y[0]) / s;
    }
  }
  /** `to` minus how much of it goes along the way `by`. */
  const across = (to_, x, y, z, by) => {
    const k = x * by[0] + y * by[1] + z * by[2];
    to_[0] = x - by[0] * k;
    to_[1] = y - by[1] * k;
    to_[2] = z - by[2] * k;
  };
  /** Which way up and to the front are for a mitt that is held like `turn`. */
  function held() {
    const x = turn[0], y = turn[1], z = turn[2], w = turn[3];
    aim[0] = 2 * (x * y - w * z); aim[1] = 1 - 2 * (x * x + z * z); aim[2] = 2 * (y * z + w * x);
    palm[0] = 2 * (x * z + w * y); palm[1] = 2 * (y * z - w * x); palm[2] = 1 - 2 * (x * x + y * y);
  }
  /** It is held at once so that it points along Y, and its palm faces Z as well as it can. */
  function hold() {
    one(Y);
    across(Z, Z[0], Z[1], Z[2], Y);
    one(Z);
    basis();
    turn.set(asked);
    spin.fill(0);
    held();
  }
  /**
   * The mitt on its way to how it is held next: where it points and where its palm faces turn together, as one thing with weight. It
   * never turns faster than a wrist can, and never begins or ends at once.
   */
  function wield(dt) {
    for (let i = 0; i < 3; i++) Y[i] = is[AIM + i] - drag[i];
    one(Y);
    if (aim[0] * Y[0] + aim[1] * Y[1] + aim[2] * Y[2] < -0.9) {
      for (let i = 0; i < 3; i++) Y[i] += OUTSIDE[i] * 0.8;
      one(Y);
    }
    const px = is[PALM], py = is[PALM + 1], pz = is[PALM + 2];
    across(Z, px, py, pz, Y);
    // Where the palm would face the way it points, it stays as it was.
    const l = size(Z[0], Z[1], Z[2]);
    const clear = smooth(0.12, 0.4, l / Math.max(size(px, py, pz), 1e-6));
    if (clear < 1) {
      const k = palm[0] * Y[0] + palm[1] * Y[1] + palm[2] * Y[2];
      const x = palm[0] - Y[0] * k, y = palm[1] - Y[1] * k, z = palm[2] - Y[2] * k;
      const n = size(x, y, z) || 1e-9;
      const m = l || 1e-9;
      Z[0] = mix(x / n, clear > 0 ? Z[0] / m : palm[0], clear);
      Z[1] = mix(y / n, clear > 0 ? Z[1] / m : palm[1], clear);
      Z[2] = mix(z / n, clear > 0 ? Z[2] / m : palm[2], clear);
    }
    across(Z, Z[0], Z[1], Z[2], Y);
    one(Z);
    basis();
    // From how it is held to that: `asked` times the inverse of `turn`.
    const a0 = asked[0], a1 = asked[1], a2 = asked[2], a3 = asked[3], q0 = turn[0], q1 = turn[1], q2 = turn[2], q3 = turn[3];
    const x = -a3 * q0 + a0 * q3 - a1 * q2 + a2 * q1;
    const y = -a3 * q1 + a0 * q2 + a1 * q3 - a2 * q0;
    const z = -a3 * q2 - a0 * q1 + a1 * q0 + a2 * q3;
    const w = a3 * q3 + a0 * q0 + a1 * q1 + a2 * q2;
    // The shorter way round; when both are as long, the way it is turning already.
    const goes_ = spin[0] * x + spin[1] * y + spin[2] * z;
    const back = Math.abs(w) < 0.12 && Math.abs(goes_) > 0.05 ? goes_ < 0 : w < 0;
    const s = size(x, y, z);
    const left = 2 * Math.atan2(s, Math.abs(w));
    const by = s < 1e-6 ? 0 : ((back ? -1 : 1) * Math.min(left, (2 * MOST) / STIFF)) / s;
    // As firm as it is, it is worked out exactly over the step: it holds however long that is.
    const stays = Math.exp(-2 * STIFF * dt);
    const more = by * STIFF * 0.5 * (1 - stays);
    spin[0] = x * more + spin[0] * stays;
    spin[1] = y * more + spin[1] * stays;
    spin[2] = z * more + spin[2] * stays;
    const fast = size(spin[0], spin[1], spin[2]);
    if (fast > 1e-6) {
      const k = Math.sin((fast * dt) / 2) / fast;
      const b0 = spin[0] * k, b1 = spin[1] * k, b2 = spin[2] * k, b3 = Math.cos((fast * dt) / 2);
      const r0 = b3 * q0 + b0 * q3 + b1 * q2 - b2 * q1, r1 = b3 * q1 - b0 * q2 + b1 * q3 + b2 * q0, r2 = b3 * q2 + b0 * q1 - b1 * q0 + b2 * q3, r3 = b3 * q3 - b0 * q0 - b1 * q1 - b2 * q2;
      const n = Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2 + r3 * r3) || 1;
      turn[0] = r0 / n; turn[1] = r1 / n; turn[2] = r2 / n; turn[3] = r3 / n;
    }
    held();
  }
  /**
   * Where his elbow is, seen along the line from his shoulder to his hand: it goes round that line with weight. Where his arm points the very
   * way his elbow should, no side is right, and it stays on the one where it was. So it never jumps across.
   */
  function crook(dt) {
    across(elbow, elbow[0], elbow[1], elbow[2], line);
    one(elbow);
    const px = is[ELBOW], py = is[ELBOW + 1], pz = is[ELBOW + 2];
    const k = px * line[0] + py * line[1] + pz * line[2];
    const x = px - line[0] * k, y = py - line[1] * k, z = pz - line[2] * k;
    const e0 = elbow[0], e1 = elbow[1], e2 = elbow[2];
    const much = size(x, y, z) / Math.max(size(px, py, pz), 1e-6);
    const w = 15 * smooth(0.04, 0.5, much);
    const far = much > 1e-3 ? Math.atan2((e1 * z - e2 * y) * line[0] + (e2 * x - e0 * z) * line[1] + (e0 * y - e1 * x) * line[2], e0 * x + e1 * y + e2 * z) : 0;
    own[ROUND] += (w * w * clamp(far, -1.1, 1.1) - 2 * Math.max(w, 6) * own[ROUND]) * dt;
    const c = Math.cos(own[ROUND] * dt), s = Math.sin(own[ROUND] * dt);
    elbow[0] = e0 * c + (line[1] * e2 - line[2] * e1) * s;
    elbow[1] = e1 * c + (line[2] * e0 - line[0] * e2) * s;
    elbow[2] = e2 * c + (line[0] * e1 - line[1] * e0) * s;
    one(elbow);
  }

  Y.set([rest.ax, rest.ay, rest.az]);
  Z.set([rest.px, rest.py, rest.pz]);
  hold();
  return {
    ...springs,
    /** One step of time towards where the pose wants it: as a row of numbers (`toRow` in poses.js). */
    go(dt, row) {
      // On its way home a hand takes its time: it sinks back, it is not put away.
      const homeward = 1 - smooth(0.05, 0.5, size(row[from] - rest.x, row[from + 1] - rest.y, row[from + 2] - rest.z));
      const pace = mix(60, 6.4, homeward);
      const stays = Math.exp(-pace * dt);
      for (let i = 0; i < MANY; i++) {
        // It starts slowly, falls, and is let down gently: a spring that never swings past.
        const goal = row[from + i];
        const off = at[i] - goal;
        const push = (v[i] + pace * off) * dt;
        v[i] = (v[i] - pace * push) * stays;
        to[TO[i]] = at[i] = goal + (off + push) * stays;
      }
      // Round his shoulder, and by its outside: a hand goes by an arc, the wider the further it has to go.
      const x = at[0] - SX, y = at[1] - SY, z = at[2] - SZ;
      // Straight home from above his shoulder to below it, it would come so close to it that his arm folds up. So it stays about as far off as
      // where it was and where it goes.
      own[LONG] += (size(row[from] - SX, row[from + 1] - SY, row[from + 2] - SZ) - own[LONG]) * (1 - Math.exp(-0.5 * pace * dt));
      const straight = Math.max(size(x, y, z), 0.05);
      const far = Math.max(straight, 0.85 * own[LONG]);
      const now = size(is[0], is[1], is[2]) || 1e-9;
      const wide = 0.42 * Math.max(1 - (is[0] * x + is[1] * y + is[2] * z) / now / straight, 0) ** 1.5;
      Y[0] = x / straight + ARC[0] * wide;
      Y[1] = y / straight + ARC[1] * wide;
      Y[2] = z / straight + ARC[2] * wide;
      one(Y);
      to.set(Y);
      to[FAR] = far;
      springs.go(dt);
      line[0] = is[0];
      line[1] = is[1];
      line[2] = is[2];
      one(line);
      // When the hand has to get going the middle of the arm is ahead and the hand comes after; when it stops, the hand goes on for a
      // moment. So the middle gives way by how much the hand speeds up.
      const give = 1 - Math.exp(-dt * 26);
      for (let i = 0; i < 3; i++) {
        const place = shoulder[i] + line[i] * is[FAR];
        const fast = (place - here[i]) / dt;
        pull[i] += ((fast - speed[i]) / dt - pull[i]) * give;
        whip[i] += (pull[i] * 0.0021 - whip[i]) * give;
        here[i] = place;
        speed[i] = fast;
      }
      crook(dt);
      // How much it lies in him goes by time as well as by place: out in a moment, and back in slowly, like a hand into dough.
      const lies = 1 - smooth(0.06, 0.62, size(here[0] - rest.x, here[1] - rest.y, here[2] - rest.z));
      const w = lies < own[SUNK] ? 13 : 5.2;
      own[SINKS] += (w * w * (lies - own[SUNK]) - 2 * w * own[SINKS]) * dt;
      own[SUNK] = clamp(own[SUNK] + own[SINKS] * dt);
      // The mitt drags behind the wrist, and turns as a wrist turns: by its outside, never through itself.
      for (let i = 0; i < 3; i++) drag[i] = clamp(goes[i] * is[FAR] * 0.085, -0.7, 0.7);
      wield(dt);
    },
    /** For this moment somebody else says where the hand is and how fast it goes (together/crowd.js). From there it goes on by itself. */
    lead(x, y, z, vx, vy, vz) {
      at[0] = x; at[1] = y; at[2] = z;
      v[0] = vx; v[1] = vy; v[2] = vz;
      const far = Math.max(size(x - SX, y - SY, z - SZ), 0.05);
      const dx = (x - SX) / far, dy = (y - SY) / far, dz = (z - SZ) / far;
      const off = dx * vx + dy * vy + dz * vz;
      springs.set("x", dx);
      springs.set("y", dy);
      springs.set("z", dz);
      springs.set("far", far);
      goes[0] = (vx - dx * off) / far;
      goes[1] = (vy - dy * off) / far;
      goes[2] = (vz - dz * off) / far;
      goes[FAR] = off;
      own[LONG] = far;
      here[0] = x; here[1] = y; here[2] = z;
    },
    /** From one moment to the next it is where this pose has it, and at rest. */
    begin(row) {
      for (let i = 0; i < MANY; i++) {
        at[i] = row[from + i];
        v[i] = 0;
        springs.set(HANDS[i], at[i]);
      }
      const x = at[0] - SX, y = at[1] - SY, z = at[2] - SZ;
      const far = Math.max(size(x, y, z), 0.05);
      springs.set("x", x / far);
      springs.set("y", y / far);
      springs.set("z", z / far);
      springs.set("far", far);
      own[SUNK] = 1 - smooth(0.06, 0.62, size(at[0] - rest.x, at[1] - rest.y, at[2] - rest.z));
      own[SINKS] = own[ROUND] = 0;
      own[LONG] = far;
      for (let i = 0; i < 3; i++) {
        here[i] = at[i];
        elbow[i] = at[9 + i];
        speed[i] = pull[i] = whip[i] = drag[i] = 0;
      }
      Y.set(at.subarray(3, 6));
      Z.set(at.subarray(6, 9));
      hold();
    },
    /** How it stands now, written into his stance (`arms` there). lx, ly, lz: how far his hands lag behind the rest of him. deep: how deep he breathes. */
    stand(arm, lx, ly, lz, deep) {
      const l = is[FAR] / (size(is[0], is[1], is[2]) || 1e-9);
      const free = 1 - own[SUNK];
      arm.at[0] = SX + is[0] * l + lx * free;
      arm.at[1] = SY + is[1] * l + ly * free;
      arm.at[2] = SZ + is[2] * l + lz * free;
      let wind = 0;
      const long = size(palm[0], palm[1], palm[2]) || 1e-9;
      for (let i = 0; i < 3; i++) {
        arm.aim[i] = aim[i];
        arm.palm[i] = palm[i];
        arm.elbow[i] = elbow[i];
        arm.whip[i] = 0.13 * Math.tanh(whip[i] / 0.13);
        wind += (drag[i] * palm[i]) / long;
      }
      wind *= 0.9;
      arm.reach = Math.max(0.5, is[REACH]);
      arm.lift = is[LIFT] + deep * 0.9;
      arm.head = clamp(is[HEAD]);
      // Where it lies in his side it is part of him; as soon as it leaves, it is an arm.
      arm.rest = own[SUNK];
      // Either he makes a mitt of it or he opens it: halfway there are only lumps.
      const open = smooth(0.18, 0.82, is[OPEN]) * mix(1, 1.08, clamp(is[OPEN] - 1, 0, 1));
      const curl = Math.min(is[CURL], 1.5);
      const shut = 1 - open;
      // Asked to fold further than it can (up to 2.5), a closed one puts its thumb up. So on the way there it is a closed hand first.
      const up = clamp(is[CURL] - 1.5) * shut;
      const flat = arm.digits[0], thumb = arm.digits[1];
      // Closed he folds it, once over: it is still a mitt, and no ball.
      flat[0] = curl * (1 - 0.55 * shut) + wind + 0.04;
      flat[1] = curl * 0.9 * (1 - 0.55 * shut) + wind;
      flat[2] = mix(0.75, 1, open);
      flat[3] = shut;
      // His thumb lies along it then, and never quite goes in: a mitt without one would only be the end of an arm.
      thumb[0] = -0.15 * clamp(curl) - 0.35 * shut;
      thumb[1] = curl * 0.42 * (1 - 0.4 * shut) - 0.2 * shut;
      thumb[2] = curl * 0.5 * (1 - 0.4 * shut) + 0.3 * shut;
      thumb[3] = mix(0.95, 1, open);
      if (up > 0) {
        thumb[0] = mix(thumb[0], 0.62, up);
        thumb[1] = mix(thumb[1], -0.1, up);
        thumb[2] = mix(thumb[2], -0.1, up);
        thumb[3] = mix(thumb[3], 1.16, up);
      }
    },
  };
}
