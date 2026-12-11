import type {
  BackdropDither,
  BackdropPattern,
  BackdropScene,
  BackdropTone,
} from "@grasp-os/shared/backdrop";
import {
  ditherPatterns,
  ditherTones,
  isScene,
} from "@grasp-os/shared/backdrop";
// The scenes and the dithers behind Chat's start, as #2503's library draws
// them with WebGL: a scene a picture dithered all over from night to lime,
// a dither a field of silk set as ink by Bayer's threshold, in a pattern and
// a colour. Its stops are Damsko's brand colours. Loaded only when a
// backdrop first comes into view (field.tsx).
import { durations } from "@grasp-os/ui/lib/tokens.values";

import { nothingDrawn } from "./drawing.ts";
import type { DrawOptions, Drawing } from "./drawing.ts";

const VERTEX = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const COMMON = `
precision highp float;
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_lamp;
// How many CSS pixels one of the canvas's pixels is.
uniform float u_cell;
// The dither's pattern (0 for none) and tone.
uniform float u_pattern;
uniform float u_tone;
// A scene's picture: its light, its size, the part of it kept when it is
// cropped to fill the field, and its grade (gamma, gain, sway, drift).
uniform sampler2D u_image;
uniform vec2 u_imageRes;
uniform vec2 u_focus;
uniform vec4 u_grade;
// 1 where the picture is drawn as its negative.
uniform float u_invert;
// How far the picture has arrived, 0 to 1: it comes up from night as arrive.in fades content in.
uniform float u_arrive;
// The light's seven stops, night to paper, read from the tokens (light-night to light-paper).
uniform vec3 u_palette[7];
// A flat tone's colour and strength, read from its token (backdrop-tone-*), in this scheme.
uniform vec4 u_flat;
// What stands on a scene, in the canvas's pixels from its foot (left, bottom, right, top), and 1
// where there is something: a preview tile's scene is kept dark under it, so its words read.
uniform vec4 u_clear;
uniform float u_hasClear;
varying vec2 v_uv;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}
float silk(vec2 p, float t) {
  vec2 q = vec2(fbm(p + vec2(0.0, t * 0.05)), fbm(p + vec2(5.2, 1.3) - t * 0.04));
  vec2 r = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + t * 0.06),
                fbm(p + 3.0 * q + vec2(8.3, 2.8) - t * 0.05));
  return fbm(p + 3.0 * r);
}
vec3 palette(float t) {
  t = clamp(t, 0.0, 1.0) * 6.0;
  vec3 c = mix(u_palette[0], u_palette[1], clamp(t, 0.0, 1.0));
  c = mix(c, u_palette[2], clamp(t - 1.0, 0.0, 1.0));
  c = mix(c, u_palette[3], clamp(t - 2.0, 0.0, 1.0));
  c = mix(c, u_palette[4], clamp(t - 3.0, 0.0, 1.0));
  c = mix(c, u_palette[5], clamp(t - 4.0, 0.0, 1.0));
  return mix(c, u_palette[6], clamp(t - 5.0, 0.0, 1.0));
}
// The ordered dither's threshold for a cell, 0 to 1: Bayer's 8 by 8.
float bayer2(vec2 a) {
  a = floor(a);
  return fract(a.x / 2.0 + a.y * a.y * 0.75);
}
float bayer4(vec2 a) {
  return bayer2(0.5 * a) * 0.25 + bayer2(a);
}
float bayer8(vec2 a) {
  return bayer4(0.5 * a) * 0.25 + bayer2(a);
}
// How much of a cell at "fc" is ink, 0 or 1, for the dither's pattern
// where the kind's light is "t" (0 to 1): the light against Bayer's
// threshold for the cell, as Capy's chat does it (Paper's Dithering
// shader), so where the light is full the cells stand shoulder to
// shoulder, where there is none the page is bare, and between them the
// dither shows. In CSS pixels, as the canvas is.
float shapeOf(vec2 fc, float t) {
  // Bayer: whole 3px cells.
  if (u_pattern < 1.5) {
    return step(bayer8(floor(fc / 3.0)) + 0.002, t);
  }
  // Grid: 2px dots on a 4px grid.
  if (u_pattern < 2.5) {
    vec2 p = fract(fc / 4.0) * 4.0;
    float mark = step(p.x, 2.0) * step(p.y, 2.0);
    return mark * step(bayer8(floor(fc / 4.0)) + 0.002, t);
  }
  // Both: 2px dots in the 3px cells, a pixel apart.
  vec2 p = fract(fc / 3.0) * 3.0;
  float mark = step(p.x, 2.0) * step(p.y, 2.0);
  return mark * step(bayer8(floor(fc / 3.0)) + 0.002, t);
}
// The ink's colour and how strong it is laid. One flat colour, faint, so
// a full field reads as a tint (sea, pine, mint, lime or evergreen: u_flat,
// from the tokens, with a dark value where it needs one); or a
// run of the glass's greens, laid at full strength, as a northern light:
// never darker than pine, so it stays green and never greys. The run is
// the palette's, a sixth apart: pine at 0.33, mint, sea, lime at 0.83.
// Dark edge: pine at the window's edge to lime by the middle. Light edge:
// lime at the edge to pine inside, as the glass ran. Aurora: by the kind's
// own light, pine where it is fullest to lime at its fringes, a little
// deeper towards the edge.
vec4 toneOf(float light) {
  if (u_tone < 4.5) {
    return u_flat;
  }
  // How far out the cell is, along the canvas's own mask (styles.dithered):
  // 0 where the dither starts to show, 1 where it shows whole.
  float r = length(vec2((v_uv.x - 0.5) / 1.5, (v_uv.y + 0.1) / 1.35));
  float out_ = smoothstep(0.46, 0.9, r);
  if (u_tone < 5.5) {
    return vec4(palette(mix(0.8, 0.34, out_)), 0.9);
  }
  if (u_tone < 6.5) {
    return vec4(palette(mix(0.36, 0.84, out_)), 0.9);
  }
  return vec4(palette(clamp(mix(0.86, 0.4, light) - out_ * 0.08, 0.34, 0.86)), 0.9);
}
// What a dither draws: its light as ink in the pattern and colour, clear
// elsewhere so the page's own ground shows. It covers the whole field and
// runs on behind what stands on the page; how it thins towards the middle
// is the canvas's mask (styles.dithered), in strength, never in how many
// cells there are.
vec4 finish(float light) {
  float lit = clamp(light, 0.0, 1.0);
  vec4 tone = toneOf(lit);
  float on = shapeOf(gl_FragCoord.xy, lit);
  float alpha = on * tone.a;
  vec3 colour = tone.rgb * alpha;
  // The runs stand on green, as the glass's deep greens stood by its
  // lighter ones: between their cells, where the kind has any light,
  // lies the same colour drawn towards mint, so a thin field of deep cells
  // reads as green, not as grey on the page.
  if (u_tone > 4.5) {
    vec3 under = mix(tone.rgb, vec3(0.129, 0.871, 0.643), 0.72);
    float underAlpha = (1.0 - on) * smoothstep(0.02, 0.4, lit) * 0.45;
    colour += under * underAlpha;
    alpha += underAlpha;
  }
  return vec4(colour, alpha);
}
vec2 field() {
  return (v_uv - 0.5) * vec2(u_res.x / u_res.y, 1.0);
}
`;

/** A scene's picture and how it is graded. */
interface Picture {
  /** The part kept when it is cropped to fill the field, 0 to 1 each way, from the top left. */
  focus: readonly [number, number];
  /** Over 1 deepens its darks, under 1 lifts them. */
  gamma: number;
  gain: number;
  /** Drawn as its negative: for a picture of a light sky, which is to be night. */
  invert: boolean;
  /** How far it sways, as a part of its width. */
  sway: number;
  /** How much the silk's light takes from it and gives to it, 0 to 1. */
  drift: number;
}

// A scene: the picture, filling the field (a little larger, so it can sway), its light graded, the
// silk's light drifting through it, dimmer round the middle where the page's words stand, then
// every cell set to one of the two greens its light lies between, by Bayer's threshold.
const PICTURE = `
void main() {
  float aspect = u_res.x / u_res.y;
  float imageAspect = u_imageRes.x / u_imageRes.y;
  vec2 crop = aspect > imageAspect
    ? vec2(1.0, imageAspect / aspect)
    : vec2(aspect / imageAspect, 1.0);
  crop *= 0.94;
  vec2 focus = vec2(u_focus.x, 1.0 - u_focus.y);
  vec2 uv = (v_uv - 0.5) * crop + 0.5 + (focus - 0.5) * (1.0 - crop);
  vec2 p = v_uv * vec2(aspect, 1.0);
  vec2 sway = vec2(
    fbm(p * 2.2 + vec2(0.0, u_time * 0.02)),
    fbm(p * 2.2 + vec2(5.2, 1.3) - u_time * 0.017)
  ) - 0.5;
  uv += sway * u_grade.z;
  uv.x += 0.012 * sin(u_time * 0.03);
  float lum = texture2D(u_image, clamp(uv, 0.0, 1.0)).r;
  lum = mix(lum, 1.0 - lum, u_invert);
  float tone = pow(lum, u_grade.x) * u_grade.y;
  tone *= u_arrive;
  float light = silk(p * 1.1, u_time * 0.7);
  tone *= 1.0 + u_grade.w * (smoothstep(0.25, 0.75, light) - 0.5) * 2.0;
  vec2 mid = (v_uv - vec2(0.5, 0.53)) * vec2(min(aspect, 1.8) * 0.8, 1.9);
  tone *= mix(0.42, 1.0, smoothstep(0.12, 0.62, length(mid)));
  // Under what stands on it the scene stays at most this light (Damsko: so a title over a
  // bright band in a narrow window still reads), easing back to itself a little way off.
  if (u_hasClear > 0.5) {
    vec2 fc = gl_FragCoord.xy;
    vec2 off = max(max(u_clear.xy - fc, fc - u_clear.zw), 0.0);
    float away = smoothstep(0.0, 16.0, length(off));
    tone = mix(min(tone, 0.3), tone, away);
  }
  const float steps = 5.0;
  float q = floor(clamp(tone, 0.0, 1.0) * steps + bayer8(gl_FragCoord.xy)) / steps;
  gl_FragColor = vec4(palette(q * 0.86), 1.0);
}`;

const sceneOf = (picture: Picture) => ({ picture, source: PICTURE });

const KINDS: Record<
  BackdropScene | BackdropDither,
  { picture?: Picture; source: string }
> = {
  // The Cosmic Cliffs of the Carina Nebula (NASA, ESA, CSA, STScI; James
  // Webb Space Telescope, 2022): ridges of gas under a field of stars.
  cliffs: sceneOf({
    focus: [0.5, 0.5],
    gamma: 0.85,
    gain: 1.2,
    invert: false,
    sway: 0.014,
    drift: 0.4,
  }),
  // The Great Wave off Kanagawa (Katsushika Hokusai, about 1831), as its
  // negative: the sky is night and the wave's body carries the light.
  wave: sceneOf({
    focus: [0.35, 0.45],
    gamma: 1.5,
    gain: 1.15,
    invert: true,
    sway: 0.02,
    drift: 0.3,
  }),
  // A northern light from orbit, over Manicouagan's ring (NASA).
  aurora: sceneOf({
    focus: [0.5, 0.4],
    gamma: 1.25,
    gain: 1.25,
    invert: false,
    sway: 0.018,
    drift: 0.45,
  }),
  // The Starry Night (Vincent van Gogh, 1889).
  starry: sceneOf({
    focus: [0.5, 0.35],
    gamma: 1.6,
    gain: 1.3,
    invert: false,
    sway: 0.022,
    drift: 0.3,
  }),
  // Fine Wind, Clear Morning (Katsushika Hokusai, about 1831): Fuji under
  // a mackerel sky.
  fuji: sceneOf({
    focus: [0.6, 0.5],
    gamma: 1.7,
    gain: 1.1,
    invert: false,
    sway: 0.012,
    drift: 0.35,
  }),
  // Wanderer above the Sea of Fog (Caspar David Friedrich, about 1818).
  wanderer: sceneOf({
    focus: [0.5, 0.42],
    gamma: 1.8,
    gain: 1.1,
    invert: false,
    sway: 0.012,
    drift: 0.45,
  }),
  // Dusk: the far side of the silk's broad folds.
  dusk: {
    source: `
void main() {
  vec2 p = field() * 1.4;
  float broad = smoothstep(0.3, 0.7, silk(p * 0.45 + 4.0, u_time));
  gl_FragColor = finish(1.0 - broad);
}`,
  },
  // Dots: finer folds of the same silk.
  dots: {
    source: `
void main() {
  vec2 p = field() * 1.4;
  gl_FragColor = finish(smoothstep(0.34, 0.7, silk(p * 2.3 + 9.0, u_time)));
}`,
  },
  // Door: the login's glass door. A wave of light rolling behind reeded
  // glass, every flute a lens, the pointer a lamp behind it; dim in the
  // middle, where the page's words stand.
  door: {
    source: `
float waveAt(vec2 p) {
  vec2 a = p / u_res.y;
  float sway = 0.2 * sin(a.y * 2.4 + u_time * 0.35) + 0.12 * (noise(a * 2.0 + u_time * 0.05) - 0.5);
  float u = p.x / u_res.x + sway - u_time * 0.075;
  float crest = 0.5 + 0.5 * cos(6.28318 * u);
  return pow(crest, 5.0) + 0.16 * pow(crest, 1.6);
}
void main() {
  float width = 30.0 / u_cell;
  float px = gl_FragCoord.x;
  float f = fract(px / width);
  float centre = (floor(px / width) + 0.5) * width;
  vec2 seen = vec2(centre + (f - 0.5) * width * 5.0, gl_FragCoord.y);
  float light = waveAt(seen);
  vec2 d = (seen - u_lamp) / u_res.y;
  light += exp(-dot(d, d) / 0.02) * 0.75;
  vec2 g = (v_uv - 0.5) * vec2(u_res.x / u_res.y, 1.0);
  float clear = smoothstep(0.14, 0.6, length(g * vec2(0.72, 1.0)));
  light *= mix(0.16, 1.0, clear);
  gl_FragColor = finish(light);
}`,
  },
};

/** A shader of `type` from `source`, sent to be compiled; whether it did shows when its program links. */
const compile = (
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null => {
  const shader = gl.createShader(type);
  if (shader === null) {
    return null;
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
};

/** A program of `source` over the shared parts, sent to be linked, not yet asked whether it has: asking waits for it. */
const linking = (
  gl: WebGLRenderingContext,
  { source }: { source: string }
): WebGLProgram | null => {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, COMMON + source);
  const program = gl.createProgram();
  if (vertex === null || fragment === null || program === null) {
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  return program;
};

/** `program` once it has linked, with the one quad it draws on; none where it didn't. */
const linked = (
  gl: WebGLRenderingContext,
  program: WebGLProgram | null
): WebGLProgram | null => {
  if (
    program === null ||
    gl.getProgramParameter(program, gl.LINK_STATUS) !== true
  ) {
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );
  const position = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  return program;
};

/** The linked program of `kind`, with the one quad it draws on; none where WebGL won't. */
const programOf = (
  gl: WebGLRenderingContext,
  kind: BackdropScene | BackdropDither
): WebGLProgram | null => linked(gl, linking(gl, KINDS[kind]));

/**
 * A program of the scenes' own: `source`'s main over the same light, noise, silk, palette and
 * Bayer's threshold the scenes are drawn with, linked, with the one quad it draws on; none where
 * WebGL won't. The plan's story draws its pictures with it (onboarding/plan-pictures.tsx).
 */
export const sceneProgram = (
  gl: WebGLRenderingContext,
  source: string
): WebGLProgram | null => linked(gl, linking(gl, { source }));

/**
 * How long a frame is. A scene is a ninth of the field's pixels and cheap, at twenty a second; a
 * dither is every CSS pixel of it through the silk, and its clock runs slow, so fifteen a second
 * shows all of its motion at half the cost of thirty.
 */
export const sceneFrameMs = 1000 / 20;
const ditherFrameMs = 1000 / 15;

/** How large a scene's cell is, in CSS pixels, as Capy's dither's is. */
export const sceneCell = 3;

/** How much slower a dither's clock runs than a scene's. */
const ditherPace = 0.3;

/** Where the shader's clock starts, so the first picture is already a settled one. */
const startAt = 8;

/** How fast the door's lamp eases towards the pointer, per second. */
const lampPull = 1.6;

/** The light's seven stops, night to paper: the tokens the scenes and the runs are drawn in. */
export const stops = [
  "night",
  "ink",
  "pine",
  "mint",
  "sea",
  "lime",
  "paper",
].map((stop) => `--damsko-brand-${stop}`);

/** A CSS colour as sRGB, 0 to 1 with its alpha, as a 2D canvas paints it. */
export const rgbaOf = (() => {
  const known = new Map<string, readonly [number, number, number, number]>();
  return (colour: string): readonly [number, number, number, number] => {
    const kept = known.get(colour);
    if (kept !== undefined) {
      return kept;
    }
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (ctx === null) {
      return [0, 0, 0, 0];
    }
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
    // getImageData gives the channels as they were before the alpha was laid on.
    const found = [r / 255, g / 255, b / 255, a / 255] as const;
    known.set(colour, found);
    return found;
  };
})();

/** The program `kind` draws with on `gl`, and where its uniforms are. */
interface Gpu {
  at: (name: string) => WebGLUniformLocation | null;
  res: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  lamp: WebGLUniformLocation | null;
  cell: WebGLUniformLocation | null;
  pattern: WebGLUniformLocation | null;
  tone: WebGLUniformLocation | null;
  palette: WebGLUniformLocation | null;
  flat: WebGLUniformLocation | null;
  clear: WebGLUniformLocation | null;
  hasClear: WebGLUniformLocation | null;
}

/**
 * Links `kind`'s program on `gl` and sets what stays the same between pictures: a scene's picture
 * (night until `image` has come, or as the browser gave it back after losing the context) and its
 * grade. None where WebGL won't draw it.
 */
const setUp = (
  gl: WebGLRenderingContext,
  kind: BackdropScene | BackdropDither,
  image: HTMLImageElement | undefined
): Gpu | undefined => {
  const program = programOf(gl, kind);
  if (program === null) {
    return undefined;
  }
  const at = (name: string) => gl.getUniformLocation(program, name);
  const { picture } = KINDS[kind];
  if (picture !== undefined) {
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (image === undefined) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        1,
        1,
        0,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        new Uint8Array([picture.invert ? 255 : 0])
      );
    } else {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        image
      );
    }
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    }
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
      gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
    }
    gl.uniform1i(at("u_image"), 0);
    gl.uniform2f(
      at("u_imageRes"),
      image?.naturalWidth ?? 1,
      image?.naturalHeight ?? 1
    );
    gl.uniform2f(at("u_focus"), picture.focus[0], picture.focus[1]);
    gl.uniform4f(
      at("u_grade"),
      picture.gamma,
      picture.gain,
      picture.sway,
      picture.drift
    );
    gl.uniform1f(at("u_invert"), picture.invert ? 1 : 0);
    gl.uniform1f(at("u_arrive"), image === undefined ? 0 : 1);
  }
  return {
    at,
    res: at("u_res"),
    time: at("u_time"),
    lamp: at("u_lamp"),
    cell: at("u_cell"),
    pattern: at("u_pattern"),
    tone: at("u_tone"),
    palette: at("u_palette"),
    flat: at("u_flat"),
    clear: at("u_clear"),
    hasClear: at("u_hasClear"),
  };
};

/** Draws the shader backdrop `kind` on `element` (a dither with its pattern and tone), run and held by Backdrop. */
export const startShader = (
  element: HTMLCanvasElement,
  kind: BackdropScene | BackdropDither,
  dither: { pattern: BackdropPattern; tone: BackdropTone },
  options: DrawOptions & {
    /** Where the scene pictures are served from: a folder URL ending in a slash. */
    scenes: string;
    /** A small window (a preview tile): the small picture (<kind>.small.jpg), a fifth the weight. */
    small?: boolean;
  }
): Drawing => {
  const scene = isScene(kind);
  const { picture } = KINDS[kind];
  // As the shader numbers them: patterns from 1, none for a scene.
  const pattern = scene ? 0 : ditherPatterns.indexOf(dither.pattern) + 1;
  const tone = scene ? 0 : ditherTones.indexOf(dither.tone);
  // Kept between frames: it is drawn only every other frame or so, and a frame it isn't drawn on
  // would otherwise show nothing.
  const gl = element.getContext("webgl", {
    alpha: !scene,
    antialias: false,
    preserveDrawingBuffer: true,
  });
  if (gl === null) {
    return nothingDrawn;
  }
  // A scene's picture, once it has come: given to the program again if the context is restored.
  let image: HTMLImageElement | undefined;
  let gpu = setUp(gl, kind, image);
  if (gpu === undefined) {
    return nothingDrawn;
  }
  const loading = picture === undefined ? undefined : new Image();
  const { still } = options;
  // A scene: one canvas pixel to a cell. A dither: one to a CSS pixel, whatever the screen's
  // density, so a sharp screen costs no more. Both scaled up crisp.
  const ratio = scene ? 1 / sceneCell : 1;
  const pace = scene ? 1 : ditherPace;
  const frameMs = scene ? sceneFrameMs : ditherFrameMs;
  const lamp = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  const begun = performance.now();
  let last = begun;
  let frame = 0;
  // The frame of a scene's picture coming up, while it does.
  let rising = 0;
  // Whether Backdrop wants it drawn (in view, the tab seen), and whether the loop runs: never into
  // a context the browser has taken away.
  let wanted = false;
  let running = false;
  /**
   * The colours, read from the tokens as they resolve here: they follow the theme. Read once, and
   * again only when the theme may have changed (the document's attributes, the system's scheme),
   * never at every picture: reading the computed style each time cost a frame of its own.
   */
  let coloured = false;
  const recolour = (): void => {
    coloured = false;
  };
  const themeWatch = new MutationObserver(recolour);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "class", "style"],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", recolour);
  const colour = (on: Gpu): void => {
    if (coloured) {
      return;
    }
    coloured = true;
    const style = getComputedStyle(element);
    const palette = stops.flatMap((stop) => {
      const [r, g, b] = rgbaOf(style.getPropertyValue(stop).trim());
      return [r, g, b];
    });
    gl.uniform3fv(on.palette, palette);
    const [r, g, b, a] = rgbaOf(style.color);
    gl.uniform4f(on.flat, r, g, b, a);
  };
  /** What stands on a scene, in the canvas's pixels from its foot. */
  const keepClear = (on: Gpu): void => {
    // Only a preview tile keeps its words' ground dark; a full scene dims softly round the middle,
    // as the product's Chat page does, with no band under the question and the box.
    const kept = scene && options.small === true ? options.clear() : undefined;
    if (kept === undefined || kept.width === 0) {
      gl.uniform1f(on.hasClear, 0);
      return;
    }
    const box = element.getBoundingClientRect();
    const across = element.width / Math.max(1, box.width);
    const down = element.height / Math.max(1, box.height);
    gl.uniform4f(
      on.clear,
      (kept.left - box.left) * across,
      (box.bottom - kept.bottom) * down,
      (kept.right - box.left) * across,
      (box.bottom - kept.top) * down
    );
    gl.uniform1f(on.hasClear, 1);
  };
  const fit = (): void => {
    const box = element.getBoundingClientRect();
    element.width = Math.max(1, Math.round(box.width * ratio));
    element.height = Math.max(1, Math.round(box.height * ratio));
    gl.viewport(0, 0, element.width, element.height);
  };
  const draw = (now: number): void => {
    // Nothing is drawn into a lost context: the browser would only warn at every picture.
    if (gpu === undefined || gl.isContextLost()) {
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    lamp.x += (lamp.tx - lamp.x) * Math.min(1, lampPull * dt);
    lamp.y += (lamp.ty - lamp.y) * Math.min(1, lampPull * dt);
    colour(gpu);
    keepClear(gpu);
    gl.uniform2f(gpu.res, element.width, element.height);
    gl.uniform1f(gpu.cell, 1 / ratio);
    gl.uniform1f(gpu.pattern, pattern);
    gl.uniform1f(gpu.tone, tone);
    // The silk's own drift. With reduced motion it stands at one moment: the same picture however
    // often it is drawn (resized, a scene's picture arriving).
    const elapsed = still ? 0 : (now - begun) / 1000;
    gl.uniform1f(gpu.time, startAt + elapsed * pace);
    // The lamp in the canvas's pixels, its y from the foot, as WebGL counts.
    gl.uniform2f(
      gpu.lamp,
      lamp.x * element.width,
      (1 - lamp.y) * element.height
    );
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };
  const loop = (now: number): void => {
    frame = requestAnimationFrame(loop);
    if (now - last >= frameMs) {
      draw(now);
    }
  };
  const point = (event: PointerEvent): void => {
    const box = element.getBoundingClientRect();
    lamp.tx = (event.clientX - box.left) / box.width;
    lamp.ty = (event.clientY - box.top) / box.height;
  };
  /** Runs the loop while it is wanted and there is a context to draw into. */
  const loopWhileWanted = (): void => {
    const on = wanted && !still && !gl.isContextLost();
    if (on === running) {
      return;
    }
    running = on;
    if (on) {
      frame = requestAnimationFrame(loop);
      window.addEventListener("pointermove", point);
    } else {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", point);
    }
  };
  // Sizing the canvas clears it: drawn again at once, so no frame is bare while what it fills is
  // resized (the sidebar folding, say).
  const resized = new ResizeObserver(() => {
    fit();
    draw(performance.now());
  });
  resized.observe(element);
  fit();
  if (loading !== undefined) {
    loading.addEventListener("load", () => {
      image = loading;
      if (gpu === undefined || gl.isContextLost()) {
        // Given to the program when the context comes back.
        return;
      }
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        loading
      );
      gl.uniform2f(
        gpu.at("u_imageRes"),
        loading.naturalWidth,
        loading.naturalHeight
      );
      // It comes up from night over duration-mark, as arrive.in fades content in; with reduced
      // motion it is there at once. Drawn frame by frame until it has, even while held or still.
      const arrivedAt = performance.now();
      const arriveAt = gpu.at("u_arrive");
      const rise = (now: number): void => {
        const done = still
          ? 1
          : Math.min(1, (now - arrivedAt) / durations.mark);
        gl.uniform1f(arriveAt, done);
        draw(now);
        if (done < 1) {
          rising = requestAnimationFrame(rise);
        }
      };
      rise(arrivedAt);
    });
    loading.src = `${options.scenes}${kind}${options.small === true ? ".small" : ""}.jpg`;
  }
  draw(begun);
  const run = (on: boolean): void => {
    wanted = on;
    loopWhileWanted();
  };
  // A context the browser takes away (the GPU reset, too many contexts): the loop stops rather than
  // drawing into nothing, and the default is prevented so the browser may give it back. Until it
  // does, the backdrop's own ground stands (a scene's night, the page's paper). Given back, the
  // program and the picture are set again and the drawing goes on as before.
  const lost = (event: Event): void => {
    event.preventDefault();
    cancelAnimationFrame(rising);
    loopWhileWanted();
  };
  const restored = (): void => {
    gpu = setUp(gl, kind, image);
    coloured = false;
    fit();
    draw(performance.now());
    loopWhileWanted();
  };
  element.addEventListener("webglcontextlost", lost);
  element.addEventListener("webglcontextrestored", restored);
  return {
    run,
    stop: () => {
      run(false);
      resized.disconnect();
      themeWatch.disconnect();
      scheme.removeEventListener("change", recolour);
      cancelAnimationFrame(rising);
      element.removeEventListener("webglcontextlost", lost);
      element.removeEventListener("webglcontextrestored", restored);
      // A picture still on its way is let go.
      loading?.removeAttribute("src");
      // A canvas that has left the page lets its context go now, not when it is collected: a
      // browser keeps only so many (about 16) and loses the oldest, a backdrop still in view, when
      // more are made, as stepping through looks does (each look a canvas of its own). A canvas
      // still in the page keeps it: the drawing may start on it again.
      if (!element.isConnected) {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    },
  };
};

/** Calls `then` once `done` says so, asking again a task later each time, so the page runs on meanwhile. */
const whenDone = (done: () => boolean, then: () => void): void => {
  if (done()) {
    then();
    return;
  }
  setTimeout(() => {
    whenDone(done, then);
  }, 0);
};

/** Hands on a still picture: a PNG data address, or none where it couldn't be drawn. */
type KeepPicture = (picture: string | null) => void;

/** The scenes' pictures, each loaded and decoded once for every still drawn from it. */
const scenePictures = new Map<string, HTMLImageElement | null>();
const withScenePicture = (
  address: string,
  then: (image: HTMLImageElement | null) => void
): void => {
  const kept = scenePictures.get(address);
  if (kept !== undefined) {
    then(kept);
    return;
  }
  const image = new Image();
  image.src = address;
  const load = async () => {
    try {
      await image.decode();
      scenePictures.set(address, image);
      then(image);
    } catch {
      then(null);
    }
  };
  void load();
};

/**
 * The one context the stills are drawn on while any is waiting, with each kind's program; let go once
 * none is. They are drawn into `target`, a framebuffer of its own, so presenting the canvas never
 * clears a picture before it is read back.
 */
interface StillCanvas {
  gl: WebGL2RenderingContext;
  scene: boolean;
  programs: Map<BackdropScene | BackdropDither, WebGLProgram | null>;
  texture: WebGLTexture | null;
  target: WebGLRenderbuffer | null;
}
let stillCanvas: StillCanvas | undefined;
const letStillCanvasGo = (): void => {
  stillCanvas?.gl.getExtension("WEBGL_lose_context")?.loseContext();
  stillCanvas = undefined;
};
const stillCanvasFor = (scene: boolean): StillCanvas | undefined => {
  if (stillCanvas?.scene === scene && !stillCanvas.gl.isContextLost()) {
    return stillCanvas;
  }
  letStillCanvasGo();
  const gl = document
    .createElement("canvas")
    .getContext("webgl2", { alpha: !scene, antialias: false });
  if (gl === null) {
    return undefined;
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
    gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  }
  for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
    gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
  }
  const target = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, target);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferRenderbuffer(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.RENDERBUFFER,
    target
  );
  stillCanvas = { gl, scene, programs: new Map(), texture, target };
  return stillCanvas;
};

/**
 * Hands `then` the program of `kind` on `canvas` once it has linked: waited for a task at a time where
 * the browser can say when it has (KHR_parallel_shader_compile), rather than by asking at once.
 */
const withProgram = (
  canvas: StillCanvas,
  kind: BackdropScene | BackdropDither,
  then: (program: WebGLProgram | null) => void
): void => {
  const { gl, programs } = canvas;
  const kept = programs.get(kind);
  if (kept !== undefined) {
    then(kept);
    return;
  }
  const program = linking(gl, KINDS[kind]);
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  whenDone(
    () =>
      program === null ||
      parallel === null ||
      gl.isContextLost() ||
      gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) === true,
    () => {
      const ready = linked(gl, program);
      programs.set(kind, ready);
      then(ready);
    }
  );
};

/** What a still picture is of: its look, its colours as the tokens resolve where it stands, and its size in canvas pixels. */
interface Still {
  kind: BackdropScene | BackdropDither;
  dither: { pattern: BackdropPattern; tone: BackdropTone };
  address: string | undefined;
  width: number;
  height: number;
  palette: readonly string[];
  flat: string;
}

/** Sets what `program` draws `still` with, as the running drawing's settled picture has it (Backdrop's `still`). */
const setUniforms = (
  canvas: StillCanvas,
  program: WebGLProgram,
  still: Still,
  image: HTMLImageElement | undefined
): void => {
  const { gl, scene } = canvas;
  const { width, height, dither } = still;
  const { picture } = KINDS[still.kind];
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  gl.uniform3fv(
    uniform("u_palette"),
    still.palette.flatMap((colour) => {
      const [r, g, b] = rgbaOf(colour);
      return [r, g, b];
    })
  );
  const [r, g, b, a] = rgbaOf(still.flat);
  gl.uniform4f(uniform("u_flat"), r, g, b, a);
  gl.uniform1f(uniform("u_hasClear"), 0);
  gl.uniform2f(uniform("u_res"), width, height);
  gl.uniform1f(uniform("u_cell"), scene ? sceneCell : 1);
  gl.uniform1f(
    uniform("u_pattern"),
    scene ? 0 : ditherPatterns.indexOf(dither.pattern) + 1
  );
  gl.uniform1f(uniform("u_tone"), scene ? 0 : ditherTones.indexOf(dither.tone));
  gl.uniform1f(uniform("u_time"), startAt);
  gl.uniform2f(uniform("u_lamp"), width / 2, height / 2);
  if (picture === undefined || image === undefined) {
    return;
  }
  gl.bindTexture(gl.TEXTURE_2D, canvas.texture);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.LUMINANCE,
    gl.LUMINANCE,
    gl.UNSIGNED_BYTE,
    image
  );
  gl.uniform1i(uniform("u_image"), 0);
  gl.uniform2f(uniform("u_imageRes"), image.naturalWidth, image.naturalHeight);
  gl.uniform2f(uniform("u_focus"), picture.focus[0], picture.focus[1]);
  gl.uniform4f(
    uniform("u_grade"),
    picture.gamma,
    picture.gain,
    picture.sway,
    picture.drift
  );
  gl.uniform1f(uniform("u_invert"), picture.invert ? 1 : 0);
  gl.uniform1f(uniform("u_arrive"), 1);
};

/** The picture on `gl`'s canvas, `width` by `height`, as a PNG data address. */
const pictureOn = (
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  scene: boolean
): string => {
  const row = width * 4;
  const read = new Uint8Array(row * height);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, read);
  // Read from the foot up, as WebGL counts; a picture runs from the top. With alpha (a dither) the
  // channels come back multiplied by it, as a canvas keeps them, and a picture wants them without.
  const pixels = new ImageData(width, height);
  for (let line = 0; line < height; line += 1) {
    pixels.data.set(
      read.subarray((height - 1 - line) * row, (height - line) * row),
      line * row
    );
  }
  if (!scene) {
    for (let pixel = 0; pixel < pixels.data.length; pixel += 4) {
      const alpha = pixels.data[pixel + 3] ?? 255;
      if (alpha > 0 && alpha < 255) {
        for (let channel = pixel; channel < pixel + 3; channel += 1) {
          pixels.data[channel] = Math.round(
            ((pixels.data[channel] ?? 0) * 255) / alpha
          );
        }
      }
    }
  }
  const flat = document.createElement("canvas");
  flat.width = width;
  flat.height = height;
  flat.getContext("2d")?.putImageData(pixels, 0, 0);
  return flat.toDataURL("image/png");
};

/**
 * Draws `still` with the scene's picture `image` (none for a dither), and hands its picture to
 * `keepPicture`, read back only once the GPU has signalled that it has finished: read back at once,
 * the page would wait for the drawing itself, tens of ms where it is drawn in software.
 */
const drawWith = (
  still: Still,
  image: HTMLImageElement | undefined,
  keepPicture: KeepPicture
): void => {
  const canvas = stillCanvasFor(isScene(still.kind));
  if (canvas === undefined) {
    keepPicture(null);
    return;
  }
  withProgram(canvas, still.kind, (program) => {
    const { gl } = canvas;
    if (program === null || gl.isContextLost()) {
      keepPicture(null);
      return;
    }
    gl.useProgram(program);
    const position = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.renderbufferStorage(
      gl.RENDERBUFFER,
      canvas.scene ? gl.RGB8 : gl.RGBA8,
      still.width,
      still.height
    );
    gl.viewport(0, 0, still.width, still.height);
    setUniforms(canvas, program, still, image);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    whenDone(
      () =>
        fence === null ||
        gl.isContextLost() ||
        gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED,
      () => {
        gl.deleteSync(fence);
        keepPicture(
          gl.isContextLost()
            ? null
            : pictureOn(gl, still.width, still.height, canvas.scene)
        );
      }
    );
  });
};

/** Draws `still` and hands its picture to `keepPicture`; none where WebGL 2 won't draw it. */
const drawStill = (still: Still, keepPicture: KeepPicture): void => {
  if (still.address === undefined) {
    drawWith(still, undefined, keepPicture);
    return;
  }
  withScenePicture(still.address, (image) => {
    if (image === null) {
      keepPicture(null);
      return;
    }
    drawWith(still, image, keepPicture);
  });
};

/** Each still, by what it is of: its picture once drawn, and who waits on it until then. */
const stills = new Map<
  string,
  { picture?: string | null; waiting: KeepPicture[] }
>();
/** The stills still to draw, drawn one after another on the one context. */
const stillLine: { key: string; still: Still }[] = [];
let drawingStill = false;
const drawNextStill = (): void => {
  const next = stillLine.shift();
  drawingStill = next !== undefined;
  if (next === undefined) {
    letStillCanvasGo();
    return;
  }
  const drawStillDone = (picture: string | null) => {
    const entry = stills.get(next.key);
    const waiting = entry?.waiting ?? [];
    stills.set(next.key, { picture, waiting: [] });
    for (const keep of waiting) {
      keep(picture);
    }
    drawNextStill();
  };
  try {
    drawStill(next.still, drawStillDone);
  } catch {
    drawStillDone(null);
  }
};

/**
 * Hands `keepPicture` the settled picture of the shader backdrop `kind` on a box `width` by `height`
 * CSS pixels, in `palette` (the light's seven stops, night to paper) and `flat` (the flat tone's
 * colour), as a PNG data address: drawn the first time it is asked for, the page never waiting on
 * the GPU, and the same address for each box after; none where WebGL 2 won't draw it. Its context is
 * let go once no still waits.
 */
export const stillPictureOf = (
  kind: BackdropScene | BackdropDither,
  dither: { pattern: BackdropPattern; tone: BackdropTone },
  options: {
    scenes: string;
    small: boolean;
    width: number;
    height: number;
    palette: readonly string[];
    flat: string;
  },
  keepPicture: KeepPicture
): void => {
  const scene = isScene(kind);
  const ratio = scene ? 1 / sceneCell : 1;
  const still: Still = {
    kind,
    dither: scene ? { pattern: "bayer", tone: "light" } : dither,
    address:
      KINDS[kind].picture === undefined
        ? undefined
        : `${options.scenes}${kind}${options.small ? ".small" : ""}.jpg`,
    width: Math.max(1, Math.round(options.width * ratio)),
    height: Math.max(1, Math.round(options.height * ratio)),
    palette: options.palette,
    flat: options.flat,
  };
  const key = JSON.stringify(still);
  const entry = stills.get(key);
  if (entry?.picture !== undefined) {
    keepPicture(entry.picture);
    return;
  }
  if (entry !== undefined) {
    entry.waiting.push(keepPicture);
    return;
  }
  stills.set(key, { waiting: [keepPicture] });
  stillLine.push({ key, still });
  if (!drawingStill) {
    drawNextStill();
  }
};
