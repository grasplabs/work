// What has to be found out about a body once, before he can move: where his head sits on him and where in him there is room for it
// (`seatOf` in ../rig.js), how his arms hang when they do nothing (`hang` in ../hang.js), and his outline in a few arcs
// (`byTheBend` in ../rig.js). Each tries a few thousand places on him, and nobody can come in before that is done.
//
// The same sums in the same order, name for name. Read it there first: why things are done is said there. What is changed there has
// to be changed here; ../../tools/core.test.mjs holds the two against each other for everybody.

#include "small.h"
HANDED_IN("pow") double power(double a, double b);
HANDED_IN("exp") double e_to_the(double x);
HANDED_IN("sin") double sine(double x);
HANDED_IN("cos") double cosine(double x);
HANDED_IN("atan2") double angle(double y, double x);

enum { ROOM = 24, BALLS = 32, SEGMENTS = 40, ARM = 14, ARCS = 9 };
typedef struct { double x, y; } P; // a place seen from the front, or half his width and a height

// ------------------------------------------------------------ what JavaScript writes, and in this order (`foundOut` in ../rig-core.js)
static struct {
  struct {
    double many; P line[ROOM]; // his silhouette, from below to the top
    double depth, facets, belly, belly_at, melt;
    struct { double n, much, from, to, turn; } lobes; // n is 0: he has none
    struct { double is, x, z, power; } sweep;
    double balls, ball[BALLS][4];
  } body;
  struct {
    double w, h, d, top, bottom, side, taper, cheeks, point, pinch, flat, lean_x, lean_z, melt;
    double balls, ball[BALLS][4];
  } head;
  V seat, shoulder;
  double low, front, thick[5], hand, gap;
} him;
/** And what it reads. */
static struct {
  P line[SEGMENTS + 1];
  double few[ARCS + 1][3];
  V top;
  double open, hull[5], long_, dome[4], full, tube, hollow, broad, fit[4], meets[5][2];
  double deep;
  V over;
  double rest[ARM][7], points[6];
} out;

EXPORT("him") void *him_(void) { return &him; }
EXPORT("out") void *out_(void) { return &out; }
/** How large both are, so that JavaScript can see whether it means the same. */
EXPORT("size") int size(int i) { return i ? sizeof out : sizeof him; }

static inline double far2(double x, double y) { return root(x * x + y * y); }
static inline double far3(double x, double y, double z) { return root(x * x + y * y + z * z); }
static inline P mix2(P a, P b, double t) { return (P){ mix(a.x, b.x, t), mix(a.y, b.y, t) }; }

// ------------------------------------------------------------ places on him (../shapes.js)
enum { WALK = 512 };
static double run[WALK + 1];
static P walk[WALK + 1];
static double height, wide_, low_;

/** A smooth line past the points of his silhouette (`curve`). */
static P curve(double t) {
  const int n = him.body.many;
  const double x = between(t, 0, 0.999999) * (n + 1);
  const int i = (int)x;
  const double f = x - i, g = 1 - f;
  const double w[4] = { g * g * g / 6, (3 * f * f * f - 6 * f * f + 4) / 6, (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, f * f * f / 6 };
  P p = { 0, 0 };
  for (int k = 0; k < 4; k++) {
    int at = i + k - 2; // the first and the last count three times
    at = at < 0 ? 0 : at > n - 1 ? n - 1 : at;
    p.x += w[k] * him.body.line[at].x;
    p.y += w[k] * him.body.line[at].y;
  }
  return p;
}
/** That line walked at an even pace (`even`): first how far it is everywhere, ... */
static void pace(void) {
  height = wide_ = -1e9;
  low_ = 1e9;
  for (int i = 0; i < him.body.many; i++) {
    height = most(height, him.body.line[i].y);
    wide_ = most(wide_, him.body.line[i].x);
    low_ = least(low_, him.body.line[i].y);
  }
  for (int i = 0; i <= WALK; i++) {
    walk[i] = curve((double)i / WALK);
    run[i] = i ? run[i - 1] + far2(walk[i].x - walk[i - 1].x, walk[i].y - walk[i - 1].y) : 0;
  }
}
/** ... and then where he is `t` of the way up: half his width, and the height. */
static P line(double t) {
  const double want = clamp(t) * run[WALK];
  int a = 0, b = WALK;
  while (b - a > 1) {
    const int m = (a + b) >> 1;
    if (run[m] < want) a = m;
    else b = m;
  }
  return mix2(walk[a], walk[b], (want - run[a]) / most(1e-9, run[b] - run[a]));
}
static double melted(double a, double b, double k) {
  const double h = most(k - size_of(a - b), 0) / k;
  return most(a, b) + h * h * k * 0.25;
}
/** From a place on his axis this high, going this way: how far out his skin is, and further where a ball stands out of it. */
static double through(const double (*ball)[4], int many, double melt, double high, V way, double far) {
  for (int i = 0; i < many; i++) {
    const double bx = ball[i][0], by = ball[i][1] - high, bz = ball[i][2], big = ball[i][3];
    if (way.y == 0 && by * by >= big * big) continue;
    const double on = bx * way.x + by * way.y + bz * way.z, q = big * big - bx * bx - by * by - bz * bz + on * on;
    if (q > 0 && on > 0) far = melted(far, on + root(q), melt);
  }
  return far;
}
static double square(double c, double s, double n) { return power(power(size_of(c), n) + power(size_of(s), n), -1 / n); }
/** A place on his body: `u` once round from his front, `v` from below to the top. */
static V on_body(double u, double v_) {
  const typeof(him.body) *b = &him.body;
  const P at = line(v_);
  const double a = u * PI * 2, s = sine(a), c = cosine(a), y = at.y;
  double r = at.x * (b->facets == 2 ? 1 : square(s, c, b->facets));
  if (b->lobes.n != 0) r *= 1 + b->lobes.much * (1 - smooth(b->lobes.from, b->lobes.to, y)) * cosine(b->lobes.n * (a + b->lobes.turn));
  if (b->balls > 0) {
    const double l = 1 - clamp((y - low_) / (0.24 * height));
    r += (through(b->ball, b->balls, b->melt, y, v(s, 0, c), r) - r) * root(1 - l * l);
  }
  const double k = b->sweep.is != 0 ? power(clamp(1 - y / height), b->sweep.power) : 0;
  return v(s * r + b->sweep.x * k, y, c * r * b->depth + b->belly * e_to_the(-sq((y - b->belly_at) / 0.5)) * (0.5 + 0.5 * c) * least(1, r * 1.6) + b->sweep.z * k);
}
/** And on his head, round its own middle. */
static V on_head(double u, double v_) {
  const typeof(him.head) *h = &him.head;
  const double b = (v_ - 0.5) * PI, cb = cosine(b), sb = sine(b), k = square(cb, sb, sb > 0 ? h->top : h->bottom);
  const double c = cb * k, up = most(sb * k, 0), up3 = up * up * up;
  double s = sb * k;
  const double half = c * (1 - h->cheeks * s - 0.03 * s * s) * (1 + h->taper * s) * (1 - h->pinch * up * up * (3 - 2 * up)) * h->w;
  if (h->flat > 0) s = least(s, 1 - h->flat * 0.5 * smooth(0.2, 1, s) * (1 - 0.35 * c * c) * s);
  const double a = u * PI * 2, sa = sine(a), ca = cosine(a), r = half * square(ca, sa, h->side);
  const V p = v(sa * r + h->lean_x * up3, s * h->h + h->point * up3, ca * r * (h->d / h->w) + h->lean_z * up3);
  if (h->balls <= 0) return p;
  const double l = far3(p.x, p.y, p.z), n = l != 0 ? l : 1e-9;
  const V way = v(p.x / n, p.y / n, p.z / n);
  return mul(way, through(h->ball, h->balls, h->melt, 0, way, n));
}
/** How far a place in his own space is off his skin, and which way out is (`off`). */
static double off_skin(V p, V *n) {
  const typeof(him.body) *b = &him.body;
  const double f = b->facets, zz = (p.z - b->belly * e_to_the(-sq((p.y - b->belly_at) / 0.5)) * (p.z > 0 ? 1 : 0)) / b->depth;
  const int round = size_of(f - 2) < 0.01;
  const double r = most(round ? root(p.x * p.x + zz * zz) : power(power(size_of(p.x), f) + power(size_of(zz), f), 1 / f), 1e-4);
  double best = 1e9, mx = 0, my = 1, sign = 1;
  for (int i = 0; i < SEGMENTS; i++) {
    const P a = out.line[i], c = out.line[i + 1];
    const double ex = c.x - a.x, ey = c.y - a.y, wx = r - a.x, wy = p.y - a.y, k = clamp((wx * ex + wy * ey) / most(ex * ex + ey * ey, 1e-9));
    const double qx = wx - ex * k, qy = wy - ey * k, l = qx * qx + qy * qy;
    if (l < best) { best = l; mx = qx; my = qy; sign = ex * wy - ey * wx > 0 ? -1 : 1; }
  }
  const double l = root(best), k = sign / most(l, 1e-6);
  double nx = p.x / r, nz = zz / r;
  if (!round) {
    nx = p.x == 0 ? 0 : __builtin_copysign(power(size_of(p.x) / r, f - 1), p.x);
    nz = zz == 0 ? 0 : __builtin_copysign(power(size_of(zz) / r, f - 1), zz);
  }
  *n = unit(v(nx * mx * k, my * k, nz * mx * k / b->depth));
  return l * sign;
}

// ------------------------------------------------------------ his outline in a few arcs (`byTheBend`)
static double way_of(P a, P b) { return angle(b.y - a.y, b.x - a.x); }
static double between_(P a, P b) { return far2(b.x - a.x, b.y - a.y); }
static void by_the_bend(double shoulder) {
  enum { FINE = 600 };
  static P p[FINE + 1];
  static double sum[FINE + 1];
  for (int i = 0; i <= FINE; i++) p[i] = line((double)i / FINE);
  sum[0] = 0;
  for (int i = 1; i <= FINE; i++) {
    const P a = p[i > 6 ? i - 6 : 0], b = p[i], c = p[i < FINE - 6 ? i + 6 : FINE];
    const double turn = size_of(way_of(b, c) - way_of(a, b)), bend = least(turn, 2 * PI - turn) / most((between_(a, b) + between_(b, c)) / 2, 1e-6);
    sum[i] = sum[i - 1] + between_(p[i - 1], b) * root(bend + 0.12) * (0.3 + e_to_the(-sq((b.y - shoulder + 0.1) / 0.5)));
  }
  int at[ARCS + 1];
  for (int k = 0; k < ARCS; k++) {
    at[k] = 0;
    while (sum[at[k]] < (double)k / ARCS * sum[FINE]) at[k]++;
  }
  at[ARCS] = FINE;
  for (int k = 0; k <= ARCS; k++) {
    const P a = p[at[k]];
    double top = 0, all = 1e-9;
    if (k < ARCS) {
      const P b = p[at[k + 1]];
      const double l = most(between_(a, b), 1e-6), x = (b.x - a.x) / l, y = (b.y - a.y) / l;
      for (int i = at[k] + 1; i < at[k + 1]; i++) {
        const double u = p[i].x - a.x, w = p[i].y - a.y, on = u * x + w * y, much = on * (l - on);
        top += (u * y - w * x) * much;
        all += much * much;
      }
    }
    out.few[k][0] = a.x;
    out.few[k][1] = a.y;
    out.few[k][2] = k < ARCS ? top / all : 0;
  }
}

// ------------------------------------------------------------ where his head sits (`seatOf`)
static double egg(double x, double y, double z, double square) {
  const double a = x * x, b = y * y, c = z * z, round = root(a + b + c);
  return round + (root(root(a * a + b * b + c * c)) - round) * square;
}
/** Half his width at a height. */
static double girth(double y) {
  double r = 0;
  for (int i = 0; i < SEGMENTS; i++) {
    const P a = out.line[i], b = out.line[i + 1];
    if ((y - a.y) * (y - b.y) <= 0) r = most(r, mix(a.x, b.x, clamp((y - a.y) / (b.y - a.y != 0 ? b.y - a.y : 1e-6))));
  }
  return r;
}
/** A place on him when a long neck has gone in (`nested`). */
static V sunk(V p) {
  const double m = far3(p.x - out.top.x, p.y - out.top.y, p.z - out.top.z), far = out.dome[0];
  if (out.long_ <= 0 || m >= far) return p;
  const double s = m / far, k = 1 - smooth(0.6, 1, s);
  return (V){ .x = p.x * mix(1, (out.dome[1] * s * (1 + out.full * (1 - s * s))) / most(far2(p.x, p.z), 1e-4), k), .y = mix(p.y, out.dome[2] - out.dome[3] * s * s, k),
              .z = p.z * mix(1, (out.dome[1] * s * (1 + out.full * (1 - s * s))) / most(far2(p.x, p.z), 1e-4), k) };
}
/** How his skin lies on his head: how much smaller than its egg that really is, and where his own skin meets it when he sinks in. */
static void lies_on(double ax, double up, double low, double az, double square) {
  static const double FITS[4] = { -0.75, -0.2, 0.4, 0.96 }, MEETS[5] = { -0.6, -0.2, 0.2, 0.6, 1 };
  double d[4];
  for (int k = 0; k < 4; k++) {
    double sum = 0;
    int many = 0;
    for (int u = 0; u < 2; u++) {
      double c0 = 0, l0 = 0;
      for (int i = 0; i <= 60; i++) {
        const V p = on_head(u * 0.25, i / 60.0);
        const double y = p.y / (p.y > 0 ? up : low), l = egg(p.x / ax, y, p.z / az, square), c = y / l;
        if (i && c0 <= FITS[k] && c > FITS[k]) { sum += mix(l0, l, (FITS[k] - c0) / (c - c0)); many++; }
        c0 = c;
        l0 = l;
      }
    }
    d[k] = many ? sum / many : 1;
  }
  // A line through those four (`through4`).
  double *q = out.fit;
  for (int k = 1; k < 4; k++) for (int i = 3; i >= k; i--) d[i] = (d[i] - d[i - 1]) / (FITS[i] - FITS[i - k]);
  q[0] = d[3]; q[1] = q[2] = q[3] = 0;
  for (int k = 2; k >= 0; k--) {
    for (int i = 3; i > 0; i--) q[i] = q[i - 1] - FITS[k] * q[i];
    q[0] = d[k] - FITS[k] * q[0];
  }
  static V side[2][90];
  int many = 0;
  for (double t = 1; t > 0.2; t -= 0.01) {
    side[0][many] = sunk(on_body(0, t));
    side[1][many++] = sunk(on_body(0.5, t));
  }
  const double peak = sunk(out.top).y;
  for (int k = 0; k < 5; k++) {
    double c[2] = { -1, -1 }, front[2] = { 0, 0 };
    for (int u = 0; u < 2; u++) for (int i = 0; i < many; i++) {
      const V p = side[u][i];
      const double h = p.y - peak + MEETS[k] * up, y = h / (h > 0 ? up : low), z = (p.z - him.seat.z) / az, l = egg(p.x / ax, y, z, square);
      if (l < 1) { c[u] = y / l; front[u] = z / l; }
    }
    const double tilt = between((c[1] - c[0]) / most(front[0] - front[1], 0.3), 0, 0.8);
    out.meets[k][0] = c[0] + tilt * front[0];
    out.meets[k][1] = tilt;
  }
}
static void sits(void) {
  enum { UP = 20, ROUND = 20 };
  static V all[(UP + 1) * ROUND];
  double ax = 0, az = 0, up = 0, low = 0;
  int n = 0;
  for (int j = 0; j <= UP; j++) for (int i = 0; i < ROUND; i++) {
    const V p = all[n++] = on_head((double)i / ROUND, (double)j / UP);
    ax = most(ax, size_of(p.x));
    az = most(az, size_of(p.z));
    up = most(up, p.y);
    low = most(low, -p.y);
  }
  double square = 0, much = 1, room = 1e9;
  for (double k = 0; k <= 1; k += 0.1) {
    double far = 1;
    for (int i = 0; i < n; i++) far = most(far, egg(all[i].x / ax, all[i].y / (all[i].y > 0 ? up : low), all[i].z / az, k));
    const double takes = (4.2 + 2.3 * k) * far * far * far;
    if (takes < room) { room = takes; square = k; much = far; }
  }
  ax *= much; up *= much; low *= much; az *= much;
  const V seat = him.seat;
  double a = 0.6, b = 1;
  for (int i = 0; i < 24; i++) {
    const double m = (a + b) / 2;
    if (on_body(0, m).z > seat.z && m > 0.6) a = m;
    else b = m;
  }
  V top = on_body(0, b);
  top.x = seat.x;
  const V middle = v(seat.x, seat.y + him.head.h, seat.z);
  double open = 0;
  for (int i = 0; i < 8; i++) {
    double last = 0.3 * ax;
    for (double w = 1; w > 0.55; w -= 0.006) {
      const V p = on_body(i / 8.0, w);
      if (egg((p.x - middle.x) / ax, (p.y - middle.y) / (p.y > middle.y ? up : low), (p.z - middle.z) / az, square) < 1) last = far3(p.x - top.x, p.y - top.y, p.z - top.z);
    }
    open += last / 8;
  }
  double w = 1;
  while (w > 0.4 && line(w).x < 0.74 * ax) w -= 0.004;
  const double high = line(w).y, long_ = most(0, seat.y - high) * smooth(0.18, 0.5, seat.y - high), from = line(w).x;
  while (w > 0.3 && line(w).x < 1.5 * from) w -= 0.004;
  const P foot = line(w), next = line(w + 0.02);
  const double fall = most(0.02, top.y - long_ - foot.y), steep = most(0.3, (next.y - foot.y) / most(foot.x - next.x, 1e-4));
  double space = 0, hollow = top.y - long_ - 1.25 * up;
  for (double y = hollow; y > 1.05 * low; y -= 0.05) {
    const double free = least(least(girth(y - 0.75 * low), girth(y)), girth(y + 0.6 * up));
    if (free > space + 0.004) { space = free; hollow = y; }
    if (space > 1.12 * ax) break;
  }
  double broad = 1;
  for (double u = 1; u > 0; u -= 0.01) if (line(u).x > line(broad).x) broad = u;
  const V front = on_body(0, broad);
  double t = 1;
  const double edge = open + 0.12 * height;
  while (t > 0.4 && far2(line(t).x, top.y - line(t).y) < edge) t -= 0.004;
  out.top = top;
  out.open = open;
  out.hull[0] = ax; out.hull[1] = up; out.hull[2] = low; out.hull[3] = az; out.hull[4] = square;
  out.long_ = long_;
  out.dome[0] = far2(foot.x, top.y - foot.y); out.dome[1] = foot.x; out.dome[2] = top.y - long_; out.dome[3] = fall;
  out.full = between(0.5 - fall / (foot.x * steep), -0.45, 0.35);
  out.tube = smooth(0.3, 0.95, (top.y - line(t).y) / edge);
  out.hollow = hollow;
  out.broad = far2(top.y - front.y, top.z - front.z);
  lies_on(ax, up, low, az, square);
}

// ------------------------------------------------------------ how his arms hang (../hang.js)
enum { N = 100, FINE = 4, LAST = (ARM - 1) * FINE, FURTHEST = LAST + 80 };
#define MITT 0.196
#define LONG 0.24
#define EYE 12.8
#define POINT 0.62
#define FROM 0.36
#define TO 0.56
#define ROUND 2
#define NEAR -0.012
static double S[N + 1], his[N + 1], far[N + 1], step, cuff, gap, leans, hangs;
static P way[N + 1];
static int wrist, near_neck[N + 1];
static int whole(double x) { return (int)__builtin_floor(x + 0.5); }
static double y_of(int i) { return height - i * step; }
static double wide(double t) { return mix(along(him.thick, t) * mix(0.92, 1, smooth(0.45, 0.95, t)), cuff, smooth(0.45, 1, t)); }
static double slit(double t) { return t < 1 ? power(1 - sq(most(t, 0)), 1.2) : 0; }
static double cubic(double a, double b, double c, double d, double t) { const double w = 1 - t; return w * w * w * a + 3 * w * w * t * b + 3 * w * t * t * c + t * t * t * d; }
static double tanh_(double x) { const double e = e_to_the(2 * x); return (e - 1) / (e + 1); }
static void soften(double *list, int many, int times) {
  static double next[N + 1];
  for (int k = 0; k < times; k++) {
    for (int i = 0; i < many; i++) next[i] = 0.25 * list[i > 0 ? i - 1 : 0] + 0.5 * list[i] + 0.25 * list[i < many - 1 ? i + 1 : many - 1];
    for (int i = 0; i < many; i++) list[i] = next[i];
  }
}
/** Smoother, and both ends stay where they are (`even_`). */
static void evened(double *list, int last, int times) {
  for (int k = 0; k < times; k++) {
    double was = list[0];
    for (int i = 1; i < last; i++) {
      const double is = list[i];
      list[i] = 0.25 * was + 0.5 * is + 0.25 * list[i + 1];
      was = is;
    }
  }
}
/** Half his width at N heights, from the top of him to the floor (`widths`): on one side of him, 1 or -1, or 0 along his line. */
static P from_front(int side, double u, double t) {
  if (!side) return line(t);
  const V p = on_body(side > 0 ? u : 1 - u, t);
  return (P){ size_of(p.x) / (1 - p.z / EYE), p.y };
}
static void look(double *w, int side, double u) {
  P a = from_front(side, u, 0);
  for (int k = 1; k <= 60; k++) {
    const P b = from_front(side, u, k / 60.0);
    const double i = (1 - a.y / height) * N, j = (1 - b.y / height) * N;
    for (int n = most(0, __builtin_ceil(least(i, j))); n <= least(N, most(i, j)); n++)
      w[n] = most(w[n], mix(a.x, b.x, clamp(((1 - (double)n / N) * height - a.y) / (b.y - a.y != 0 ? b.y - a.y : 1e-6))));
    a = b;
  }
}
static void widths(double *w, int side) {
  for (int i = 0; i <= N; i++) w[i] = 0;
  if (side) for (double u = 0.13; u < 0.375; u += 0.012) look(w, side, u);
  else look(w, 0, 0);
}
static P off_side(int i, double d) { return (P){ S[i] - way[i].y * d, y_of(i) + way[i].x * d }; }
/** The round line from where his arm leaves him to where it hangs beside him, `w` thick there. */
typedef struct { double l; P p[4]; } Arc;
static Arc arc(int a, int b, double w) {
  const P p = off_side(a, 0), q = off_side(b, 2 * w + gap - leans);
  const double l = far2(q.x - p.x, q.y - p.y);
  return (Arc){ l, { p, { p.x + way[a].x * FROM * l, p.y + way[a].y * FROM * l }, { q.x - way[b].x * TO * l, q.y - way[b].y * TO * l }, q } };
}
/** How steeply the inside of the arm comes away from his side on that line, when `rest` of the arm is still to come after it. */
static double opens(const Arc *it, double rest) {
  const P *p = it->p;
  double was = 0, u0 = 0, h0 = 0;
  for (int i = 8; i <= 20; i++) {
    const double t = i / 20.0, w = 1 - t;
    const double x = w * w * (p[1].x - p[0].x) + 2 * w * t * (p[2].x - p[1].x) + t * t * (p[3].x - p[2].x), y = w * w * (p[1].y - p[0].y) + 2 * w * t * (p[2].y - p[1].y) + t * t * (p[3].y - p[2].y);
    const double k = far2(x, y), d = 2 * wide(t * it->l / (it->l + rest)) / (k != 0 ? k : 1e-9);
    const double u = cubic(p[0].x, p[1].x, p[2].x, p[3].x, t) + y * d, h = cubic(p[0].y, p[1].y, p[2].y, p[3].y, t) - x * d;
    const double n = between((height - h) / step, 0, N - 1);
    const int m = (int)n;
    const double now = (mix(S[m], S[m + 1], n - m) - u) * way[m].y;
    if (i > 8 && was <= 0 && now > 0) return (now - was) / far2(u - u0, h - h0);
    was = now; u0 = u; h0 = h;
  }
  return POINT;
}
static double cost(int a, int b, double other) {
  if (!near_neck[a] || b < a + 6 || b > wrist - 3) return __builtin_inf();
  const P c = off_side(a, -wide(0));
  double shows = 0;
  for (int i = a > 20 ? a - 20 : 0; i < a; i += 2) shows = most(shows, wide(0) - far2(his[i] - c.x, y_of(i) - c.y));
  const Arc it = arc(a, b, wide(0.45));
  const P *p = it.p;
  double hollow = 0, tight = 0, level = 2, was = 0, x = p[0].x, y = p[0].y;
  for (int k = 1; k <= 10; k++) {
    const double t = k / 10.0, u = cubic(p[0].x, p[1].x, p[2].x, p[3].x, t), w = cubic(p[0].y, p[1].y, p[2].y, p[3].y, t), slope = angle(y - w, u - x);
    if (k > 1) {
      const double turn = slope - was;
      if (turn < 0) hollow -= turn;
      else tight = most(tight, turn / far2(u - x, w - y));
    }
    level = least(level, slope);
    was = slope; x = u; y = w;
  }
  const double slit = (far[wrist] - far[b]) / most(0.5, far[wrist] - far[a]);
  const P below = way[a < N - 4 ? a + 4 : N], above = way[a > 4 ? a - 4 : 0];
  const double bent = below.x * above.y - below.y * above.x;
  const double is = sq(hollow / mix(0.1, 0.26, smooth(-0.06, 0.06, -bent))) + 0.9 * sq(most(0, 0.56 - level) / 0.21) + ROUND * sq(most(0, tight * 2.7 * him.thick[0] - 1))
    + 0.5 * (sq(c.x - him.shoulder.x) + sq(c.y - him.shoulder.y)) + 200 * shows - 2.4 * least(slit, 0.55) - 1.2 * least(1, slit / 0.22);
  return is < other && hangs < 1 ? is + 4 * sq(most(0, opens(&it, far[wrist] - far[b]) / POINT - 1) * (1 - hangs)) : is; // and how bluntly its slit would begin
}
/** The middle of his arm in so many places, and on to the end of his mitten: `cut` of them to his wrist, `tip` to there, `apart` from each other. */
static struct { double x[FURTHEST + 1], y[FURTHEST + 1], apart, free, long_, strip; int tip; } arm; // strip: how open the slit stays, when he gets narrower down there
/** Half the width of a mitten, from his wrist to where it rounds off (`mitten`). */
static double mitten(double t) { return mix(cuff, MITT * him.hand, smooth(0, 0.3, t)); }
/** How wide it is there. */
static double wide_at(int k) { return k <= LAST ? wide((double)k / LAST) : mitten((double)(k - LAST) / (arm.tip - LAST)); }
static double at_height(const double *list, double y) {
  const double i = between((height - y) / step, 0, N), below = __builtin_floor(i);
  return mix(list[(int)below], list[(int)__builtin_ceil(i)], i - below);
}
/** How much of the way he has trailed off at a height. */
static double trail(double y) {
  const typeof(him.body.sweep) *w = &him.body.sweep;
  return w->is != 0 ? power(clamp(1 - y / height), w->power) : 0;
}
/** How far before him an arm as thick as `w` has to be at a place, or it would go into him. */
static double before(const double *own, double d, double u, double y, double w) {
  const double k = trail(y), out_ = at_height(own, y) + 0.85 * w, depth = him.body.depth;
  return most(0, him.body.sweep.z * k + (out_ * depth + 0.85 * w * (1 - depth)) * root(most(0, 1 - sq((u - him.body.sweep.x * d * k) / out_))));
}
/** How that arm lies on one side of him: d is 1 for his right one, and -1 for his left one (`lay`). */
static void lay(const double *own, double d, double seen[ARM], double z[ARM], double point[3]) {
  enum { A = ARM - 1 };
  const double *Y = arm.y, *thick = him.thick, free = arm.free, limp = him.hand, aside = him.body.sweep.x * d;
  const int tip = arm.tip, trailing = him.body.sweep.is != 0;
  static double x[FURTHEST + 1], air[FURTHEST + 1], lean[FURTHEST + 1], must[FURTHEST + 1];
  // A tail takes his arm along a little.
  for (int k = 0; k <= tip; k++) x[k] = arm.x[k] + (trailing ? 0.1 * tanh_(most(0, aside * trail(Y[k])) / 0.1) * smooth(0.3 * free * LAST, free * LAST, k) : 0);
  // Between the two there is a slit worth the name or none at all.
  int leaning = 0;
  for (int k = 0; k <= tip; k++) {
    const int i = k > 0 ? k - 1 : 0, j = k < tip ? k + 1 : tip;
    const double ux = x[j] - x[i], uy = Y[j] - Y[i], l = far2(ux, uy), long_ = l != 0 ? l : 1e-9, w = wide_at(k), y = Y[k] - ux / long_ * w;
    air[k] = k < 0.5 * free * LAST ? -1 : x[k] + uy / long_ * w - at_height(own, y) - aside * trail(y);
    lean[k] = 0;
  }
  // It ends where his hand touches him, but for who has less and less of himself down there.
  const double here = own != his ? between(at_height(his, Y[tip]) - at_height(own, Y[tip]), 0, most(0, air[tip])) : 0;
  double comes = 0, begins = 0.8; // the further that is, the higher up on his arm it begins
#define LOWER(k) smooth(begins * free * LAST, tip, k)
  if (air[tip] > (own != his ? 0 : 0.0021)) for (int q = 0; q < 2; q++) {
    comes = 1;
    for (int k = 0; k <= tip; k++) {
      const double w = LOWER(k);
      if (w > 0.05) comes = least(comes, most(0, (air[k] + (own != his ? 0.014 : 0.004)) / w));
    }
    if (comes > here + 0.5 * thick[2] || (arm.strip != 0 && !(trailing && air[tip] < 0.35 * thick[2]))) comes = here;
    if (!q) begins = mix(0.8, 0.4, smooth(0.03, 0.09, comes));
  }
  if (comes > 0) for (int k = 0; k <= tip; k++) {
    const double by = comes * LOWER(k);
    x[k] -= by;
    air[k] -= by;
  }
  for (int k = 0; k <= tip; k++) {
    if (air[k] <= NEAR) continue;
    int j = k;
    double much = 0;
    for (; j <= tip && air[j] > NEAR; j++) much = most(much, air[j]);
    if (j <= tip && ((j - k) * arm.apart < 0.32 * arm.long_ || much < most(0.6 * gap, 0.4 * him.gap))) for (int i = k; i < j; i++) { lean[i] = most(0, air[i] + 0.1 * thick[2]); leaning = 1; }
    k = j;
  }
  if (leaning) {
    // All of it goes in evenly, and no place less than it has to.
    for (int i = 0; i <= tip; i++) must[i] = lean[i];
    for (int q = 0; q < 60; q++) {
      double was = lean[0];
      for (int i = 1; i <= tip; i++) {
        const double is = lean[i];
        lean[i] = most(must[i], 0.25 * was + 0.5 * is + 0.25 * lean[i < tip ? i + 1 : tip]);
        was = is;
      }
    }
    for (int k = 0; k <= tip; k++) x[k] -= lean[k];
    evened(x, tip, 14);
  }
  // It hangs a little to the front. Where he is in its way it lies on him, and it comes forward evenly and in time.
  double need[ARM];
  for (int i = 0; i < ARM; i++) {
    const double t = (double)i / A;
    need[i] = far2(mix(0.04, least(him.front, 0.24), smooth(0, 1, t)), before(own, d, x[i * FINE], Y[i * FINE], wide(t)) * smooth(0.4 * free, 1.2 * free, t));
  }
  for (int i = 0; i < ARM; i++) z[i] = most(need[i], need[i < A ? i + 1 : A]);
  evened(z, A, 8);
  // Over a tail his mitten lies before that; what his wrist cannot give, all of his forearm gives.
  const double long_ = LONG * limp, r = MITT * limp;
  double out_ = 0.03;
  if (trailing) {
    static const double places[4] = { 0, 0.35, 0.7, 1.1 };
    double more = 0;
    for (int i = 0; i < 4; i++) more = most(more, before(own, d, mix(x[LAST], x[tip], places[i]), mix(Y[LAST], Y[tip], places[i]), r) + 0.12 * r - places[i] * 0.5 * long_ - z[A]);
    for (int i = 0; i < ARM; i++) z[i] += more * smooth(0.25, 1, (double)i / A);
    out_ = between(before(own, d, x[tip], Y[tip], r) + 0.12 * r - z[A], 0.03, 0.5 * long_);
  }
  // What is nearer looks further out.
  for (int i = 0; i < ARM; i++) seen[i] = x[i * FINE] / (1 + z[i] / EYE);
  const V p = unit(v(x[tip] / (1 + z[A] / EYE) - seen[A], Y[tip] - Y[LAST], out_));
  point[0] = p.x; point[1] = p.y; point[2] = p.z;
}
static void hang(void) {
  const typeof(him.body) *body = &him.body;
  const int trailing = body->sweep.is != 0, two = !trailing && (body->balls > 0 || body->lobes.n != 0); // skirts and clouds are not the same on both sides
  static double own[2][N + 1];
  step = height / N;
  wrist = least(N, whole((height - him.low) / step));
  const int from = whole((height - him.shoulder.y) / step), above = whole(from * 0.5) + 1;
  if (two) {
    widths(own[0], 1);
    widths(own[1], -1);
    for (int i = 0; i <= N; i++) his[i] = most(own[0][i], own[1][i]);
  } else widths(his, 0);
  double side[N + 1], over[N + 1], widest = 0;
  for (int i = 0; i <= N; i++) side[i] = his[i];
  for (int i = above; i <= N; i++) side[i] = most(side[i], side[i - 1] - 0.14 * step);
  // Where there is less and less of him below, it falls straight from his elbow, and the hand swings in a little again.
  hangs = smooth(0.4, 1.6, (side[wrist] - his[wrist]) / him.thick[2]);
  if (hangs > 0) {
    for (int i = 0; i <= N; i++) side[i] = his[i];
    for (int i = above; i <= N; i++) side[i] = most(side[i], side[i - 1] - mix(0.14, 0.38 * smooth(from + 0.25 * (wrist - from), wrist, i), hangs) * step);
  }
  for (int i = 0; i <= N; i++) widest = most(widest, side[i]);
  const double cloud = smooth(0.84, 1, widest / height), wall = smooth(2.2, 2.7, body->facets), wider = mix(0.95, 0.5, cloud);
  gap = him.gap * (1 - most(cloud, wall)); // an arm that lies on him, or leans on a wall, has no slit beside it
  leans = 0.4 * him.thick[2] * wall;
  for (int i = from + 1; i <= N; i++) side[i] = least(side[i], side[i - 1] + wider * step);
  // Over a waist it runs like a line pulled tight.
  int tight[N + 1], n = 0;
  for (int i = 0; i <= N; i++) over[i] = side[i];
  for (int i = 0; i <= least(N, wrist + 9); i++) {
    while (n > 1 && (side[tight[n - 1]] - side[tight[n - 2]]) * (i - tight[n - 2]) <= (side[i] - side[tight[n - 2]]) * (tight[n - 1] - tight[n - 2])) n--;
    tight[n++] = i;
  }
  for (int k = 1; k < n; k++) for (int i = tight[k - 1], j = tight[k], m = i + 1; m < j; m++) over[m] = mix(side[i], side[j], (double)(m - i) / (j - i));
  for (int i = 0; i <= N; i++) S[i] = i > from * 0.6 ? least(over[i], side[i] + 0.45 * him.gap) : side[i];
  soften(S, N + 1, 18);
  // And over a skirt it bows, most of all in its lower half.
  const int end = least(N, wrist + whole(LONG * him.hand / step)); // there his mitten touches him
  const double long_ = (end - from) * step, bows = 1.8 * long_ * most(0, (S[end] - S[from]) / long_ - 0.45) * (1 - cloud);
  for (int i = from; i < end; i++) S[i] += bows * sq((double)(i - from) / (end - from)) * ((double)(end - i) / (end - from));
  far[0] = 0;
  for (int i = 0; i <= N; i++) {
    const int a = i > 2 ? i - 2 : 0, b = i < N - 2 ? i + 2 : N;
    const double x = S[b] - S[a], y = (a - b) * step, d = far2(x, y), l = d != 0 ? d : 1e-9;
    way[i] = (P){ x / l, y / l };
    if (i) far[i] = far[i - 1] + far2(S[i] - S[i - 1], step);
  }
  const double palm = MITT * him.hand;
  cuff = mix(between(palm - (S[wrist] - S[end]) / 2, him.thick[4], palm), 0.93 * MITT * him.hand, hangs);
  int a = 1, b = wrist - 3;
  for (int i = N; i >= 0; i--) {
    near_neck[i] = S[i] >= 0.55 * him.head.w && y_of(i) <= him.seat.y + 0.12 && y_of(i) >= him.shoulder.y - 0.05;
    if (near_neck[i]) a = i > 1 ? i : 1;
  }
  double best = __builtin_inf();
#define TRY(i, j) do { const double c = cost(i, j, best); if (c < best) { best = c; a = i; b = j; } } while (0)
  for (int i = 1; i < wrist - 9; i += 4) for (int j = i + 6; j < wrist - 3; j += 4) TRY(i, j);
  const int a0 = a, b0 = b;
  for (int i = a0 - 3; i < a0 + 4; i++) for (int j = b0 - 3; j < b0 + 4; j++) if (i >= 0 && i <= N) TRY(i, j);
  const double rest = far[wrist] - far[b];
  // How thick it is there depends on how far down the arm that is.
  Arc it = arc(a, b, wide(0.45));
  for (int k = 0; k < 2; k++) it = arc(a, b, wide(it.l / (it.l + rest)));
  // Where it would open steeply its slit is narrower, or it would begin bluntly.
  gap *= between(sq(POINT / opens(&it, rest)), 0.5, 1);
  it = arc(a, b, wide(it.l / (it.l + rest)));
  const P *p = it.p;

  // The middle of the arm: as far inside that round line as it is thick, and from there on beside him, so far off as the slit is open.
  const double l = it.l, all = l + rest;
  // How open the slit is, by how high it is. Beside who gets narrower down there it stays a strip.
  static double open[N + 1];
  const double less = S[end] - his[end];
  arm.strip = less > 0.008 && most(cloud, wall) < 0.3 ? mix(0.82, 1.15, smooth(0.02, 0.045, less)) * him.gap : 0;
  for (int i = 0; i <= N; i++) {
    const double t = (far[i] - far[b]) / (far[end] - far[b]);
    open[i] = slit(t);
    if (arm.strip != 0) open[i] = most(open[i], (arm.strip * smooth(0, 0.6, t) + leans - most(0, S[i] - his[i])) / gap);
  }
  P middle[N + 24];
  double gone[N + 24];
  int many = 0;
  for (; many < 20; many++) {
    const double t = many / 20.0, w = 1 - t;
    const double x = w * w * (p[1].x - p[0].x) + 2 * w * t * (p[2].x - p[1].x) + t * t * (p[3].x - p[2].x), y = w * w * (p[1].y - p[0].y) + 2 * w * t * (p[2].y - p[1].y) + t * t * (p[3].y - p[2].y);
    const double k = far2(x, y), d = wide(t * l / all) / (k != 0 ? k : 1e-9);
    middle[many] = (P){ cubic(p[0].x, p[1].x, p[2].x, p[3].x, t) + y * d, cubic(p[0].y, p[1].y, p[2].y, p[3].y, t) - x * d };
  }
  for (int i = b; i <= wrist; i++) middle[many++] = off_side(i, wide((l + far[i] - far[b]) / all) + gap * open[i] - leans);
  // And on to the end of his mitten: so that his wrist is a place on that line, and no corner in it.
  const int cut = many - 1;
  for (int i = wrist + 1; i <= end; i++) middle[many++] = off_side(i, mitten((double)(i - wrist) / (end - wrist)) + gap * open[i] - leans);
  gone[0] = 0;
  for (int i = 1; i < many; i++) gone[i] = gone[i - 1] + far2(middle[i].x - middle[i - 1].x, middle[i].y - middle[i - 1].y);
  arm.long_ = gone[cut];
  arm.apart = gone[cut] / LAST;
  arm.tip = least(FURTHEST, LAST + most(1, whole((gone[many - 1] - gone[cut]) / arm.apart)));
  arm.free = l / all;
  for (int k = 0; k <= arm.tip; k++) {
    const double d = least(k * arm.apart, gone[many - 1]);
    int i = 0;
    while (i < many - 2 && gone[i + 1] < d) i++;
    const P q = mix2(middle[i], middle[i + 1], clamp((d - gone[i]) / most(gone[i + 1] - gone[i], 1e-9)));
    arm.x[k] = q.x;
    arm.y[k] = q.y;
  }
  // A short thick arm bends as evenly as a long thin one.
  const int times = whole(14 * power(most(1, him.thick[2] / arm.long_ / 0.13), 3));
  evened(arm.x, arm.tip, times);
  evened(arm.y, arm.tip, times);
  double x[2][ARM], z[2][ARM];
  lay(two ? own[0] : his, 1, x[0], z[0], out.points);
  const int other = two || trailing; // his left arm is a mirror of the right one, but for who is not the same on both sides
  if (other) lay(two ? own[1] : his, -1, x[1], z[1], out.points + 3);
  else for (int k = 0; k < 3; k++) out.points[3 + k] = out.points[k];
  for (int i = 0; i < ARM; i++) {
    const double t = (double)i / (ARM - 1), d = far[b] + t * all - l;
    int j = 0;
    while (j < N - 1 && far[j + 1] < d) j++;
    double *to = out.rest[i];
    to[0] = x[0][i]; to[1] = arm.y[i * FINE]; to[2] = z[0][i]; to[3] = wide(t);
    to[4] = mix(open[j], open[j + 1], clamp((d - far[j]) / (far[j + 1] - far[j]))) * smooth(l - 0.35, l, t * all) * (gap / him.gap);
    to[5] = x[other][i]; to[6] = z[other][i];
  }
}

EXPORT("find") void find(void) {
  pace();
  for (int i = 0; i <= SEGMENTS; i++) out.line[i] = line((double)i / SEGMENTS);
  by_the_bend(him.shoulder.y);
  sits();
  V n;
  out.deep = off_skin(him.shoulder, &n);
  out.over = mad(him.shoulder, n, -out.deep);
  hang();
}
