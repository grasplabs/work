// A Soul's head and its fine coat, in one shader: walked towards along each
// pixel until it is hit. Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { BRISTLES } from "./bristles.ts";
import type { Four, Pair, Rgb } from "./numbers.ts";

/** The numbers that say how a Soul stands and feels in one frame. */
export interface Numbers {
  /** Its head: half as wide, half as tall, where it turns, and how deep it is for its width. */
  uHead: Four;
  uTop: number;
  /** Where its head turns to: across, up and round. */
  uTurn: Rgb;
  /** How open its left eye is, and its right. */
  uOpen: Pair;
  uGaze: Pair;
  /** Where its eyes are, and half how wide and tall. */
  uEye: Four;
  uEyeSize: number;
  uEyeForm: Four;
  uLids: Four;
  uFur: number;
  /** How soft the hair past its edge is: 0 at rest. */
  uSoft: number;
  uShow: number;
  uRag: number;
  uSpike: Pair;
  uWaveA: Four;
  uWaveB: Four;
  uWide: Pair;
  uChin: number;
  uTall: number;
  uFlowed: Rgb;
  uFlow: Rgb;
  /** Six colours, crown to chin. */
  uRamp: readonly number[];
  /** Ten soft patches on its body, and their colours. */
  uPatch: readonly number[];
  uPatchColor: readonly number[];
  uGlow: number;
  /** The hairs that stand up on its crown (bristles.ts): how thick, 0 while they are in, and where each goes from and to. */
  uBristles: number;
  uBristle: readonly number[];
  /** What the shader isn't told: how far its body leans, reaches, sags and breathes. */
  uSway: number;
  uReach: Pair;
  uSag: number;
  uBreath: number;
  /** How far it is a ball, 0 to 1, while it comes in as one, and what the shader knows of that. */
  ball?: number;
  /** How far its shape is, how far it has turned, how much it swells, and how high its spikes are. */
  uBall?: Four;
  /** Where its swell rolls to, twice, and its eyes: how large there, and how high. */
  uRoll?: Four;
}

/** How large a ball is, in the shader's own units. */
export const BALL = 0.0875;

/** The numbers the shader takes, in one list: a name, how many numbers it is, and of how many it is a row. */
const numbers: readonly (readonly [
  name: string,
  size: number,
  many?: number,
])[] = [
  ["uAt", 2],
  ["uRes", 2],
  ["uRange", 1],
  ["uHead", 4],
  ["uTop", 1],
  ["uEye", 4],
  ["uShow", 1],
  ["uUnit", 1],
  ["uTurn", 3],
  ["uOpen", 2],
  ["uEyeSize", 1],
  ["uEyeForm", 4],
  ["uLids", 4],
  ["uFur", 1],
  ["uSoft", 1],
  ["uGlow", 1],
  ["uGaze", 2],
  ["uWide", 2],
  ["uTall", 1],
  ["uChin", 1],
  ["uFlowed", 3],
  ["uFlow", 3],
  ["uWaveA", 4],
  ["uWaveB", 4],
  ["uRag", 1],
  ["uSpike", 2],
  ["uBristles", 1],
  ["uBristle", 4, BRISTLES],
  ["uCrown", 1],
  ["uMist", 1],
  ["uCentre", 2],
  ["uTorso", 4],
  ["uFit", 4],
  ["uRamp", 3, 6],
  ["uPatch", 4, 10],
  ["uPatchColor", 3, 10],
  ["uBall", 4],
  ["uRoll", 4],
];
let slot = 0;
let names = "";
/** Where each stands in the list: its name, its first place, how many numbers, how many of them. */
export const packed = numbers.map(([name, size, many = 1]) => {
  const at = slot;
  slot += many;
  const part = [".x", ".xy", ".xyz"][size - 1] ?? "";
  names +=
    many > 1
      ? `#define ${name}(i) U[${at}+(i)]${part}\n`
      : `#define ${name} U[${at}]${part}\n`;
  return { name, at: at * 4, size, many };
});
/** How long the list is. */
export const LIST = slot * 4;

export const HEAD_VERTEX =
  "attribute vec2 a;uniform vec4 Q;void main(){gl_Position=vec4(Q.xy+a*Q.zw,0.,1.);}";
/** With `ball`, what a ball is (arrival/ball.ts), a head that can be one as well. */
export const headShader = (ball = ""): string => `precision highp float;
uniform vec4 U[${slot}];
uniform sampler2D uOutline;
uniform sampler2D uContour;
${names}
#define AT (gl_FragCoord.xy - uAt)
const float BALL = ${BALL};    // the round its spikes were drawn for
const float FILL = 0.92;      // how much of its room a spike takes
const float SOFT = 0.0025;

// The colours: six bands down the head, pushed about by a slow flow.
vec3 rampAt(float along) {
  float t = clamp(along, 0.0, 1.0) * 5.0;
  vec3 color = uRamp(0);
  for (int i = 1; i < 6; i++) color = mix(color, uRamp(i), clamp(t - float(i) + 1.0, 0.0, 1.0));
  return color;
}
vec3 headColour(vec3 local, float rim) {
  float twist = uFlow.z * 0.9 * sin(uFlowed.z * 1.7 - 2.4 * length(local.xy));
  float c = cos(twist), s = sin(twist);
  vec2 at = vec2(c * local.x - s * local.y, s * local.x + c * local.y);
  float slide = 0.2 * (uFlow.x * sin(3.2 * at.x - 3.0 * uFlowed.x + 1.3 * at.y)
    + uFlow.y * sin(3.2 * at.y - 3.0 * uFlowed.y + 1.1 * at.x)
    + 0.35 * sin(uFlowed.z * 1.3 + 2.0 * at.x));
  vec3 color = rampAt((1.0 - at.y) * 0.5 - 0.1 * rim * rim + slide);
  return mix(color, uRamp(5), 0.8 * rim * rim * rim * smoothstep(0.1, -0.8, local.y));
}

float hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float smax(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}
float smin(float a, float b, float k) { return -smax(-a, -b, k); }

// The coat: spikes in rows round it, raised where a wave passes.
vec4 spikeNear(vec3 dir) {
  float gap = uSpike.x;
  float row = floor(asin(clamp(dir.y, -1.0, 1.0)) / gap + 0.5);
  float lat = clamp(row * gap, -1.5708, 1.5708);
  float count = max(floor(6.2832 * cos(lat) / gap + 0.5), 1.0);
  float pace = 6.2832 / count;
  float shift = mod(row, 2.0) * 0.5 * pace;
  float col = floor((atan(dir.z, dir.x) - shift) / pace + 0.5);
  float lon = col * pace + shift;
  return vec4(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon), hash2(vec2(row + 61.0, mod(col, count) + 17.0)));
}
float waveLift(vec3 middle, float own, vec4 wave) {
  float bend = 0.07 * sin(dot(middle, vec3(3.1, -2.3, 1.7)) * 2.0 + 1.3 * wave.w)
    + 0.04 * sin(dot(middle, vec3(-2.2, 4.1, 3.3)) * 2.6);
  float behind = wave.w - dot(middle, wave.xyz) + uRag * (bend + (own - 0.5) * 2.4 * uSpike.x);
  float len = uSpike.y * mix(0.7, 1.1, fract(own * 7.31));
  float up = smoothstep(0.0, 1.5 * uSpike.x + 0.02, behind);
  float down = 1.0 - smoothstep(0.5 * len, len, behind);
  return up * down * (0.75 + 0.25 * exp(-behind / (0.3 * len + 0.02)));
}
float furLift(vec3 middle, float own) {
  float rest = 0.06 + 0.47 * smoothstep(0.005, 0.022, uFur);
  return rest + (1.0 - rest) * max(waveLift(middle, own, uWaveA), waveLift(middle, own, uWaveB));
}
float spikeGap(float across, float above, float tall) {
  if (tall <= 1e-5) return above;
  float wide = 0.5 * FILL * uSpike.x * BALL;
  float side = (across / wide + above / tall - 1.0) * wide * tall / sqrt(wide * wide + tall * tall);
  return min(above, side);
}
vec3 waveAt(vec2 fig) { return normalize(vec3(fig.x * 1.7, (fig.y - uTop + 0.05) * 2.3, 0.5)); }

mat3 turnMatrix(vec3 turn) {
  float cy = cos(turn.x), sy = -sin(turn.x);
  float cp = cos(turn.y), sp = -sin(turn.y);
  float cr = cos(turn.z), sr = sin(turn.z);
  mat3 yaw = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 pitch = mat3(1.0, 0.0, 0.0, 0.0, cp, -sp, 0.0, sp, cp);
  mat3 roll = mat3(cr, sr, 0.0, -sr, cr, 0.0, 0.0, 0.0, 1.0);
  return roll * yaw * pitch;
}

// The head: its outline from a picture, turned round, and what grows on its crown.
float headWidth(float y) {
  float u = mix(0.5, 511.5, clamp((y + uHead.y) / (2.0 * uHead.y), 0.0, 1.0)) / 512.0;
  vec4 texel = texture2D(uOutline, vec2(u, (0.5 + uChin) / 2.0));
  return sqrt((texel.r * 65280.0 + texel.g * 255.0) / 65535.0 * uRange);
}
float depthAt(float y) { return uHead.w * mix(0.96, 1.04, smoothstep(-0.64, 0.43, y / uHead.y)); }
float headSquareSlope(float y) {
  float reach = 0.032 * uHead.y;
  float low = max(y - reach, -uHead.y);
  float high = min(y + reach, uHead.y);
  float a = headWidth(low);
  float b = headWidth(high);
  return (b * b - a * a) / (high - low);
}
vec3 unstretch(vec3 p) { return vec3(p.x, uHead.z + (p.y - uHead.z) / uTall, p.z); }
float headDistance(vec3 p) {
  p = unstretch(p);
  float y = clamp(p.y, -uHead.y, uHead.y);
  float w = headWidth(y);
  float lean = headSquareSlope(y);
  float depth = depthAt(y);
  float r = length(vec2(p.x / uWide.x, p.z / depth));
  float d = (r * r - w * w) / max(sqrt(4.0 * r * r + lean * lean), 1e-4) * min(min(depth, uWide.x), min(uTall, 1.0));
  float past = abs(p.y) - uHead.y;
  return past > 0.0 ? length(vec2(max(d, 0.0), past)) : d;
}
vec3 headNormal(vec3 p) {
  p = unstretch(p);
  float y = clamp(p.y, -uHead.y, uHead.y);
  float depth = depthAt(y);
  vec2 q = vec2(p.x / uWide.x, p.z / depth);
  float reach = 0.054 * uHead.y;
  float drift = (p.z / depthAt(y + reach) - p.z / depthAt(y - reach)) / (2.0 * reach);
  return normalize(vec3(2.0 * q.x / uWide.x, (2.0 * q.y * drift - headSquareSlope(y)) / uTall, 2.0 * q.y / depth));
}
float bud(vec3 p, vec3 r) { return (length(p / r) - 1.0) * min(r.x, min(r.y, r.z)); }
float crest(vec3 p) {
  vec3 q = unstretch(p) / vec3(uHead.x * uWide.x, uHead.y, uHead.x);
  float d = 5.0;
  if (uCrown < 1.5) {
    vec3 a = q - vec3(0.12, 1.04, 0.0);
    a.x += 0.96 * a.y * a.y + 0.29 * a.y;
    d = bud(a, vec3(0.136, 0.37, 0.17));
  } else if (uCrown < 2.5) {
    q.x -= 0.57;
    q.y -= 0.79;
    q.xy = mat2(0.89, -0.45, 0.45, 0.89) * q.xy;
    d = bud(q, vec3(0.45, 0.143, 0.33));
  } else if (uCrown < 3.5) {
    q.x = abs(q.x) - 0.345;
    q.y -= 1.136;
    q.xy = mat2(0.86, -0.51, 0.51, 0.86) * q.xy;
    d = bud(q, vec3(0.465, 0.163, 0.157));
  } else if (uCrown < 4.5) {
    q.x = abs(q.x);
    d = bud(q - vec3(0.85, 0.23, 0.0), vec3(0.43, 0.42, 0.51));
    d = smin(d, bud(q - vec3(0.77, -0.37, 0.0), vec3(0.4, 0.42, 0.51)), 0.16);
    d = smin(d, bud(q - vec3(0.395, 0.69, 0.0), vec3(0.45, 0.44, 0.54)), 0.11);
  } else {
    q.x -= 0.16 * sin(q.y * 4.3);
    d = bud(q - vec3(0.0, 0.84, 0.0), vec3(0.34, 0.61, 0.31));
    d = smin(d, bud(q - vec3(0.56, 0.61, 0.0), vec3(0.23, 0.46, 0.28)), 0.14);
  }
  return d * min(uHead.x, uHead.y);
}
float sculpture(vec3 p) {
  float h = headDistance(p);
  return uCrown > 0.5 ? smin(h, crest(p), 0.013) : h;
}
#define solid sculpture
${ball}
vec3 soulNormal(vec3 p) {
  if (uCrown < 0.5 || crest(p) > 0.016) return headNormal(p);
  vec2 e = vec2(0.001, 0.0);
  return normalize(vec3(sculpture(p + e.xyy) - sculpture(p - e.xyy), sculpture(p + e.yxy) - sculpture(p - e.yxy),
    sculpture(p + e.yyx) - sculpture(p - e.yyx)) + vec3(1e-7));
}

// One eye: the light of it, and the glow round it.
vec2 eye(vec2 at, float side, float open, float aa) {
  vec2 own = uEye.zw * uEyeSize * (1.0 + uEyeForm.w * (side > 0.0 ? 1.0 : -0.4));
  float mean = sqrt(own.x * own.y);
  float lean = -side * uEyeForm.z * open;
  float c = cos(lean), s = sin(lean);
  at = mat2(c, s, -s, c) * at;
  vec2 half_ = vec2(mix(max(own.x, 1.2 * mean), own.x * uEyeForm.x, open), mix(0.16 * mean, own.y * uEyeForm.y, open));
  float round_ = min(half_.x, half_.y);
  vec2 q = abs(at) - half_ + round_;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - round_;
  float awake = smoothstep(0.2, 0.8, open);
  float out_ = side * at.x / own.x;
  float rise = own.y / 1.22;
  float upper = at.y - rise * (mix(2.0, uLids.x, awake) + uLids.y * out_);
  float lower = rise * (uLids.w * out_ - mix(2.0, uLids.z, awake)) - at.y;
  float blend = 0.25 * min(own.x, rise);
  d = smax(smax(d, upper, blend), lower, blend);
  return vec2(1.0 - smoothstep(-aa, aa, d), exp(-max(d, 0.0) / (0.6 * mean)));
}

// The coat on the body, by how far each point is from its outline.
float skin(vec2 bp) { return (texture2D(uContour, vec2(0.5) + vec2(bp.x, -bp.y) / uFit.x).r - 0.5) * uFit.x * 0.25; }
vec4 bodyCoat(vec2 p, float px) {
  if (uFur <= 0.0) return vec4(0.0);
  vec2 uv = AT / uRes;
  vec2 at = vec2(dot(uTorso.xy, uv), dot(uTorso.zw, uv)) + uFit.yz;
  if (any(greaterThan(abs(at - 0.5), vec2(0.49)))) return vec4(0.0);
  vec2 bp = (at - 0.5) * vec2(uFit.x, -uFit.x);
  float bd = skin(bp);
  if (bd >= uFur + 2.0 * px) return vec4(0.0);
  float fade = uFit.w * (1.0 - smoothstep(0.58, 0.84, at.y));
  float alpha = 0.0;
  vec3 color = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 10; i++) {
    vec2 d = vec2(bp.x, bp.y + uTop - 0.24) - uPatch(i).xy;
    float w = exp(-dot(d, d) / (uPatch(i).z * uPatch(i).z));
    color += uPatchColor(i) * w;
    total += w;
  }
  color /= max(total, 1e-5);
  float pitch = uSpike.x * BALL;
  vec3 where = waveAt(p);
  bd += 0.012;
  if (bd > -SOFT) {
    float along = atan(bp.x, bp.y) * 41.380285;
    float one = floor(along + 0.5);
    float tall = uFur * furLift(where, hash2(vec2(one, floor(bp.y * 9.0) + 40.0)));
    float gap = spikeGap(abs(along - one) * pitch, max(bd, 0.0), tall);
    float spike = (1.0 - smoothstep(0.0, 1.2 * px, gap)) * fade * smoothstep(2.0 * px, 5.0 * px, tall);
    color = mix(color, vec3(1.0), mix(0.62, 0.95, clamp(bd / uFur, 0.0, 1.0)));
    alpha = spike * smoothstep(0.0, 1.0, bd / max(tall, 1e-4)) * smoothstep(0.011, 0.024, uFur);
  }
  if (bd < 0.0) {
    vec2 q = bp / pitch;
    float row = floor(q.y / 0.866 + 0.5);
    q.x -= 0.5 * mod(row, 2.0);
    vec2 middle = vec2(floor(q.x + 0.5), row);
    float off = length(vec2(q.x - middle.x, q.y - row * 0.866)) / (0.5 * FILL);
    float lift = furLift(where, hash2(middle + 23.0));
    color = vec3(1.0);
    alpha = fade * 0.6 * uShow * lift * max(1.0 - off, 0.0) * smoothstep(0.0, -2.0 * pitch, bd);
  }
  return vec4(color * alpha, alpha);
}

void main() {
  vec2 p = (AT - 0.5 * uRes) / uUnit - uCentre;
  float px = 1.0 / uUnit;
  mat3 turn = turnMatrix(uTurn);
  float eyeY = uHead.z + (uEye.y - uHead.z) * uTall;
  vec2 eyeLeft = uGaze + vec2(-uEye.x * uWide.x, eyeY);
  vec2 eyeRight = uGaze + vec2(uEye.x * uWide.x, eyeY);
  float eyeClear = 1.1 * max(uEye.z * uEyeForm.x, uEye.w * uEyeForm.y) * uEyeSize + 0.012;
  vec3 pivot = vec3(0.0, uHead.z, 0.0);
#ifdef ROUND
  spin = spinMatrix(uBall.y);
  pivot *= 1.0 - uBall.x;
  eyeLeft.y = eyeRight.y = uGaze.y + mix(eyeY, uRoll.w, uBall.x);
#endif
  vec2 headAt = (pivot * turn - pivot).xy;
  vec4 body = bodyCoat(p, px);
  vec3 paint = body.rgb;
  float alpha = body.a;

  // How far it is to the nearest of the hairs on its crown, and how far along that.
  vec2 hair = vec2(1.0, 0.0);
  if (uBristles > 0.0) for (int i = 0; i < ${BRISTLES}; i++) {
    vec2 from = (vec3(uBristle(i).xy, 0.0) * turn).xy;
    vec2 way = (vec3(uBristle(i).zw, 0.0) * turn).xy - from;
    from = p - vec2(0.0, uHead.z) - from;
    float h = clamp(dot(from, way) / max(dot(way, way), 1e-7), 0.0, 1.0);
    float one = length(from - way * h) - uBristles * (1.0 - h);
    float w = clamp(0.5 + 0.5 * (hair.x - one) / 0.003, 0.0, 1.0);
    hair = vec2(mix(hair.x, one, w) - 0.003 * w * (1.0 - w), mix(hair.y, h, w));
  }

  const float START = 0.38;
  float edge = max(SOFT * 0.6, 1.3 * px);
  vec3 ro = vec3(p - headAt, START);
  float nearest = 1.0;
  bool hit = false;
  vec3 local = vec3(0.0);
  float headAlpha = 0.0;
  float lifted = 0.0;
  float reach = 1.2 * length(vec2(uHead.x * max(uWide.x, 1.04 * uHead.w), uHead.y * max(uTall, 1.0))) + 0.4 * abs(uHead.z) + uFur + 0.04;
  float away = dot(ro.xy, ro.xy);
#ifdef ROUND
  if (uBall.x >= 1.0) {
    vec3 foot;
    vec3 found = ballWalk(spin * (turn * ro), spin * (turn * vec3(0.0, 0.0, -1.0)), max(edge, 1.2 * px), eyeLeft, eyeRight, eyeClear, foot);
    headAlpha = found.x;
    hit = found.x >= 1.0;
    lifted = uShow * (0.3 * found.z + 0.7 * found.y);
    local = foot * spin;
  } else
#endif
  if (away < reach * reach) {
    float t = 0.0;
    vec3 closest = vec3(0.0);
    for (int i = 0; i < 160; i++) {
      local = turn * (ro - vec3(0.0, 0.0, t) - pivot) + pivot;
      float d = solid(local) + edge;
      if (d < nearest) { nearest = d; closest = local; }
      if (d < 0.0004) { hit = true; break; }
      t += max(d * 0.6, 0.008);
      if (t > 2.0 * START) break;
    }
    if (hit) {
      for (int i = 0; i < 3; i++) {
        t += solid(local) + edge;
        local = turn * (ro - vec3(0.0, 0.0, t) - pivot) + pivot;
      }
    } else local = closest;
    headAlpha = hit ? 1.0 : 1.0 - smoothstep(0.0, edge, nearest);
    if (uFur > 0.0 && (hit || nearest < uFur + edge + 2.0 * px)) {
      vec3 dir = normalize(unstretch(local) + 1e-5);
      vec4 near = spikeNear(dir);
      vec3 where = waveAt(p);
      if (hit) {
        float across = length(dir - near.xyz) / (0.5 * FILL * uSpike.x);
        float lift = furLift(where, near.w) * smoothstep(1.0, 1.7, min(length(local.xy - eyeLeft), length(local.xy - eyeRight)) / eyeClear);
        lifted = uShow * lift * max(1.0 - across, 0.0);
      } else {
        float pitch = uSpike.x * BALL;
        float headR = sqrt(uHead.x * uHead.y);
        float along = atan(ro.x, ro.y) * headR / pitch;
        float one = floor(along + 0.5);
        float above = max(nearest - edge, 0.0);
        float tall = uFur * furLift(where, hash2(vec2(one, 77.0)));
        float gap = spikeGap(abs(along - one) * pitch * length(ro.xy) / headR, above, tall);
        float spike = (1.0 - smoothstep(0.0, 1.2 * px, gap)) * (1.0 - body.a) * smoothstep(2.0 * px, 5.0 * px, tall);
        spike *= 1.0 - 0.45 * uSoft;
        if (spike > headAlpha) {
          headAlpha = spike;
          lifted = clamp(above / uFur, 0.0, 1.0);
        }
      }
    }
  }
  vec3 headHalf = vec3(uHead.x, uHead.y, 1.16 * uHead.x);
  float rooted = 0.0;
  if (uBristles > 0.0) {
    // They are behind the head, over the body, and run softly into its outline.
    float hairy = 1.0 - smoothstep(-edge, 0.0, hit ? hair.x : smin(hair.x, nearest - edge, 0.007));
    vec3 at = turn * (vec3(ro.xy, 0.0) - pivot) + pivot;
    paint = mix(headColour(unstretch(at) / headHalf, 0.0), vec3(1.0), 0.25 * hair.y) * hairy + paint * (1.0 - hairy);
    alpha = hairy + alpha * (1.0 - hairy);
    rooted = 1.0 - smoothstep(0.0, 0.03, hair.x);
  }
  if (headAlpha > 0.0) {
    vec3 share = unstretch(local);
    vec3 normal = soulNormal(local);
    vec3 face = local;
    float front = normal.z;
    float size = 1.0;
#ifdef ROUND
    face = spin * local;
    share = mix(share, face, uBall.x);
    normal = normalize(mix(normal, normalize(local + 1e-5), uBall.x));
    front = (spin * normal).z;
    size = mix(1.0, uRoll.z, uBall.x);
#endif
    vec3 n = normal * turn;
    float facing = clamp(n.z, 0.0, 1.0);
    // Near one of its hairs it keeps its full colour, so that the two are one piece.
    float rim = (hit ? 1.0 - facing : 1.0) * (1.0 - rooted);
    float key = clamp(dot(n, normalize(vec3(0.65, 0.76, 0.17))), 0.0, 1.0);
    vec3 light = mix(uRamp(0), vec3(1.0), 0.36);
    vec3 color = headColour(share / headHalf, rim);
    color = mix(color, light, key * key * 0.55);
    color *= 0.91 + 0.09 * n.z;
    color = mix(color, light, (0.16 + uMist * 0.42) * 0.55 * smoothstep(0.36, 1.0, rim));
    color = mix(color, vec3(1.0), 0.6 * lifted);
    float cover = headAlpha;
    if (hit && front > 0.0) {
      vec2 left = eye(face.xy / size - eyeLeft, -1.0, uOpen.x, 1.5 * px / size);
      vec2 right = eye(face.xy / size - eyeRight, 1.0, uOpen.y, 1.5 * px / size);
      float core = max(left.x, right.x);
      color = mix(color, vec3(1.0), clamp(max(left.y, right.y) * uGlow * facing * 0.75, 0.0, 1.0));
      color = mix(color, vec3(1.0), core);
      headAlpha = max(headAlpha, core);
    }
    paint = color * headAlpha + paint * (1.0 - cover);
    alpha = headAlpha + alpha * (1.0 - cover);
  }
  gl_FragColor = vec4(paint, alpha);
}`;
