// The rig: from how a Soul stands to every number that the graphics card needs of him, sixty times a second.
//
// This is `measure` in ../rig.js, with all it calls there, name for name and in the same order. Read that first: why things are
// done is said there, and here only what is different. What is changed there has to be changed here. What comes out is the same
// but for the last digits; ../../tools/frame.test.mjs holds the two against each other, frame by frame.
//
// JavaScript writes what is known of a Soul into his `Form` when he is made, how he stands into his `Stance` before every
// picture, and calls measure(). Nothing here asks for memory, so nothing has ever to be cleared away.

#include <wasm_simd128.h>
#include "small.h"
HANDED_IN("atan2") double angle(double y, double x);

enum { ARM = 14, TOUCH = 7, LAMPS = 6, HEAD_LAMPS = 5, CROWN = 8, RINGS = 4, KIN = 6 }; // as in shaders.js
enum { SOULS = 32, NUMBERS = 2048, SEGMENTS = 40, ARCS = 9 };

// ------------------------------------------------------------ curves and turns
// Curves and turns only have to be right to twelve digits or so: nobody sees more, and it is twice as fast as all sixteen.
typedef union { double d; long long i; } Bits;
/** e to the x. */
ONCE double e_to_the(double x) {
  if (x < -40) return 0;
  const double k = __builtin_floor(x * 1.4426950408889634 + 0.5), r = x - k * 0.6931471805599453, t = r * r;
  const double p = 1 + r + t * (1.0 / 2 + r * (1.0 / 6) + t * (1.0 / 24 + r * (1.0 / 120) + t * (1.0 / 720 + r * (1.0 / 5040) + t * (1.0 / 40320 + r * (1.0 / 362880) + t * (1.0 / 3628800)))));
  const Bits two = { .i = (long long)((int)k + 1023) << 52 };
  return p * two.d;
}
/** a to the b, for an `a` that is not less than nothing. */
ONCE double power(double a, double b) {
  if (a <= 1e-300) return 0;
  Bits m = { .d = a };
  int k = (int)(m.i >> 52) - 1023;
  m.i = (m.i & 0xfffffffffffffLL) | (1023LL << 52);
  if (m.d > 1.4142135623730951) { m.d /= 2; k++; }
  const double s = (m.d - 1) / (m.d + 1), t = s * s;
  const double p = 1 + t * (1.0 / 3 + t * (1.0 / 5 + t * (1.0 / 7 + t * (1.0 / 9 + t * (1.0 / 11 + t * (1.0 / 13 + t * (1.0 / 15)))))));
  return e_to_the(b * (2 * s * p + k * 0.6931471805599453));
}
/** Sine and cosine of the same angle. */
ONCE double turning(double a, double *cosine) {
  const double k = __builtin_floor(a * (2 / PI) + 0.5), r = a - k * 1.5707963267948966, t = r * r;
  const double s = r * (1 + t * (-1.0 / 6 + t * (1.0 / 120 + t * (-1.0 / 5040 + t * (1.0 / 362880 + t * (-1.0 / 39916800))))));
  const double c = 1 + t * (-0.5 + t * (1.0 / 24 + t * (-1.0 / 720 + t * (1.0 / 40320 + t * (-1.0 / 3628800 + t * (1.0 / 479001600))))));
  const int q = (int)k & 3;
  const double x = q & 1 ? c : s, y = q & 1 ? s : c;
  *cosine = q == 1 || q == 2 ? -y : y;
  return q & 2 ? -x : x;
}
static inline double sine(double a) { double c; return turning(a, &c); }
ONCE double drift(double t, double seed) {
  return (sine(t + seed * 1.7) + sine(t * 1.618 + seed * 2.9 + 1.3) * 0.7 + sine(t * 0.731 + seed * 0.7 + 4.1) * 0.9) / 2.6;
}

static inline Q qmul(Q a, Q b) {
  return (Q){ a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
              a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z };
}
/** Yaw to the side, pitch up, roll to the shoulder, in that order. */
ONCE Q qturn(double yaw, double pitch, double roll) {
  Q y = { 0, 0, 0, 1 }, p = y, r = y;
  y.y = turning(yaw / 2, &y.w);
  p.x = turning(-pitch / 2, &p.w);
  r.z = turning(-roll / 2, &r.w);
  return qmul(y, qmul(p, r));
}
/** A turn of so many radians about a way as long as one (`qaxis`). */
static inline Q about(V axis, double angle) {
  double c;
  const double s = turning(angle / 2, &c);
  return (Q){ axis.x * s, axis.y * s, axis.z * s, c };
}
ONCE V qrot(Q q, V p) {
  const double tx = 2 * (q.y * p.z - q.z * p.y), ty = 2 * (q.z * p.x - q.x * p.z), tz = 2 * (q.x * p.y - q.y * p.x);
  return v(p.x + q.w * tx + q.y * tz - q.z * ty, p.y + q.w * ty + q.z * tx - q.x * tz, p.z + q.w * tz + q.x * ty - q.y * tx);
}

// ------------------------------------------------------------ what JavaScript writes, and in this order (../rig.js, `inC`)
/** What of a build is only numbers, so that any two can be mixed (`numbersOf`): first what goes with his body, then with his arms, then with his head. */
typedef struct {
  double height, wide, facets, depth, belly, belly_at, line[SEGMENTS + 1][2], few[ARCS + 1][3];
  V seat, top;
  double open, hull[5], long_, dome[4], full, tube, broad, fit[4], meets[5][2], hover, size, rim, lights[LAMPS][5];
  struct { V shoulder, over, points[2]; double upper, fore, thick[5], hand, side, deep, rest[ARM][7]; } arms;
  struct { V half; double eye_size, eye_apart, eye_y, eye_wide, eye_high, lights[HEAD_LAMPS][5]; } head;
} Form;
/** And what is not mixed: how two colours lie on him, and what grows on his head. */
typedef struct {
  double pattern, turned, foot;
  struct {
    double is, kind, on, long_, wide, flat, loose, flicker, low, moody; // is: whether there is one. on: the one on whose end it stands, or -1
    V at, to, bend, light, was; // was: the colour that his head has there when nothing is the matter
    double near[HEAD_LAMPS];    // and how much each of the lights in his head shines there
  } crown[CROWN];
} Look;
typedef struct { V a[LAMPS + HEAD_LAMPS]; } Tints; // the lights in his body, and those in his head
/** How he stands (`stance` in ../rig.js). */
typedef struct {
  double time, size, turn, tilt, pitch, squash, breath, twist, sway, bend_x, bend_z, wide, only, bare, sunk;
  V at, belly;
  V head_at;
  double yaw, nod, roll, head_squash;
  double cheek, gaze_x, gaze_y, glow, eye_y, there;
  struct { double open, upper, lower, slant, w, h, bend, square; } eye[2];
  struct { V at, aim, palm, elbow, whip, to; double lift, reach, rest, head, tied, free, grown, digits[2][4]; } arm[2];
  double heart, light, aura, night, crown, thin;
  V slosh;
  double flop[4];
  double skin, swell, edge, seed, ragged, whole, falls; // how far he has turned into somebody else, or into a feeling; and whether that runs down from his crown
  double rim, feet, sides, sharp, fade, shine;   // how he ends (look.js)
  double warm, ground, golden, called, call[4], hearth[4];
  double rings, touches, kin; // how many of them there are
  struct { V from; double front, high, wide, light; } ring[RINGS];
  double pool[RINGS][4], touch[TOUCH][4], near[KIN][12];
  double vp[16];
  V eye_at;
  double f, screen[2];
} Stance;
/** What others want to know of him (`out`). */
typedef struct {
  V head;
  Q head_turn;
  V heart;
  struct { V wrist, middle, aim, palm; double r; } hand[2];
  V shoulder[2];
  Q root;
  double fit;
  V half;
  double melt[4];
  V place;
} Out;
/** Where his head is against where it sits, and what that does to the skin round it (`nestle`). */
typedef struct { int on; double gone, reach, thin, hold, in, rim, tilt, fold, low, fit[4]; V go, base, axis, egg[3]; } Nest;

typedef struct {
  Form a, b;         // who he is, and who he is turning into
  Look look_a, look_b;
  double becoming;   // whether he is
  double plain;      // his own face is where the hands of a pose are counted from: he is Cairn
  Stance s;
  Tints tint[4];     // his light, that of who he is turning into, and the second colours of both
  Out out;
  float numbers[NUMBERS];
  // From here on it is nobody's but ours.
  Form now;
  Nest nest;
  double from[2][SEGMENTS], way[2][SEGMENTS], less[SEGMENTS]; // his outline in pieces, for `off`
  double slim, bow, bow_x, bow_z;                             // what `soft` needs for every place, worked out once
  Q q;
} Soul;
/** What is the same for everybody. */
static struct {
  Form cairn;
  double gap, soft, flow, usual_sides;
  V rest;
  double easy[2][4];
  // Of his mitten (geometry.js).
  double far[4], bent[4], web, free, sleeve;
  V thumb;
  double thumb_long[2], thumb_out;
} all;
static Soul soul[SOULS];

// Where each of them stands in the row of numbers for the card. The names go out to JavaScript, which says where that is.
#define SLOTS(X) \
  X(VP) X(Eye) X(Root) X(Soft) X(Bend) X(Belly) X(Cut) X(Form) X(Line) X(Front) X(Head) X(HeadBall) X(Half) X(Top) X(Go) X(In) X(Axis) X(Egg) X(Hood) X(Dome) X(DomeB) X(Fit) X(Rim) \
  X(Face) X(Gaze) X(LidL) X(LidR) X(FormL) X(FormR) X(Heart) X(Look) X(Mist) X(Skin) X(Turn) X(TurnB) X(Chest) X(BellyBall) X(Screen) X(Lamp) X(Tint) X(TintB) \
  X(HLamp) X(HTint) X(HTintB) X(Pat) X(Dims) X(Foot) X(Two) X(TwoB) X(HTwo) X(HTwoB) X(Crown) X(Arm) X(ArmX) X(BackL) X(BackR) X(HandL) X(HandR) \
  X(Digit) X(Cap) X(Melt) X(Touch) X(Ring) X(RingB) X(Pool) X(Kin) X(Warm) X(KinA) X(KinB) X(KinC)
#define AS_ENUM(name) u##name,
#define AS_TEXT(name) "u" #name " "
enum { SLOTS(AS_ENUM) MANY };
static int slot[MANY];

EXPORT("names") const char *names(void) { return SLOTS(AS_TEXT); }
EXPORT("slots") int *slots(void) { return slot; }
EXPORT("all") void *all_(void) { return &all; }
EXPORT("soul") Soul *soul_(int i) { return &soul[i]; }
/** Where each part of a Soul begins, in bytes, how many of them there is room for, and how large `all` is: so JavaScript can see whether both mean the same. */
EXPORT("part") int part(int i) {
  static const int from[] = {
    __builtin_offsetof(Soul, a), __builtin_offsetof(Soul, b), __builtin_offsetof(Soul, look_a), __builtin_offsetof(Soul, look_b), __builtin_offsetof(Soul, becoming),
    __builtin_offsetof(Soul, s), __builtin_offsetof(Soul, tint), __builtin_offsetof(Soul, out), __builtin_offsetof(Soul, numbers),
    SOULS, NUMBERS, sizeof all,
  };
  return from[i];
}

// ------------------------------------------------------------ the numbers for the card
ONCE void put(Soul *o, int name, int i, double a, double b, double c, double d) {
  float *u = o->numbers + slot[name] + i * 4;
  u[0] = a; u[1] = b; u[2] = c; u[3] = d;
}
ONCE void put3(Soul *o, int name, int i, V a, double d) { put(o, name, i, a.x, a.y, a.z, d); }
ONCE void put4(Soul *o, int name, int i, const double *a) { put(o, name, i, a[0], a[1], a[2], a[3]); }
/** Column-major 4 by 4 from a turn, a place and a scale. */
ONCE void put_matrix(Soul *o, int name, Q q, V p, V s) {
  const double x = q.x, y = q.y, z = q.z, w = q.w;
  put(o, name, 0, (1 - 2 * (y * y + z * z)) * s.x, 2 * (x * y + w * z) * s.x, 2 * (x * z - w * y) * s.x, 0);
  put(o, name, 1, 2 * (x * y - w * z) * s.y, (1 - 2 * (x * x + z * z)) * s.y, 2 * (y * z + w * x) * s.y, 0);
  put(o, name, 2, 2 * (x * z + w * y) * s.z, 2 * (y * z - w * x) * s.z, (1 - 2 * (x * x + y * y)) * s.z, 0);
  put3(o, name, 3, p, 1);
}

// ------------------------------------------------------------ his body
/** The larger of two, and nowhere a corner: `w` is how far off the one begins to give way to the other. */
static inline double more(double a, double b, double w) {
  const double h = most(w - size_of(a - b), 0) / w;
  return most(a, b) + h * h * w * 0.25;
}
static inline double low_(double h) { return smooth(-0.02, 0.3, h) * (1 - smooth(0.42, 0.95, h)); }
/** The same give as in the shader (BODY in shaders.js), for what has to stand on him. */
ONCE V soft(const Soul *o, V p) {
  const Stance *s = &o->s;
  const double height = o->now.height, h = p.y / height, chest = e_to_the(-sq((h - 0.7) / 0.27)), low = low_(h);
  const double spread = (1 + (o->slim - 1) * mix(1.4, 0.62, clamp(h))) * (1 + s->breath * chest);
  double x = p.x * spread, z = p.z * spread, y = p.y * s->squash + s->breath * 0.3 * height * smooth(0.3, 1, h);
  const double front = 0.62 + 0.38 * smooth(-0.6, 0.9, z);
  x += s->belly.x * low * front;
  y += s->belly.y * low * front;
  z += s->belly.z * low * front;
  x *= 1 + s->wide * low;
  z *= 1 + s->wide * low;
  double c;
  if (s->sway != 0) x += s->sway * turning(clamp(h) * PI * 1.5, &c) * (1 - 0.35 * h);
  if (s->twist != 0) {
    const double n = turning(s->twist * h * h, &c), tx = c * x + n * z;
    z = -n * x + c * z;
    x = tx;
  }
  if (o->bow > 1e-4) {
    const double a = o->bow * most(h, 0), q = x * o->bow_x + z * o->bow_z, si = turning(a, &c);
    const double out = (a > 1e-3 ? (1 - c) / a : a / 2) * y + q * c;
    y = (a > 1e-3 ? si / a : 1) * y - q * si;
    x += o->bow_x * (out - q);
    z += o->bow_z * (out - q);
  }
  return v(x, y, z);
}
/** From his own space, as bent and leaning as he is now, to the stage. */
ONCE V onto(const Soul *o, V p) { return add(mul(qrot(o->q, p), o->s.size), o->s.at); }

/** How far out of the middle of an egg a place is: 1 is on it. */
static inline double egg(double x, double y, double z, double square) {
  const double a = x * x, b = y * y, c = z * z, round = root(a + b + c);
  return round + (root(root(a * a + b * b + c * c)) - round) * square;
}
/** How his skin goes along with his head: first at rest, `m` is how far from the top of him that is, ... */
ONCE V nested(const Soul *o, V p, double *m) {
  const Form *N = &o->now;
  *m = len(sub(p, N->top));
  const double far = N->dome[0], wide = N->dome[1], high = N->dome[2], fall = N->dome[3];
  if (o->nest.gone <= 0 || *m >= far) return p;
  const double s = *m / far, k = o->nest.gone * (1 - smooth(0.6, 1, s));
  const double to = mix(1, (wide * s * (1 + N->full * (1 - s * s))) / most(root(p.x * p.x + p.z * p.z), 1e-4), k);
  return v(p.x * to, mix(p.y, high - fall * s * s, k), p.z * to);
}
/** ... and then when he has given way (soft). */
ONCE V seated(const Soul *o, double m, V p) {
  const Nest *n = &o->nest;
  const Form *N = &o->now;
  if (n->hold <= 0 && m >= n->reach) return p;
  V d = sub(p, n->base);
  if (m < n->reach) {
    const double t = clamp((m - N->open) / (n->reach - N->open)), e = 1 - t;
    d = mad(d, n->go, e * e * e * (1 + 3 * t * N->tube));
    d = mad(d, mad(d, n->axis, -dot(d, n->axis)), -n->thin * e * e);
  }
  if (n->hold > 0) {
    const double sq_ = N->hull[4], *f = n->fit, y = dot(d, n->egg[1]);
    const V q = v(dot(d, n->egg[0]), y < 0 ? y * n->low : y, dot(d, n->egg[2]));
    const double l = most(egg(q.x, q.y, q.z, sq_), 1e-3);
    if (l < 5) {
      const double c = q.y / l, rim = n->rim - (n->tilt * q.z) / l, from = least(rim, 0), under = c < from ? smooth(-0.8, 0.1, m - N->broad) : 1;
      const double at = most(most(c, from), -0.8), fits = f[0] + at * (f[1] + at * (f[2] + at * f[3])), soft_ = n->fold * (1 - 0.85 * smooth(-0.6, 0.4, c));
      V to = d;
      if (under > 0) {
        const double deep = rim - c * most(l, 1), x = smooth(0, 0.7, deep), lies = fits + 0.035 * x;
        const double k = soft_ * x * (1 - smooth(0.5, 3.2, deep)) + 1e-3, over = most(k - size_of(l - lies), 0);
        const double out = mix(most(l, lies) + (over * over) / (4 * k), least(l, 0.8), smooth(0, 0.22, c - rim) * (1 - smooth(1, 1.1, l)));
        to = mul(d, mix(1, out / l, under * (1 - smooth(0.86, 0.97, -c))));
      }
      if (under < 1) {
        const double deep = rim - q.y, x = smooth(0, 0.7, deep), g = from * from, lies = fits * mix(root(1 - g), root(root(1 - g * g)), sq_) + 0.035 * x;
        const double r = most(egg(q.x, 0, q.z, sq_), 1e-3), k = soft_ * x * (1 - smooth(0.5, 3.2, deep)) + 1e-3, over = most(k - size_of(r - lies), 0);
        const double wide = (most(r, lies) + (over * over) / (4 * k)) / r - 1;
        to = mad(to, mad(d, n->egg[1], -y / dot(n->egg[1], n->egg[1])), wide * (1 - under));
      }
      d = add(mul(d, 1 - n->hold), mul(to, n->hold));
    }
  }
  return add(n->base, d);
}
ONCE void nestle(Soul *o, V seat, V axis, V base, double hs, Q turn) {
  Nest *n = &o->nest;
  const Form *N = &o->now;
  const double hh = N->head.half.y, *hull = N->hull;
  n->reach = N->open + 0.35 * N->height;
  n->axis = axis;
  n->base = base;
  const V off = sub(sub(base, seat), mul(axis, hh * hs));
  const double up = dot(off, axis);
  const V aside = mad(off, axis, -up);
  const double in = smooth(0.35, 1.3, -up / hh), wide_ = 1 - in;
  const double near = (1 - smooth(1.12, 1.6, root(sq(most(up, 0)) + dot(aside, aside) * wide_ * wide_) / hh)) * (1 - smooth(0, 0.4, o->s.only));
  n->on = near > 0;
  if (!n->on) {
    put3(o, uTop, 0, N->top, 0);
    put(o, uIn, 0, 0, 0, 0, 0);
    put(o, uDomeB, 0, 0, 0, 0, N->tube);
    put(o, uHood, 0, 0, 0, 0, 0);
    return;
  }
  const double down = most(0, -up) * near, x = N->long_ > 0 ? down / N->long_ : 0;
  n->gone = x / power(1 + x * x * x * x * x * x, 1.0 / 6) * smooth(0.02, 0.16, N->long_); // (`goes`)
  const double left = down - n->gone * N->long_;
  const double gives = 0.08 * (1 - e_to_the(-left / 0.08)) * (1 - smooth(0.4, 1.3, left / hh));
  const double far = len(aside) / (0.75 * hull[0]);
  n->go = add(mul(axis, up > 0 ? up * near : -gives), mul(aside, near * wide_ / power(1 + far * far * far, 1.0 / 3)));
  n->thin = up > 0 ? near * 0.5 * (1 - 1 / root(1 + (3 * up) / (n->reach - N->open))) : 0;
  n->hold = near * smooth(0, 0.12 * hh, left - gives);
  n->in = near * smooth(0, 0.3 * hh, left - gives);
  const double ends = smooth(0.12 * hh, 0.3 * hh, left - gives);
  double m;
  const V top = nested(o, N->top, &m);
  const double lies = dot(sub(add(soft(o, top), n->go), base), axis) / (hull[1] * hs);
  // (`rimOf`)
  const double high = between((lies - -0.6) / 0.4, 0, 3.999);
  const int i = (int)high;
  const double part = high - i, t_ = clamp((lies + 0.35) / 1.3), t = t_ * t_ * t_, at = mix(N->meets[i][0], N->meets[i + 1][0], part), stands = (1.02 - at) * t;
  n->rim = at + stands + 5 * most(0, lies - 0.95);
  n->tilt = mix(N->meets[i][1], N->meets[i + 1][1], part) * (1 - t);
  n->fold = 0.6 * smooth(0, 0.5, stands);
  n->egg[0] = qrot(turn, v(root(hs) / hull[0], 0, 0));
  n->egg[1] = qrot(turn, v(0, 1 / (hull[1] * hs), 0));
  n->egg[2] = qrot(turn, v(0, 0, root(hs) / hull[3]));
  n->low = hull[1] / hull[2];
  for (int k = 0; k < 4; k++) n->fit[k] = N->fit[k] - (k ? 0 : 0.04 * (1 - ends));
  put3(o, uTop, 0, N->top, n->reach);
  put3(o, uGo, 0, n->go, n->thin);
  put3(o, uIn, 0, n->base, n->hold);
  put3(o, uAxis, 0, axis, hull[4]);
  put3(o, uEgg, 0, n->egg[0], N->broad);
  put3(o, uEgg, 1, n->egg[1], n->fold);
  put3(o, uEgg, 2, n->egg[2], n->low);
  put(o, uHood, 0, n->rim, n->tilt, near * ends, 0);
  const double *f = N->fit, c = between(n->rim, -1, 1);
  put(o, uRim, 0, n->rim * (f[0] + c * (f[1] + c * (f[2] + c * f[3]))), (n->tilt * N->head.half.z) / hull[3], hh / hull[1], hh / hull[2]);
  put4(o, uFit, 0, n->fit);
  put4(o, uDome, 0, N->dome);
  put(o, uDomeB, 0, N->full, n->gone, N->open, N->tube);
}
/** Where a place on his skin is now, his head and all. */
ONCE V on_skin(const Soul *o, V p) {
  if (!o->nest.on) return soft(o, p);
  double m;
  const V q = nested(o, p, &m);
  return seated(o, m, soft(o, q));
}

// ------------------------------------------------------------ his arms
/** His outline in pieces: where each begins, which way it goes, and one through how long it is squared. */
static void pieces(Soul *o) {
  for (int i = 0; i < SEGMENTS; i++) {
    const double *a = o->now.line[i], *b = o->now.line[i + 1];
    o->from[0][i] = a[0];
    o->from[1][i] = a[1];
    o->way[0][i] = b[0] - a[0];
    o->way[1][i] = b[1] - a[1];
    o->less[i] = 1 / most(sq(b[0] - a[0]) + sq(b[1] - a[1]), 1e-9);
  }
}
static inline double bulge(const Form *N, double y) { return N->belly * e_to_the(-sq((y - N->belly_at) / 0.5)); }
/** How far a place in his own space at rest is off his skin, and which way out is. all: deep in him all of his skin has a say in that. */
ONCE double off(const Soul *o, V p, V *n, int all) {
  const Form *N = &o->now;
  const double f = N->facets, zz = (p.z - (p.z > 0 ? bulge(N, p.y) : 0)) / N->depth;
  const int round = size_of(f - 2) < 0.01;
  const double r = most(round ? root(p.x * p.x + zz * zz) : power(power(size_of(p.x), f) + power(size_of(zz), f), 1 / f), 1e-4);
  // Two pieces of his outline at a time, and which of all of them is the nearest: the first, when two are as near.
  const v128_t R = wasm_f64x2_splat(r), Y = wasm_f64x2_splat(p.y), none = wasm_f64x2_splat(0), one = wasm_f64x2_splat(1), two = wasm_f64x2_splat(2);
  v128_t near = wasm_f64x2_splat(1e9), who = none, i_ = wasm_f64x2_make(0, 1), sx_ = none, sy_ = none;
  const v128_t some = wasm_f64x2_splat(5e-3);
  for (int i = 0; i < SEGMENTS; i += 2) {
    const v128_t ex = wasm_v128_load(&o->way[0][i]), ey = wasm_v128_load(&o->way[1][i]);
    const v128_t wx = wasm_f64x2_sub(R, wasm_v128_load(&o->from[0][i])), wy = wasm_f64x2_sub(Y, wasm_v128_load(&o->from[1][i]));
    const v128_t k = wasm_f64x2_pmax(none, wasm_f64x2_pmin(one, wasm_f64x2_mul(wasm_f64x2_add(wasm_f64x2_mul(wx, ex), wasm_f64x2_mul(wy, ey)), wasm_v128_load(&o->less[i]))));
    const v128_t x = wasm_f64x2_sub(wx, wasm_f64x2_mul(ex, k)), y = wasm_f64x2_sub(wy, wasm_f64x2_mul(ey, k)), far = wasm_f64x2_add(wasm_f64x2_mul(x, x), wasm_f64x2_mul(y, y));
    if (all) {
      const v128_t f_ = wasm_f64x2_add(far, some), w = wasm_f64x2_div(one, wasm_f64x2_mul(f_, f_));
      sx_ = wasm_f64x2_add(sx_, wasm_f64x2_mul(w, x));
      sy_ = wasm_f64x2_add(sy_, wasm_f64x2_mul(w, y));
    }
    const v128_t nearer = wasm_f64x2_lt(far, near);
    near = wasm_v128_bitselect(far, near, nearer);
    who = wasm_v128_bitselect(i_, who, nearer);
    i_ = wasm_f64x2_add(i_, two);
  }
  const double n0 = wasm_f64x2_extract_lane(near, 0), n1 = wasm_f64x2_extract_lane(near, 1), w0 = wasm_f64x2_extract_lane(who, 0), w1 = wasm_f64x2_extract_lane(who, 1);
  const int second = n1 < n0 || (n1 == n0 && w1 < w0), at = second ? w1 : w0;
  const double best = second ? n1 : n0;
  const double ex = o->way[0][at], ey = o->way[1][at], wx = r - o->from[0][at], wy = p.y - o->from[1][at], h = clamp((wx * ex + wy * ey) * o->less[at]);
  const double l = root(best), sign = ex * wy - ey * wx > 0 ? -1 : 1, k = sign / most(l, 1e-6);
  double nx = p.x / r, nz = zz / r;
  if (!round) {
    nx = __builtin_copysign(power(size_of(nx), f - 1), nx);
    nz = __builtin_copysign(power(size_of(nz), f - 1), nz);
  }
  double ox = (wx - ex * h) * k, oy = (wy - ey * h) * k;
  const double deep = all && sign < 0 ? smooth(0, 0.08, l) : 0;
  if (deep > 0) {
    const double sx = wasm_f64x2_extract_lane(sx_, 0) + wasm_f64x2_extract_lane(sx_, 1), sy = wasm_f64x2_extract_lane(sy_, 0) + wasm_f64x2_extract_lane(sy_, 1);
    const double s = sign * deep / most(root(sx * sx + sy * sy), 1e-9);
    ox = ox * (1 - deep) + sx * s;
    oy = oy * (1 - deep) + sy * s;
  }
  *n = unit(v(nx * ox, oy, (nz * ox) / N->depth));
  return l * sign;
}
/** Half his width at a height, whoever's measures these are. */
ONCE double girth_at(const Form *N, double y) {
  double r = 0;
  for (int i = 0; i < SEGMENTS; i++) {
    const double *a = N->line[i], *b = N->line[i + 1];
    if ((y - a[1]) * (y - b[1]) <= 0) r = most(r, mix(a[0], b[0], clamp((y - a[1]) / (b[1] != a[1] ? b[1] - a[1] : 1e-6))));
  }
  return r;
}
/** Where a hand of Cairn's at `p` is on him, counted from his shoulder alone. */
static inline V straight(const Soul *o, V p, double fit) { return add(o->now.arms.shoulder, mul(sub(p, all.cairn.arms.shoulder), fit)); }
/** And counted from his skin, when it is near that (`onto_`). */
ONCE V fitted(const Soul *o, V p, double fit) {
  const Form *N = &o->now, *C = &all.cairn;
  const V far = straight(o, p, fit);
  const double at = (p.z - (p.z > 0 ? bulge(C, p.y) : 0)) / C->depth, l = most(root(p.x * p.x + at * at), 1e-4), free = l - girth_at(C, p.y);
  // While he turns into somebody else his shoulders are later than his body (`mixed`): there may be no body then where they still are.
  const double apart = o->becoming != 0 ? smooth(0.1, 2.3, o->s.skin) - smooth(1.2, 2.9, o->s.skin) : 0;
  const double close = (1 - smooth(0.25, 0.8, free)) * (1 - smooth(1.5, 1.9, p.y)) * (1 - smooth(0, 0.3, apart));
  if (close <= 0) return far;
  const double r = most(girth_at(N, far.y) + free * fit, 0);
  return lerp3(far, v(p.x / l * r, far.y, at / l * r * N->depth + (p.z > 0 ? bulge(N, far.y) : 0)), close);
}
/** That place, but at least `least` off his skin. */
ONCE V away(const Soul *o, V p, double least_) {
  V n;
  const double push = more(least_ - off(o, p, &n, 1), 0, 0.12);
  return push > 0 ? mad(p, n, push) : p;
}
#define BENT 0.8
#define FULL 0.985
/** Shoulder, elbow, wrist: how far each part turns to reach, and how much he stretches for it. */
ONCE V reach(const Soul *o, V from, V to, V pole, double long_, double stretch, V *elbow, double *stretched) {
  const double a = o->now.arms.upper * long_, b = o->now.arms.fore * long_;
  const V way = sub(to, from);
  const double d = most(len(way), 1e-5), far = d / (a + b);
  const double straight = far < BENT ? far : BENT + (FULL - BENT) * (1 - e_to_the((BENT - far) / (FULL - BENT)));
  const double k = -more(-far / straight, -stretch, 0.12), A = a * k, B = b * k;
  const double D = more(least(d, straight * (A + B)), size_of(A - B) + 0.02, 0.04);
  const V dir = mul(way, 1 / d);
  const double x = (D * D + A * A - B * B) / (2 * D), y = root(most(A * A - x * x, 0));
  const V down = { 0.3, -1, -0.3 }, flat = sub(pole, mul(dir, dot(pole, dir)));
  const V side = unit(mad(flat, sub(down, mul(dir, dot(down, dir))), 0.3 * (1 - smooth(0.1, 0.6, len(flat)))));
  *elbow = add(mad(from, dir, x), mul(side, y));
  *stretched = k;
  return mad(from, dir, D);
}
enum { CHECKS = 8, PACES = 20 };
static inline V curve(V a, V b, V c, V d, double t) {
  const double w = 1 - t;
  return add(add(mul(a, w * w * w), mul(b, 3 * w * w * t)), add(mul(c, 3 * w * t * t), mul(d, t * t * t)));
}
/** The line of a whole arm: one curve from his shoulder to his wrist, in ARM places at even distances. It lies on him, and never in him. */
ONCE void sweep(const Soul *o, V a, V b, V c, V d, V *line) {
  const double *T = o->now.arms.thick;
  double need_[CHECKS];
  for (int i = 1; i < CHECKS; i++) { const double t = (double)i / CHECKS; need_[i] = mix(o->now.arms.deep, along(T, t) * 0.8, smooth(0, 0.45, t)); }
  for (int round = 0; round < 3; round++) {
    double bb = 0.02, bc = 0, cc = 0.02;
    V p = { 0, 0, 0 }, q = p;
    for (int i = 1; i < CHECKS; i++) {
      const double t = (double)i / CHECKS, w_ = 1 - t, kb = 3 * w_ * w_ * t, kc = 3 * w_ * t * t;
      V n;
      const double need = need_[i] - off(o, curve(a, b, c, d, t), &n, 1);
      if (need <= 0) continue;
      const double w = need / (need + 0.04);
      bb += w * kb * kb;
      bc += w * kb * kc;
      cc += w * kc * kc;
      p = mad(p, n, w * kb * need);
      q = mad(q, n, w * kc * need);
    }
    const double k = 1 / (bb * cc - bc * bc);
    b = mad(b, sub(mul(p, cc), mul(q, bc)), k);
    c = mad(c, sub(mul(q, bb), mul(p, bc)), k);
  }
  double paces[PACES + 1];
  paces[0] = 0;
  V last = a;
  for (int i = 1; i <= PACES; i++) {
    const V p = curve(a, b, c, d, (double)i / PACES);
    paces[i] = paces[i - 1] + len(sub(p, last));
    last = p;
  }
  for (int i = 0, n = 0; i < ARM; i++) {
    const double far = (paces[PACES] * i) / (ARM - 1);
    while (n < PACES - 1 && paces[n + 1] < far) n++;
    line[i] = curve(a, b, c, d, (n + clamp((far - paces[n]) / most(paces[n + 1] - paces[n], 1e-9))) / PACES);
  }
}

// ------------------------------------------------------------ his hand (`joints` in geometry.js)
typedef struct { double tip[2], way[2], long_; V thumb[3]; } Mitt;
/** A mitt bends, but it never folds. */
static inline double bends(double a) { return a / root(1 + sq(a / 1.5)); }
static V thumb_way(double a, double c) {
  double ca, cc, cl;
  const double sa = turning(a, &ca), sc = turning(c, &cc);
  turning(c * 0.35, &cl);
  return unit(v(sa * cc, ca * cl, sc * 0.9 + 0.12));
}
ONCE void joints(const double pose[2][4], Mitt *to) {
  const double curl = pose[0][0], end = pose[0][1], grown = pose[0][2], side = pose[1][0], fold = pose[1][1], tip = pose[1][2], long_ = pose[1][3];
  double y = all.far[0], z = 0, whole = all.far[0], c;
  for (int i = 1; i < 4; i++) {
    const double s = turning(bends(all.bent[i] * curl + most(0, all.bent[i] * 2 - 1) * end), &c), l = all.far[i] * grown;
    y += c * l;
    z += s * l;
    whole += l;
  }
  to->tip[0] = y;
  to->tip[1] = z;
  to->way[1] = turning(bends(curl + end), &to->way[0]);
  to->long_ = whole;
  const double a = all.thumb_out * mix(0.55, 1, long_) + side;
  const V from = v(all.thumb.x * mix(0.5, 1, smooth(0.45, 0.72, long_)), all.thumb.y, all.thumb.z);
  to->thumb[0] = from;
  to->thumb[1] = mad(from, thumb_way(a, fold), all.thumb_long[0] * long_);
  to->thumb[2] = mad(to->thumb[1], thumb_way(a * 0.8, fold + tip), all.thumb_long[1] * long_);
}

// ------------------------------------------------------------ all of him
/** How far round his body, his arms and his head have come in turning into someone else: 0 to 1 each. */
static void mixed(Soul *o, double edge) {
  const double *a = (double *)&o->a, *b = (double *)&o->b;
  double *now = (double *)&o->now;
  const double k[3] = { smooth(0.1, 2.3, edge), smooth(1.2, 2.9, edge), smooth(1.0, 2.5, edge) };
  const int end[3] = { __builtin_offsetof(Form, arms) / 8, __builtin_offsetof(Form, head) / 8, sizeof(Form) / 8 };
  for (int part = 0, i = 0; part < 3; part++) for (; i < end[part]; i++) now[i] = mix(a[i], b[i], k[part]);
  pieces(o);
}
/** What grows on his head has its own light. A feeling turns it as it turns his head. */
ONCE V tint_of(const Soul *o, const Look *look, int i, int whose) {
  const V own = look->crown[i].light, was = look->crown[i].was;
  const double moody = look->crown[i].moody;
  if (moody == 0) return own;
  V a = { 0, 0, 0 }, b = a;
  for (int k = 0; k < HEAD_LAMPS; k++) {
    a = mad(a, o->tint[0].a[LAMPS + k], look->crown[i].near[k]);
    b = mad(b, o->tint[1].a[LAMPS + k], look->crown[i].near[k]);
  }
  const V is = lerp3(a, b, whose < 0 ? smooth(-0.13, 0.13, o->s.skin - mix(2.1, 0.25, o->s.falls)) : whose);
  return v(clamp(own.x * mix(1, least(is.x / most(was.x, 0.02), 2.5), moody)), clamp(own.y * mix(1, least(is.y / most(was.y, 0.02), 2.5), moody)),
           clamp(own.z * mix(1, least(is.z / most(was.z, 0.02), 2.5), moody)));
}
ONCE void crowned(Soul *o, const Look *look, double up, int whose) {
  const Stance *s = &o->s;
  const V half = o->now.head.half;
  V tip[CROWN];
  for (int i = 0; i < CROWN; i++) {
    const typeof(look->crown[0]) *c = &look->crown[i];
    if (c->is == 0 || up <= 0.01) {
      put(o, uCrown, i * 4, 0, 1, 0, -1);
      continue;
    }
    const double long_ = c->long_ * up * (1 + (c->flicker != 0 ? 0.5 * c->flicker * drift(s->time * 7, i * 3) : 0));
    // Which way it stands now, and how it is bent (`swung`).
    const double much = 1.7 * c->long_ * c->loose, *flop = s->flop;
    V way = unit(c->to), bend = c->bend;
    V pull = { (flop[0] + way.z * flop[3]) * much, flop[1] * much, (flop[2] - way.x * flop[3]) * much };
    if (c->flicker != 0) {
      pull.x += c->flicker * drift(s->time * 5.1, i * 5 + 1);
      pull.z += c->flicker * 0.6 * drift(s->time * 4.3, i * 5 + 3);
    }
    const V end = add(way, bend), w = cross(unit(end), pull);
    const double l = len(w);
    if (l >= 1e-5) {
      const double twice = e_to_the(l * (2 / 1.3)), far = 1.3 * (twice - 1) / (twice + 1);
      const V round = mul(w, 1 / l);
      way = qrot(about(round, far * 0.3), way);
      bend = sub(qrot(about(round, far), end), way);
    }
    const int on = c->on;
    V root_ = c->at, from = v(c->at.x * half.x, c->at.y * half.y, c->at.z * half.z);
    if (on >= 0) {
      from = tip[on];
      root_ = mad(from, way, -c->low * long_);
      root_ = v(root_.x / half.x, root_.y / half.y, root_.z / half.z);
    }
    tip[i] = add(from, mul(add(way, bend), long_));
    put3(o, uCrown, i * 4, root_, c->kind + (on >= 0 || s->thin > 0.5 ? 4 : 0));
    put3(o, uCrown, i * 4 + 1, way, long_);
    put3(o, uCrown, i * 4 + 2, bend, c->wide * root(up) * (1 - 0.93 * s->thin));
    put3(o, uCrown, i * 4 + 3, tint_of(o, look, i, whose), c->flat);
  }
}

typedef struct { Q facing; V face, rolled; double hh, fit, slit; V head; } Frame; // what both arms want to know
/** A place near his face goes along with it: both in his own space, before his body bends. */
static inline V with_head(const Frame *w, V p) { return add(add(qrot(w->facing, sub(p, w->face)), w->face), w->rolled); }

ONCE void arm(Soul *o, int side, const Frame *w) {
  const Stance *s = &o->s;
  const Form *N = &o->now, *C = &all.cairn;
  const typeof(s->arm[0]) *in = &s->arm[side];
  const double d = side * 2 - 1, fit = w->fit, idle = clamp(in->rest), melt = idle * N->arms.side, only = most(s->only, s->bare);
  o->out.melt[side] = melt;
  o->out.melt[side + 2] = idle * (1 - smooth(0.02, 0.3, only));
#define FLIP(p) ({ V p_ = (p); p_.x *= d; p_; })
#define THERE(p) onto(o, soft(o, FLIP(p)))
  const V skin = FLIP(N->arms.over);
  const V drawn = o->nest.on ? sub(on_skin(o, skin), soft(o, skin)) : v(0, 0, 0);
  const V R0 = N->arms.shoulder, R = v(R0.x, R0.y + in->lift * fit, R0.z);
  // Where his hand is asked to be, in his own measures.
  const double home = 1 - smooth(0, 1.1, len(sub(in->at, all.rest)));
  // Who trails off to one side has one arm lying there otherwise than the other (../hang.js).
  const int lx = side ? 0 : 5, lz = side ? 2 : 6;
  const double *his = N->arms.rest[ARM - 1];
  V near = fitted(o, in->at, fit);
  if (home > 0) near = mad(near, sub(v(his[lx], his[1], his[lz]), fitted(o, all.rest, fit)), home);
  if (in->free > 0) near = lerp3(near, straight(o, in->at, fit), in->free);
  if (in->head > 0) {
    const V half = N->head.half, his_ = C->head.half;
    const V on = v(N->seat.x + (in->at.x - C->seat.x) / his_.x * half.x, N->seat.y + w->hh + (in->at.y - C->seat.y - his_.y) / his_.y * half.y, N->seat.z + (in->at.z - C->seat.z) / his_.z * half.z);
    near = lerp3(near, on, o->plain != 0 && o->becoming == 0 ? 0 : in->head);
    near = lerp3(near, FLIP(with_head(w, FLIP(near))), in->head);
  }
  if (in->tied > 0) near = lerp3(near, in->to, in->tied);
#define TURNED(p) ({ const V t_ = (p); in->head > 0 ? lerp3(t_, FLIP(qrot(w->facing, FLIP(t_))), in->head) : t_; })
  V elbow;
  double k;
  const V wrist = reach(o, R, away(o, near, 0.13 * fit * (1 - idle)), unit(in->elbow), mix(in->reach, 1, idle * (1 - N->arms.side)), mix(1.35, 1.8, smooth(0, 1, in->head)), &elbow, &k);
  const V aim = unit(lerp3(TURNED(in->aim), N->arms.points[!side], idle));
  const double *T = N->arms.thick, slim = 1 / root(k);
  V free[ARM];
  if (idle < 1) {
    const V fore = sub(elbow, wrist), bow = mul(in->whip, fit * (1 - idle));
    const V c1 = add(add(lerp3(R, elbow, 0.85), v(0.05 * fit * (1 - idle), -0.012, 0)), bow);
    const V c2 = add(add(wrist, mul(lerp3(fore, mul(aim, -len(fore)), all.flow), 0.7)), mul(bow, 0.6));
    // When his shoulder goes up his arm still begins deep in him.
    sweep(o, v(R.x, R.y - 0.8 * in->lift * fit, R.z), c1, c2, wrist, free);
  }
  // A closed hand is as wide as the end of its arm, and nearly so is one that points down.
  const double shut = in->digits[0][3], down = (1 - shut) * smooth(0.6, 0.92, -aim.y) * smooth(-0.2, 0.3, -qrot(o->q, FLIP(aim)).y), cuff = 0.172 * N->arms.hand * smooth(0, 1, most(shut, 0.8 * down));
  V line[ARM];
  double thick[ARM];
  for (int i = 0; i < ARM; i++) {
    const double t = (double)i / (ARM - 1), *l = N->arms.rest[i], e = 1 - t;
    const V lies = v(l[lx] + w->slit * l[4], l[1] + in->lift * fit * e * mix(0.2, 1, smooth(0, 0.3, t)), l[lz]);
    const V is = idle < 1 ? lerp3(free[i], lies, idle) : lies;
    line[i] = onto(o, mad(soft(o, FLIP(is)), drawn, e * e * e));
    thick[i] = mix(more(along(T, t) * mix(1, slim, sine(t * PI)), cuff * smooth(0.5, 1, t), 0.03), l[3], idle) * s->size;
    if (only > 0) {
      // While he is drawn up into his head, a place on his arm goes where the skin beside it goes (`drawnUp`).
      const V half = N->head.half, head = w->head;
      const double high = (idle < 1 ? mix(free[i].y, l[1], idle) : l[1]) / N->height, g = smooth(0, 1, only * 2.1 - 1.1 * (1 - clamp(high)));
      const double off_ = (1 - g) * (1 - 0.26 * smooth(0, 0.4, only)) * (1 - clamp(only * 1.6) * (1 - g) * 0.35);
      line[i] = v(mix(head.x, line[i].x, off_), mix(line[i].y, head.y - (half.x + half.y + half.z) / 10 * s->size, g), mix(head.z, line[i].z, off_));
      thick[i] *= mix(1 - smooth(0.1, 0.8, only), 1 - smooth(0.1, 0.58, only), (double)i / (ARM - 1));
    }
  }
  const V S = line[0], W = line[ARM - 1], E = line[6];
  V last = { 0, 0, 0 };
  for (int i = 0; i < ARM; i++) {
    const V g = unit(sub(line[i < ARM - 1 ? i + 1 : ARM - 1], line[i > 0 ? i - 1 : 0]));
    put3(o, uArm, side * ARM + i, line[i], thick[i]);
    // The skin does not twist along the way.
    if (i == 0) last = unit(cross(g, size_of(g.y) > 0.8 ? v(0, 0, 1) : v(0, 1, 0)));
    last = unit(sub(last, mul(g, dot(last, g))));
    put3(o, uArmX, side * ARM + i, last, 0);
  }
  // How his skin lies round this shoulder now, and so the way back to how it lay at rest (`undo`).
  const V by = v(R0.x * d * 1.12, R0.y, R0.z), gave = soft(o, by), c = onto(o, gave), shifted = onto(o, add(gave, drawn));
  const V a_ = mul(sub(onto(o, soft(o, v(by.x + 0.05, by.y, by.z))), c), 20), b_ = mul(sub(onto(o, soft(o, v(by.x, by.y + 0.05, by.z))), c), 20), c_ = mul(sub(onto(o, soft(o, v(by.x, by.y, by.z + 0.05))), c), 20);
  const V x = cross(b_, c_), y = cross(c_, a_), z = cross(a_, b_);
  const double n = 1 / dot(a_, x);
  const int back = side ? uBackR : uBackL;
  put(o, back, 0, x.x * n, y.x * n, z.x * n, 0);
  put(o, back, 1, x.y * n, y.y * n, z.y * n, 0);
  put(o, back, 2, x.z * n, y.z * n, z.z * n, 0);
  put(o, back, 3, by.x - dot(x, shifted) * n, by.y - dot(y, shifted) * n, by.z - dot(z, shifted) * n, 1);
  // Which way his mitt points, and where its palm faces.
  const V at = THERE(wrist), point = unit(sub(THERE(mad(wrist, aim, 0.1)), at));
  const V face = sub(THERE(mad(wrist, unit(TURNED(in->palm)), 0.1)), at), palm = unit(sub(face, mul(point, dot(face, point))));
  const V thumb = mul(cross(point, palm), side ? -1 : 1);
  const double big = most(1e-3, N->arms.hand * in->grown * s->size * mix(1, 0.12, smooth(0.15, 0.95, melt)) * (1 - smooth(0.1, 0.58, only)));
  const int hand = side ? uHandR : uHandL;
  put3(o, hand, 0, mul(thumb, big), 0);
  put3(o, hand, 1, mul(point, big), 0);
  put3(o, hand, 2, mul(palm, big), 0);
  put3(o, hand, 3, W, 1);
  // The end of his arm as the hand sees it: his mitt grows out of that, and goes on where the arm was going.
  const double by_ = most(big, 0.03);
#define IN_HAND(p) ({ const V h_ = (p); v(dot(h_, thumb) / by_, dot(h_, point) / by_, dot(h_, palm) / by_); })
  const double pace = most(len(sub(line[7], line[6])), 1e-4), back_ = between(ARM - 1 - all.sleeve * big / pace, 1, ARM - 1.001);
  const int b0 = (int)back_;
  const double f = back_ - b0;
  const V behind = IN_HAND(sub(lerp3(line[b0], line[b0 + 1], f), W)), came = unit(IN_HAND(sub(line[ARM - 1], line[ARM - 2])));
  const double thick0 = thick[ARM - 1] / by_, thick1 = mix(thick[b0], thick[b0 + 1], f) / by_;
  // A hand that hangs free is a mitt at ease, not a fist.
  // So nearly is one that points down; and from the side of its thumb a mitt is a mitt.
  const double loose = 1 - (1 - down) * (1 - 0.8 * (1 - shut) * smooth(0.6, 0.95, thumb.z)), ease_ = (idle + (1 - idle) * loose) * (1 - N->arms.side);
  double digits[2][4];
  for (int i = 0; i < 2; i++) for (int j = 0; j < 4; j++) digits[i][j] = ease_ > 0 ? mix(in->digits[i][j], all.easy[i][j], ease_) : in->digits[i][j];
  Mitt mitt;
  joints(digits, &mitt);
  // One curve from where the arm ends to the tip. When his wrist is bent it takes the whole of him along a little.
  const V up = { 0, 1, 0 }, taken = mul(sub(unit(add(came, v(0, 1.0001, 0))), up), mitt.long_ * 0.35);
  const V from = mul(came, mitt.long_), to_ = v(0, mitt.way[0] * mitt.long_, mitt.way[1] * mitt.long_), tip = add(v(0, mitt.tip[0], mitt.tip[1]), taken);
  const int g = side * 7;
  put3(o, uDigit, g, from, thick0);
  put3(o, uDigit, g + 1, sub(sub(mul(tip, 3), mul(from, 2)), to_), (thick1 - thick0) / all.sleeve);
  put3(o, uDigit, g + 2, sub(add(from, to_), mul(tip, 2)), digits[0][3]);
  put3(o, uDigit, g + 3, mul(add(behind, mul(came, all.sleeve)), 2 / sq(all.sleeve)), 0);
  put3(o, uDigit, g + 4, mitt.thumb[0], mix(all.web, all.soft, ease_));
  put3(o, uDigit, g + 5, mitt.thumb[1], 1.08 * big / (pace * (ARM - 1)));
  put3(o, uDigit, g + 6, mitt.thumb[2], all.free * (1 - ease_));
  const V middle = add(W, mul(point, 0.115 * big));
  const int e = side * 6;
  put3(o, uCap, e, S, thick[1]);
  put3(o, uCap, e + 1, E, thick[6]);
  put3(o, uCap, e + 2, E, thick[6]);
  put3(o, uCap, e + 3, W, thick[ARM - 1]);
  put3(o, uCap, e + 4, W, thick[ARM - 1]);
  put3(o, uCap, e + 5, add(W, mul(point, 0.17 * big)), 0.14 * big);
  typeof(o->out.hand[0]) *to = &o->out.hand[side];
  to->wrist = W;
  to->middle = middle;
  to->aim = point;
  to->palm = palm;
  to->r = melt > 0.4 || idle > 0.95 ? 0 : 0.13 * big * (1 - melt / 0.4);
  o->out.shoulder[side] = S;
}

/** He is somebody, or is about to be somebody else: his numbers have been written anew. */
EXPORT("formed") void formed(Soul *o) {
  o->now = o->a;
  pieces(o);
}

EXPORT("measure") void measure(Soul *o) {
  const Stance *s = &o->s;
  const Form *N = &o->now, *C = &all.cairn;
  if (o->becoming != 0) mixed(o, s->skin);
  const double height = N->height, hh = N->head.half.y;
  const V half = N->head.half, place = N->seat;
  Frame w;
  w.fit = (N->arms.upper + N->arms.fore) / (C->arms.upper + C->arms.fore);
  w.hh = hh;
  o->slim = 1 / root(most(s->squash, 0.3));
  o->bow = root(s->bend_x * s->bend_x + s->bend_z * s->bend_z);
  if (o->bow > 1e-4) { o->bow_x = s->bend_x / o->bow; o->bow_z = s->bend_z / o->bow; }
  const Q q = o->q = qmul(qturn(s->turn, 0, 0), qturn(0, -s->pitch, s->tilt));
  for (int i = 0; i < 4; i++) put4(o, uVP, i, s->vp + i * 4);
  put3(o, uEye, 0, s->eye_at, s->time);
  put_matrix(o, uRoot, q, s->at, v(s->size, s->size, s->size));
  put(o, uSoft, 0, s->squash, s->breath, s->twist, s->sway);
  put(o, uBend, 0, s->bend_x, s->bend_z, N->arms.thick[0] / C->arms.thick[0], height);
  put3(o, uBelly, 0, s->belly, s->wide);
  put(o, uCut, 0, N->depth, w.fit, N->wide / C->wide, s->only);
  put(o, uForm, 0, o->a.height, o->becoming, s->size, N->facets);
  for (int i = 0; i <= ARCS; i++) {
    const double *a = N->few[i], *b = N->few[i + 1];
    put(o, uLine, i, a[0], a[1], i < ARCS ? 1 / most(root(sq(b[0] - a[0]) + sq(b[1] - a[1])), 1e-5) : 1, a[2]);
  }
  put(o, uFront, 0, N->belly, N->belly_at, 0, 0);

  // His head is a pebble on a boulder: it has no neck to hinge on, it rolls on its seat.
  const V seat = soft(o, place), axis = unit(sub(soft(o, v(place.x, place.y + 0.05, place.z)), seat));
  const Q lean = qturn(0, -angle(axis.z, axis.y), angle(axis.x, axis.y));
  w.facing = qturn(s->yaw, s->nod, s->roll);
  const double hs = s->head_squash;
  const V roll = v(s->roll * hh * 0.85, -size_of(s->roll) * 0.03 - size_of(s->nod) * 0.02, -s->nod * hh * 0.7);
  const V base = add(add(add(seat, mul(axis, hh * hs)), qrot(lean, roll)), s->head_at);
  const V head = onto(o, base);
  const Q turn = qmul(lean, w.facing), head_turn = qmul(q, turn);
  const double wide = 1 / root(hs);
  put_matrix(o, uHead, head_turn, head, v(wide * s->size, hs * s->size, wide * s->size));
  put3(o, uHeadBall, 0, head, (half.x + half.y + half.z) / 3 * s->size);
  put3(o, uHalf, 0, half, 0);
  nestle(o, seat, axis, base, hs, turn);
  w.head = head;
  w.face = v(place.x, place.y + hh, place.z);
  w.rolled = add(roll, s->head_at);
  // What it lies on gives way under it. In him it lies on nothing.
  const double under = half.x * half.x / hh * 0.72 * (o->nest.on ? 1 - o->nest.in : 1);
  const V load = mad(head, qrot(q, axis), (under - hh * hs) * s->size);

  put(o, uFace, 0, s->cheek, s->there, 0, s->eye_y + N->head.eye_y);
  put(o, uGaze, 0, s->gaze_x * 0.3, s->gaze_y * 0.24, s->glow, N->head.eye_apart);
  for (int i = 0; i < 2; i++) {
    const typeof(s->eye[0]) *e = &s->eye[i];
    put(o, i ? uLidR : uLidL, 0, e->open, e->upper, e->lower, e->slant);
    put(o, i ? uFormR : uFormL, 0, e->w * N->head.eye_size * N->head.eye_wide, e->h * N->head.eye_size * N->head.eye_high, e->bend, e->square);
  }
  const V heart = onto(o, soft(o, v(0, height * 0.64, 0.3 * N->wide)));
  put3(o, uHeart, 0, heart, s->heart);
  put(o, uLook, 0, s->light, s->rim, s->aura, s->night);
  put(o, uMist, 0, s->sunk, s->feet * least(1, height / 1.95), 0, N->rim);
  put(o, uSkin, 0, s->sharp, s->fade, s->shine, 0);
  put(o, uTurn, 0, s->skin, s->swell, s->skin + 0.23, s->edge);
  put(o, uTurnB, 0, s->seed, s->ragged, s->whole, s->falls);
  const double girth = N->wide / C->wide;
  put3(o, uChest, 0, onto(o, soft(o, v(0, height * 0.66, 0))), 0.8 * girth * (1 + s->breath * 0.6) * s->size * (1 - s->only));
  put3(o, uBellyBall, 0, onto(o, soft(o, v(0, height * 0.41, 0.02))), 0.9 * girth * s->size * (1 - s->only) / root(s->squash));
  put(o, uScreen, 0, s->screen[0], s->screen[1], s->f, most(1.1, s->screen[1] * 0.0021));

  // The lights inside: they hang in him, and come after when he moves.
  for (int i = 0; i < LAMPS; i++) {
    static const double late[LAMPS] = { 0, 0.37, 0.74, 0.11, 0.48, 0.85 };
    const double *l = N->lights[i];
    const V p = mad(v(l[0], l[1], l[2]), s->slosh, 0.6 + 0.5 * late[i]);
    put3(o, uLamp, i, onto(o, soft(o, p)), l[4]);
    put3(o, uTint, i, o->tint[0].a[i], 0.5 / sq(l[3] * s->size));
    put3(o, uTintB, i, o->tint[1].a[i], 0);
    put(o, uTwo, i, o->tint[2].a[i].x, o->tint[2].a[i].y, o->tint[2].a[i].z, 0);
    put(o, uTwoB, i, o->tint[3].a[i].x, o->tint[3].a[i].y, o->tint[3].a[i].z, 0);
  }
  for (int i = 0; i < HEAD_LAMPS; i++) {
    const double *l = N->head.lights[i];
    put(o, uHLamp, i, l[0], l[1], l[2], l[4]);
    put3(o, uHTint, i, o->tint[0].a[LAMPS + i], 0.5 / sq(l[3]));
    put3(o, uHTintB, i, o->tint[1].a[LAMPS + i], 0);
    put3(o, uHTwo, i, o->tint[2].a[LAMPS + i], 0);
    put3(o, uHTwoB, i, o->tint[3].a[LAMPS + i], 0);
  }
  const int turns = o->becoming != 0;
  const Form *b = turns ? &o->b : &o->a;
  const Look *lb = turns ? &o->look_b : &o->look_a;
  put(o, uPat, 0, o->look_a.pattern, o->look_a.turned, lb->pattern, lb->turned);
  put(o, uDims, 0, 1 / o->a.wide, 1 / o->a.height, 1 / b->wide, 1 / b->height);
  put(o, uFoot, 0, o->look_a.foot, lb->foot, 0, 0);
  // What grows on his head. While he turns into someone else his own goes in, and the other's comes out.
  const double top = mix(1.55, 0.25, s->falls);
  const int over = turns && s->skin > top;
  crowned(o, over ? &o->look_b : &o->look_a, s->crown * (turns ? smooth(0.05, 0.6, size_of(s->skin - top)) : 1), turns ? over : -1);

  o->out.head = head;
  o->out.head_turn = head_turn;
  o->out.heart = heart;
  o->out.root = q;
  o->out.fit = w.fit;
  o->out.half = mul(half, s->size);
  // However small his picture is, the slit is still some pixels wide where it is widest.
  const double fine = s->f * s->screen[1] * s->size / 25.6;
  w.slit = between(2.6 / fine, all.gap, 0.07) * (s->sides / all.usual_sides) - all.gap;
  for (int side = 0; side < 2; side++) arm(o, side, &w);
  put4(o, uMelt, 0, o->out.melt);

  // What presses on him: his own hands first, then whoever else does.
  put3(o, uTouch, 0, load, under * 0.96 * s->size * (1 - s->only));
  for (int i = 0; i < 2; i++) put3(o, uTouch, 1 + i, o->out.hand[i].middle, o->out.hand[i].r);
  for (int i = 3; i < TOUCH; i++) {
    static const double none[4];
    put4(o, uTouch, i, i - 3 < s->touches ? s->touch[i - 3] : none);
  }
  for (int i = 0; i < RINGS; i++) {
    const typeof(s->ring[0]) *r = &s->ring[i];
    if (i < s->rings) {
      put3(o, uRing, i, onto(o, soft(o, r->from)), r->front * s->size);
      put(o, uRingB, i, r->high * s->size, r->wide * s->size, r->light, 0);
    } else {
      put(o, uRing, i, 0, 0, 0, -99);
      put(o, uRingB, i, 0, 1, 0, 0);
    }
    put4(o, uPool, i, i == RINGS - 1 && s->called != 0 ? s->call : s->pool[i]);
  }
  put(o, uKin, 0, least(s->kin, KIN), s->warm, s->ground, s->golden);
  put4(o, uWarm, 0, s->hearth);
  for (int i = 0; i < s->kin && i < KIN; i++) {
    put4(o, uKinA, i, s->near[i]);
    put4(o, uKinB, i, s->near[i] + 4);
    put4(o, uKinC, i, s->near[i] + 8);
  }
}
/** Where a place of his at rest is on the stage now (`out.soft`): afterwards it stands in out.place. */
EXPORT("place") void place(Soul *o, double x, double y, double z) { o->out.place = onto(o, soft(o, v(x, y, z))); }
