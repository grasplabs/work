// The skin of his hand. How far any place is from his hand comes out of two soft shapes (`parts`), and where that is nought there
// is his skin. It is looked for on a fine lattice: from the middle of his palm straight on until it is there, and from that place all
// the way round over it. Every cell of the lattice that his skin runs through gives one point, and the four cells round an edge that
// it crosses give two triangles (surface nets). The lattice only comes near it, so each point then goes onto the skin itself.
//
// This is `hand` in ../geometry.js, with the same sums in the same order; ../../tools/core.test.mjs holds the two against each
// other. It is done once on a page, for everybody, before the first of them can be seen, and it is long done here before
// JavaScript has even warmed up. All measures come from there: whoever changes only those need not look here.

#define EXPORT(name) __attribute__((export_name(name)))
__attribute__((import_module("Math"), import_name("pow"))) double power(double a, double b); // Math.pow: JavaScript hands it in

enum { CELLS = 90000, POINTS = 6000, NUMBERS = 8 }; // room for a lattice of so many places, and for so many points of his skin
#define EACH(k) for (int k = 0; k < 3; k++)         // to his thumb, up, and out of his palm

typedef double Place[3];
static struct {
  struct { double end, wide[4], thick[4], round, blunt, hold, wrist; } paddle; // `end`: `long` there
  struct { double end, more; } sleeve;
  Place thumb[3];     // its joints, stretched out
  double thick[3];    // and how thick it is there
  double web, free;
  Place low, high;    // the box that the lattice fills
} m;

static float value[CELLS];                 // how far each place of the lattice is from his skin; not a number: not asked for yet
static unsigned char seen[CELLS];          // SKIN: his skin runs through the cell that begins here
static int cell[CELLS];                    // and which point lies in it, or -1
static int open[CELLS];                    // the cells that are still to be looked into
static float point[POINTS * NUMBERS];
static unsigned short corner[POINTS * 12]; // three for each triangle
static unsigned short sorted[POINTS * 12]; // the same, in the order in which they are handed out
static int corners, waiting;
static int size[3], way[3];                // how many places the lattice has along each side, and how far one step is in the lists
static double step;                        // and how far that is on him

EXPORT("measures") void *measures(void) { return &m; }
EXPORT("points") float *points(void) { return point; }
EXPORT("corners") unsigned short *corners_(void) { return sorted; }
EXPORT("many") int many(void) { return corners; }

static inline double least(double a, double b) { return a < b ? a : b; }
static inline double most(double a, double b) { return a > b ? a : b; }
static inline double share(double a) { return a < 0 ? 0 : a > 1 ? 1 : a; }
static inline double smooth(double a, double b, double x) { const double t = share((x - a) / (b - a)); return t * t * (3 - 2 * t); }
static inline double dot(const double *a, const double *b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
static double length(const double *a) { return __builtin_sqrt(dot(a, a)); }
/** The smaller of two, without an edge where the one takes over from the other: `k` is how far they run into each other. */
static double soft(double a, double b, double k) {
  const double h = most(k - __builtin_fabs(a - b), 0) / k;
  return least(a, b) - h * h * k * 0.25;
}
/** How far `p` is from a cone with round ends, `r` thick at `a` and `q` at `b`. at: how far along it that is, added to what is there. */
static double cone(const double *p, const double *a, const double *b, double r, double q, double *at) {
  Place d, w;
  EACH(k) { d[k] = b[k] - a[k]; w[k] = p[k] - a[k]; }
  const double h = share(dot(w, d) / most(dot(d, d), 1e-9));
  EACH(k) w[k] -= d[k] * h;
  *at += h;
  return length(w) - (r + (q - r) * h);
}
/** Half of what his hand measures across, `s` along it, one way or the other (`girth`). */
static double girth(const double *c, double s) {
  const double wrist = m.paddle.wrist, back = m.sleeve.end, more = m.sleeve.more;
  if (s < 0) return wrist * (1 - s / back * more);
  const double u = least(s / m.paddle.end, 1), q = most(1 - s / m.paddle.hold, 0), q3 = q * q * q;
  return c[0] + u * (c[1] + u * (c[2] + u * c[3])) + (wrist - c[0]) * q3 * (q * (6 * q - 15) + 10) - (wrist * more / back + c[1] / m.paddle.end) * s * q3;
}
/** How far a place is from the hand without a thumb, from the thumb, and how softly the two run into each other there. */
static void parts(const double *p, double *hand, double *thumb, double *web) {
  const double s = least(p[1], m.paddle.end), w = girth(m.paddle.wide, s), blunt = m.paddle.blunt;
  const Place r = { w, w * m.paddle.round, girth(m.paddle.thick, s) };
  const double over = most(p[1] - s, 0) / r[1];
  const Place g = { p[0] / r[0], over > 0 ? power(over, blunt) : 0, p[2] / r[2] };
  const Place slope = { g[0] / r[0], over > 0 ? blunt * power(over, 2 * blunt - 1) / r[1] : 0, g[2] / r[2] };
  const double k = length(g);
  *hand = k * (k - 1) / most(length(slope), 1e-5);
  double at = 0;
  const double one = cone(p, m.thumb[0], m.thumb[1], m.thick[0], m.thick[1], &at), two = cone(p, m.thumb[1], m.thumb[2], m.thick[1], m.thick[2], &at);
  *thumb = soft(one, two, 0.03);
  *web = m.web * (1 - m.free * smooth(1, 2, at));
}
static double far(const double *p) {
  double hand, thumb, web;
  parts(p, &hand, &thumb, &web);
  return soft(hand, thumb, web);
}
/** How far this place of the lattice is from his skin. Only those next to it are ever asked for. */
static float at(int o) {
  if (value[o] != value[o]) {
    const Place p = { m.low[0] + o % way[1] * step, m.low[1] + o / way[1] % size[1] * step, m.low[2] + o / way[2] * step };
    value[o] = far(p);
  }
  return value[o];
}
/** This cell is to be looked into as well, if it was not yet. */
static void look(int o) {
  if (seen[o]) return;
  seen[o] = 1;
  open[waiting++] = o;
}
/** Moves a point of the lattice onto his skin, and writes down what the shader wants to know of it (`hand` there says what). */
static void lay(double *p, float *out) {
  for (int i = 0; i < 2; i++) {
    const double e = 1e-4, d = far(p);
    Place g;
    EACH(k) {
      const double was = p[k];
      p[k] = was + e;
      g[k] = (far(p) - d) / e;
      p[k] = was;
    }
    const double by = -d / most(dot(g, g), 0.3);
    EACH(k) p[k] += g[k] * by;
  }
  double hand, thumb, web;
  parts(p, &hand, &thumb, &web);
  const double s = least(p[1], m.paddle.end), w = girth(m.paddle.wide, s), t = girth(m.paddle.thick, s);
  Place along, from;
  EACH(k) { along[k] = m.thumb[1][k] - m.thumb[0][k]; from[k] = p[k] - m.thumb[0][k]; }
  out[0] = p[0] / w;
  out[1] = p[1] > s ? s + (p[1] - s) / (w * m.paddle.round) : s;
  out[2] = p[2] / t;
  out[3] = smooth(-0.05, 0.05, hand - thumb);
  out[4] = smooth(0.6, 1.4, dot(from, along) / dot(along, along));
  EACH(k) out[5 + k] = p[k];
}

/** Finds it, on a lattice with `n` steps along the longest side of the box. Says how many points it has, or 0 if there is no room. */
/** The triangles in an order in which a graphics card forgets few of their places before they are asked for again (`nearby` in ../geometry.js). */
static void nearby(int points) {
  enum { KEPT = 16 };
  // What the lattice needed is not needed any more. left: how many triangles of a place are still to come, when: when it was worked out
  // last; mine: the triangles of each place, from `start` on; before: where to go on when it comes to a dead end.
  int *start = cell, *next = start + points + 1, *left = next + points, *when = left + points, *mine = open, *before = open + corners;
  unsigned char *done = seen;
  for (int v = 0; v < points; v++) left[v] = when[v] = 0;
  for (int i = 0; i < corners; i++) left[corner[i]]++;
  start[0] = 0;
  for (int v = 0; v < points; v++) start[v + 1] = (next[v] = start[v]) + left[v];
  for (int i = 0; i < corners; i++) mine[next[corner[i]]++] = i / 3;
  for (int t = 0; t < corners / 3; t++) done[t] = 0;
  int o = 0, time = KEPT + 1, first = 0, deep = 0;
  for (int v = 0; v >= 0;) {
    const int from = o;
    for (int a = start[v]; a < start[v + 1]; a++) {
      const int t = mine[a];
      if (done[t]) continue;
      done[t] = 1;
      EACH(c) {
        const int w = sorted[o++] = corner[t * 3 + c];
        before[deep++] = w;
        left[w]--;
        if (time - when[w] > KEPT) when[w] = time++;
      }
    }
    v = -1;
    int best = -1;
    for (int i = from; i < o; i++) {
      const int w = sorted[i];
      if (!left[w]) continue;
      const int age = time - when[w], good = age + 2 * left[w] <= KEPT ? age : 0;
      if (good > best) { best = good; v = w; }
    }
    while (v < 0 && deep) { const int w = before[--deep]; if (left[w]) v = w; }
    for (; v < 0 && first < points; first++) if (left[first]) v = first;
  }
}

EXPORT("find") int find(int n) {
  enum { SKIN = 2 };
  step = 0;
  EACH(k) step = most(step, m.high[k] - m.low[k]);
  step /= n;
  int all = 1;
  EACH(k) {
    const double steps = (m.high[k] - m.low[k]) / step;
    size[k] = (int)steps + ((int)steps < steps) + 1;
    way[k] = all;
    all *= size[k];
  }
  if (all > CELLS) return 0;
  for (int o = 0; o < all; o++) { value[o] = __builtin_nanf(""); seen[o] = 0; cell[o] = -1; }
  int go[8]; // the eight corners of a cell
  for (int c = 0; c < 8; c++) go[c] = (c & 1) + (c >> 1 & 1) * way[1] + (c >> 2) * way[2];

  // From the middle of his palm straight on until his skin is there, and then all the way round over it.
  static const Place palm = { 0, 0.1, 0 };
  int first = 0;
  EACH(k) first += (int)((palm[k] - m.low[k]) / step + 0.5) * way[k];
  while (at(first + way[2]) < 0) first += way[2];
  waiting = 0;
  look(first);
  while (waiting) {
    const int o = open[--waiting];
    int inside = 0;
    for (int c = 0; c < 8; c++) inside += at(o + go[c]) < 0;
    if (inside == 0 || inside == 8) continue;
    seen[o] = SKIN;
    EACH(k) {
      const int x = o / way[k] % size[k];
      if (x > 0) look(o - way[k]);
      if (x < size[k] - 2) look(o + way[k]);
    }
  }

  // One point in each of these cells: in the middle of all places where his skin crosses its edges.
  static const unsigned char edge[24] = { 0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7 };
  int points = 0;
  for (int o = 0; o < all; o++) {
    if (seen[o] != SKIN) continue;
    if (points == POINTS) return 0;
    Place p = { 0, 0, 0 };
    double crossed = 0;
    for (int e = 0; e < 24; e += 2) {
      const int a = edge[e], b = edge[e + 1];
      const double v = value[o + go[a]], w = value[o + go[b]];
      if ((v < 0) == (w < 0)) continue;
      EACH(k) p[k] += (a >> k & 1) + ((b >> k & 1) - (a >> k & 1)) * (v / (v - w));
      crossed++;
    }
    EACH(k) p[k] = m.low[k] + (o / way[k] % size[k] + p[k] / crossed) * step;
    lay(p, point + points * NUMBERS);
    cell[o] = points++;
  }

  // Between the points of the four cells round an edge that his skin crosses, two triangles that look outwards.
  corners = 0;
  for (int o = 0; o < all; o++) {
    if (cell[o] < 0 || !(o % way[1]) || !(o / way[1] % size[1]) || !(o / way[2])) continue;
    EACH(k) {
      const int in = value[o] < 0, b = way[(k + 1) % 3], c = way[(k + 2) % 3];
      if (in == (value[o + way[k]] < 0)) continue;
      const int q[4] = { cell[o - b - c], cell[o - c], cell[o], cell[o - b] };
      if (q[0] < 0 || q[1] < 0 || q[2] < 0 || q[3] < 0) continue;
      static const unsigned char turn[2][6] = { { 0, 2, 1, 0, 3, 2 }, { 0, 1, 2, 0, 2, 3 } };
      for (int i = 0; i < 6; i++) corner[corners++] = q[turn[in][i]];
    }
  }
  nearby(points);
  return points;
}
