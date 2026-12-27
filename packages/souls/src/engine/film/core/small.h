// Small maths, for whatever is in here (../math.js).
#define EXPORT(name) __attribute__((export_name(name)))
#define HANDED_IN(name) __attribute__((import_module("Math"), import_name(name))) // by JavaScript
#define ONCE static __attribute__((noinline)) // asked for in many places: written into each of them it would be three times as much to load
#define PI 3.141592653589793

typedef struct { double x, y, z; } V;    // a place, or a way
typedef struct { double x, y, z, w; } Q; // a turn

static inline double least(double a, double b) { return a < b ? a : b; }
static inline double most(double a, double b) { return a > b ? a : b; }
static inline double size_of(double a) { return __builtin_fabs(a); }
static inline double root(double a) { return __builtin_sqrt(a); }
static inline double sq(double a) { return a * a; }
static inline double between(double x, double a, double b) { return x < a ? a : x > b ? b : x; }
static inline double clamp(double x) { return between(x, 0, 1); }
static inline double mix(double a, double b, double t) { return a + (b - a) * t; }
ONCE double smooth(double a, double b, double x) { const double t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }

static inline V v(double x, double y, double z) { return (V){ x, y, z }; }
static inline V add(V a, V b) { return v(a.x + b.x, a.y + b.y, a.z + b.z); }
static inline V sub(V a, V b) { return v(a.x - b.x, a.y - b.y, a.z - b.z); }
static inline V mul(V a, double s) { return v(a.x * s, a.y * s, a.z * s); }
static inline V mad(V a, V b, double s) { return v(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s); }
static inline double dot(V a, V b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline V cross(V a, V b) { return v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
static inline double len(V a) { return root(dot(a, a)); }
ONCE V unit(V a) { double l = len(a); if (l == 0) l = 1e-9; return v(a.x / l, a.y / l, a.z / l); }
static inline V lerp3(V a, V b, double t) { return v(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.z, b.z, t)); }

/** A line of radii from shoulder to wrist: one smooth curve past all of them. */
ONCE double along(const double *t, double at) {
  const double x = clamp(at) * 4;
  const int i = least(3, (int)x);
  const double f = x - i, b = t[i], c = t[i + 1];
  const double p = i > 0 ? (c - t[i - 1]) / 2 : c - b, q = i < 3 ? (t[i + 2] - b) / 2 : c - b;
  return b + f * (p + f * (3 * (c - b) - 2 * p - q + f * (2 * (b - c) + p + q)));
}
