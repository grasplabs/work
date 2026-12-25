// The skin of a Soul, all of it at once: where every place on him is, which way is out there, and which way is round him.
//
// It is made of rings, one over the other. JavaScript works out what is known of every ring and of every way round him (`ring`
// and `side` in ../shapes.js), writes that where rings(), sides() and balls() say, calls weave(), and reads his skin where skin()
// says. `lay` here is `lay` in ../shapes.js and `weave` here is `weave` in ../geometry.js: the same sums in the same order, so
// that what comes out is the same to the last bit. Only here every loop runs over a whole ring, and the compiler makes it do two
// places at a time (SIMD). ../../tools/core.test.mjs holds the two against each other.
//
// Compiled by build.mjs, without any library: nothing here asks for memory, and nothing is remembered from one call to the next.

#define EXPORT(name) __attribute__((export_name(name)))

enum { MOST = 192, HIGH = 128, BALLS = 32 }; // room for so many places round him, so many rings, and so many balls

// One number for every place of a ring. The last place stands once more before the first and the first after the last, so that
// everybody has a neighbour.
typedef double Row[MOST + 2];
typedef struct { Row x, y, z; } Places;

typedef struct {
  double half, high;   // half his width there, and at what height that is
  double deep;         // how deep his folds are
  double fore;         // how far his belly comes forward
  double across, back; // where the middle of the ring lies
  double round;        // how much of his balls shows
} Ring;
typedef struct { double s, c, far, fold; } Side; // the way there (sine and cosine), how far out his skin is, where in a fold
typedef struct { double x, y, z, big; } Ball;

static Ring ring[HIGH + 1];
static Side side[MOST];
static Ball ball[BALLS];
static float skin[(MOST + 1) * (HIGH + 1) * 9];

EXPORT("rings") Ring *rings(void) { return ring; }
EXPORT("sides") Side *sides(void) { return side; }
EXPORT("balls") Ball *balls(void) { return ball; }
EXPORT("skin") float *skin_(void) { return skin; }
/** Whether there is room for him. If not, JavaScript has to do it. */
EXPORT("fits") int fits(int nu, int nv, int many) { return nu <= MOST && nv <= HIGH && many <= BALLS; }

static inline double least(double a, double b) { return a < b ? a : b; }
static inline double most(double a, double b) { return a > b ? a : b; }
static inline double root(double a) { return __builtin_sqrt(a); }

/** The larger of two, without an edge where the one takes over from the other: `k` is how far they run into each other. */
static inline double melted(double a, double b, double k) {
  double h = most(k - __builtin_fabs(a - b), 0) / k;
  return most(a, b) + h * h * k * 0.25;
}

#define EACH for (int i = 0; i < n; i++)

/**
 * From his axis at height `high`, going the ways x, y, z: `far` is how far out his skin is, and further where a ball stands out
 * of it. level: none of these ways goes up or down.
 */
static void through(double *restrict far, const double *restrict x, const double *restrict y, const double *restrict z, double high, int level, int n, int many, double melt) {
  for (const Ball *b = ball; b < ball + many; b++) {
    const double bx = b->x, by = b->y - high, bz = b->z, big = b->big;
    if (level && by * by >= big * big) continue; // the whole ball is over this ring, or under it
    const double rest = big * big - bx * bx - by * by - bz * bz;
    EACH {
      double on = bx * x[i] + by * y[i] + bz * z[i];
      double q = rest + on * on;
      double out = melted(far[i], on + root(most(q, 0)), melt);
      far[i] = ((q > 0) & (on > 0)) ? out : far[i];
    }
  }
}

/** The places of ring `j`. solid: his balls stand out from his middle to all sides, as on a head, and not from his axis. */
static void lay(Places *p, int j, int nu, double depth, int many, double melt, int solid) {
  static Row s, c, r, far, wx, wy, wz, none;
  const Ring *g = &ring[j];
  const int n = (nu + 1) & ~1; // two at a time: one too many does no harm
  double *restrict x = p->x + 1, *restrict y = p->y + 1, *restrict z = p->z + 1;
  EACH { s[i] = side[i].s; c[i] = side[i].c; }
  EACH r[i] = g->half * side[i].far * (1 + g->deep * side[i].fold);
  if (many && !solid) {
    EACH far[i] = r[i];
    through(far, s, none, c, g->high, 1, n, many, melt);
    EACH r[i] += (far[i] - r[i]) * g->round;
  }
  EACH x[i] = s[i] * r[i] + g->across;
  EACH y[i] = g->high;
  EACH z[i] = c[i] * r[i] * depth + g->fore * (0.5 + 0.5 * c[i]) * least(1, r[i] * 1.6) + g->back;
  if (many && solid) {
    EACH {
      double l = root(x[i] * x[i] + y[i] * y[i] + z[i] * z[i]);
      l = l > 0 ? l : 1e-9;
      wx[i] = x[i] / l;
      wy[i] = y[i] / l;
      wz[i] = z[i] / l;
      far[i] = l;
    }
    through(far, wx, wy, wz, 0, 0, n, many, melt);
    EACH x[i] = wx[i] * far[i];
    EACH y[i] = wy[i] * far[i];
    EACH z[i] = wz[i] * far[i];
  }
  double *all[3] = { p->x, p->y, p->z };
  for (int k = 0; k < 3; k++) {
    all[k][0] = all[k][nu];
    all[k][nu + 1] = all[k][1];
  }
}

/** All of him: nine numbers for each of (nu + 1) times (nv + 1) places, the place, the way out and the way round. */
EXPORT("weave") void weave(int nu, int nv, double depth, int many, double melt, int solid) {
  static Places kept[3]; // only three rings are needed at a time: the one under it, itself, and the one over it
  static Row nx, ny, nz, tx, ty, tz;
  const int n = (nu + 1) & ~1;
  float *o = skin;
  for (int j = 0; j <= nv; j++) {
    // The ring over this one, and before the first of all that one itself.
    for (int k = j ? j + 1 : 0; k <= j + 1 && k <= nv; k++) lay(&kept[k % 3], k, nu, depth, many, melt, solid);
    // At his two ends all of a ring is one point: there it goes by the ring next to it.
    const Places *own = &kept[j % 3], *here = &kept[(j < 1 ? 1 : j < nv ? j : nv - 1) % 3];
    const Places *over = &kept[(j < nv ? j + 1 : nv) % 3], *under = &kept[(j > 0 ? j - 1 : 0) % 3];
    EACH {
      // From one neighbour to the other, round him and up him. What stands at right angles to both is the way out.
      double ux = here->x[i + 2] - here->x[i], uy = here->y[i + 2] - here->y[i], uz = here->z[i + 2] - here->z[i];
      double vx = over->x[i + 1] - under->x[i + 1], vy = over->y[i + 1] - under->y[i + 1], vz = over->z[i + 1] - under->z[i + 1];
      double x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      double a = root(x * x + y * y + z * z), b = root(ux * ux + uy * uy + uz * uz);
      a = 1 / (a > 0 ? a : 1e-12);
      b = 1 / (b > 0 ? b : 1e-12);
      nx[i] = x * a; ny[i] = y * a; nz[i] = z * a;
      tx[i] = ux * b; ty[i] = uy * b; tz[i] = uz * b;
    }
    for (int i = 0; i <= nu; i++, o += 9) {
      const int k = i < nu ? i : 0; // the last place of a ring is the first again
      o[0] = own->x[i + 1]; o[1] = own->y[i + 1]; o[2] = own->z[i + 1];
      o[3] = nx[k]; o[4] = ny[k]; o[5] = nz[k];
      o[6] = tx[k]; o[7] = ty[k]; o[8] = tz[k];
    }
  }
}

/**
 * The skin that was woven last with only every k-th place of it, both ways, for whoever is small: `thinned` in ../geometry.js, where it is said why
 * each place that stays goes out a little. Says where it lies; the next one is written over it.
 */
static float few[(MOST / 2 + 1) * (HIGH / 2 + 1) * 9];
EXPORT("thin") float *thin(int nu, int nv, int k) {
  const int wide = nu / k, high = (nv + k - 1) / k, row = (nu + 1) * 9;
  int q = 0;
  for (int r = 0; r <= high; r++) {
    const int j = r * k < nv ? r * k : nv, first = q;
    for (int i = 0; i < nu; i += k) {
      const float *o = skin + j * row + i * 9;
      const double nx = o[3], ny = o[4], nz = o[5], own = o[0] * nx + o[1] * ny + o[2] * nz;
      double more = 0;
      for (int way = 0; way < 4 && j > 0 && j < nv; way++) {
        const int n = way == 2 ? (j + k < nv ? j + k : nv) - j : k;
        double sum = 0;
        for (int m = 1; m <= n; m++) {
          const float *p = way == 0 ? skin + j * row + (i + m) % nu * 9 : way == 1 ? skin + j * row + (i + nu - m) % nu * 9 : way == 2 ? o + m * row : o - m * row;
          const double at = p[0] * nx + p[1] * ny + p[2] * nz - own;
          sum += m < n ? at : at * (1 - n) / 2;
        }
        more += sum / n;
      }
      more /= 2;
      few[q] = o[0] + nx * more;
      few[q + 1] = o[1] + ny * more;
      few[q + 2] = o[2] + nz * more;
      for (int n = 3; n < 9; n++) few[q + n] = o[n];
      q += 9;
    }
    for (int n = 0; n < 9; n++, q++) few[q] = few[first + n];
    if (j == 0 || j == nv) {
      const int step = j ? -row : row, n = j ? j - (r - 1) * k : k;
      double nx = 0, ny = 0, nz = 0, more = 0;
      for (int i = 0; i < nu; i += k) {
        const float *o = skin + j * row + i * 9;
        nx += o[3];
        ny += o[4];
        nz += o[5];
      }
      double l = root(nx * nx + ny * ny + nz * nz);
      if (l == 0) l = 1;
      nx /= l;
      ny /= l;
      nz /= l;
      for (int i = 0; i < nu; i += k) {
        const float *o = skin + j * row + i * 9;
        for (int m = 1; m <= n; m++) {
          const float *p = o + m * step;
          const double at = ((double)p[0] - o[0]) * nx + ((double)p[1] - o[1]) * ny + ((double)p[2] - o[2]) * nz;
          more += (m < n ? at : at * (1 - n) / 2) / n / wide;
        }
      }
      for (int o = first; o < q; o += 9) {
        few[o] += nx * more;
        few[o + 1] += ny * more;
        few[o + 2] += nz * more;
      }
    }
  }
  return few;
}

/** Which three places make a triangle, for all of them, where his skin will be. Says how many numbers that is. In strips: geometry.js says why. */
#define STRIP 6
EXPORT("mesh") int mesh(int nu, int nv) {
  unsigned short *o = (unsigned short *)skin;
  for (int from = 0; from < nu; from += STRIP) for (int j = 0; j < nv; j++) {
    for (int i = from; i < nu && i < from + STRIP; i++) {
      const int a = j * (nu + 1) + i, b = a + nu + 1;
      if (j > 0) { *o++ = a; *o++ = a + 1; *o++ = b + 1; }
      if (j < nv - 1) { *o++ = a; *o++ = b + 1; *o++ = b; }
    }
  }
  return o - (unsigned short *)skin;
}
