import type { Feeling } from "@grasp-os/souls/draw";

import { lights, mixed, rgbOf } from "./feels.ts";
import type { Rgb } from "./feels.ts";

// The room Stephen's interview is held in: daylight behind ribbed glass. What
// he feels lights it, the day goes on as the talk does, and where he comes
// through the glass it opens like water. One picture, drawn by the graphics
// card from a small painting of the light and from Stephen's own canvas.

/** What stands behind the glass, or is on its way through it. */
export interface Behind {
  /** Stephen, as he is drawn. */
  skin: HTMLCanvasElement;
  /** How many times his box his canvas is, across and up. */
  more: readonly [number, number];
  /** The middle of his box, and how large that is, in px. */
  x: number;
  y: number;
  size: number;
  /** Seconds since he set out through the glass; -1 while he hasn't. */
  through: number;
  /** How much glass there is between them, from 0 to 1. */
  veil: number;
}

/** How loud each of them speaks, from 0 to 1, and where Stephen is, as a share of the window. */
export interface Voices {
  his: number;
  theirs: number;
  x: number;
  y: number;
}

export interface Glass {
  resize: (width: number, height: number, sharp: number) => void;
  /** How far the day has gone, from 0 to 1: it goes there slowly. */
  day: (to: number) => void;
  feels: (feeling: Feeling) => void;
  /** `seconds` go by; `resting`, the light is low. */
  step: (seconds: number, resting: boolean) => void;
  draw: (
    clock: number,
    voices: Voices,
    behind: Behind | null,
    sway: number
  ) => void;
  stop: () => void;
}

/** How long he takes to come through, in seconds, and when the glass gives way. */
export const passage = { gives: 0.75, open: 2.35, closed: 3.5 } as const;

/** The light at an hour: its top, middle and bottom, the window, and three patches beside that. */
type Hour = readonly [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
type Feels = readonly [Rgb, Rgb, Rgb, Rgb, Rgb];
const morning: Hour = [
  [219, 228, 255],
  [236, 235, 255],
  [211, 219, 251],
  [255, 255, 255],
  [167, 181, 255],
  [152, 216, 255],
  [255, 220, 203],
];
const noon: Hour = [
  [233, 237, 255],
  [248, 243, 255],
  [224, 226, 253],
  [255, 255, 255],
  [188, 192, 255],
  [191, 227, 255],
  [255, 217, 189],
];
const evening: Hour = [
  [255, 233, 216],
  [255, 228, 220],
  [230, 216, 248],
  [255, 248, 234],
  [205, 180, 255],
  [255, 200, 174],
  [255, 189, 141],
];
/** While they rest. */
const dusk: Hour = [
  [169, 173, 216],
  [181, 180, 222],
  [154, 159, 208],
  [204, 208, 242],
  [141, 146, 214],
  [147, 168, 220],
  [189, 174, 219],
];
/** The warm light of their own voice. */
const theirLight: Rgb = [255, 188, 176];

const between = (from: Hour, to: Hour, much: number): Hour => [
  mixed(from[0], to[0], much),
  mixed(from[1], to[1], much),
  mixed(from[2], to[2], much),
  mixed(from[3], to[3], much),
  mixed(from[4], to[4], much),
  mixed(from[5], to[5], much),
  mixed(from[6], to[6], much),
];
const feelsOf = (feeling: Feeling): Feels => {
  const [light, bright, full, deep, beside] = lights[feeling];
  return [rgbOf(light), rgbOf(bright), rgbOf(full), rgbOf(deep), rgbOf(beside)];
};

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (from: number, to: number, at: number): number => {
  const share = clamp((at - from) / (to - from));
  return share * share * (3 - 2 * share);
};
const css = ([red, green, blue]: Rgb, alpha = 1): string =>
  `rgb(${Math.round(red)} ${Math.round(green)} ${Math.round(blue)} / ${alpha})`;

const vertex = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1);
}`;

const fragment = `#version 300 es
precision highp float;
out vec4 o;
/* the light, and Stephen; the window and his heart, in px; his canvas's place */
uniform sampler2D light, his;
uniform vec2 window, heart, ring;
uniform vec4 box;
uniform vec3 a0, a1, a2, a3;
/* how sharp; a rib's width and where the first begins; whether he is behind the glass; how far it is open, and healed after him */
uniform float sharp, rib, off, glass, open, heal, clock, dark, glow, rim;

vec4 skin(vec2 p, float lod) {
  vec2 u = (p - box.xy) / box.zw;
  vec2 q = step(vec2(0), u) * step(u, vec2(1));
  return textureLod(his, u, lod) * q.x * q.y;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, window.y * sharp - gl_FragCoord.y) / sharp;
  vec2 q = p - heart;
  float r = length(q), a = atan(q.y, q.x);
  vec2 n = q / max(r, 1.);
  /* Water: its edge is never quite round, and waves run out from it over the glass. */
  float k = min(1., open / 260.);
  float e = open + k * (14. * sin(a * 3. + clock * 2.1) + 8. * sin(a * 5. - clock * 2.7) + 4. * sin(a * 9. + clock * 3.3));
  float inside = open > 0. ? 1. - smoothstep(e - 46., e + 6., r) : 0.;
  float wave = 0.;
  for (int i = 0; i < 2; i++) {
    float t = ring[i];
    if (t < 0.) continue;
    float d = r - t * 560. - 40.;
    wave += exp(-d * d / 7000.) * exp(-t * 1.5) * sin(d * .052);
  }
  float line = exp(-pow((r - e + 16.) / 30., 2.)) * rim;
  vec2 b = p + n * (wave * 22. - line * 20.);
  float ribs = mix(1., heal, inside);
  float f = fract((b.x - off) / rib) - .5;
  float c = b.x - f * rib;
  vec3 col = texture(light, vec2(mix(b.x, c + f * rib * 3.4, ribs) / window.x, b.y / window.y)).rgb;
  float g = glass * (1. - inside), over = 0.;
  if (glass > 0. || rim > 0.) {
    float m = 1. + 1.12 * g, lod = 3.1 * g;
    vec2 at = vec2(c + f * rib * m, b.y);
    vec4 s = vec4(0);
    float w = box.w * .0085 * g;
    if (g > .02) {
      for (int i = -2; i <= 2; i++)
        for (int j = -1; j <= 1; j++) s += skin(at + vec2(float(i) * w, float(j) * w * 1.5), lod);
      s /= 15.;
    } else s = skin(at, 0.);
    /* Where the glass is thin his colours fall apart a little, as in a prism. */
    if (line > .03) {
      float z = line * 11.;
      s.r = skin(at + n * z, lod).r;
      s.b = skin(at - n * z, lod).b;
    }
    float op = mix(1., .93, g);
    col = col * (1. - s.a * op) + s.rgb * op;
    over = s.a;
    /* Milk in the glass, more towards the edges of what stands behind it. */
    col = mix(col, mix(vec3(1), a0, .35), g * (.07 + .1 * over * (1. - over) * 4.));
  }
  float x = f + .5;
  float hi = mix(.34, 0., smoothstep(0., .13, x)) + .05 * (1. - smoothstep(.1, .8, x));
  /* Once he is out, the glass is behind him. */
  float bare = ribs * (1. - over * (1. - g));
  hi *= bare * (1. - dark * .6) * (1. + .5 * over * g);
  col = mix(col, vec3(1), hi);
  col = mix(col, vec3(.27, .31, .75), bare * (.1 + .1 * over * g) * smoothstep(.72, 1., x));
  vec3 wet = mix(a1, a2, .5 + .5 * sin(a * 2. + clock * 1.7));
  wet = mix(wet, a3, .35 + .35 * sin(a * 3. - clock));
  col = mix(col, wet, line * .42);
  col = mix(col, vec3(1), line * line * .5 + rim * .85 * exp(-pow((r - e + 4.) / 5., 2.)));
  col += max(0., wave) * .16 * mix(vec3(1), a1, .4);
  col = mix(col, mix(vec3(1), a0, .5), glow * exp(-r * r / 42000.) * .46);
  /* A grain too fine to see, so that no light breaks into bands. */
  o = vec4(col + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9, 78.2))) * 43758.) - .5) / 255., 1);
}`;

/** The light is painted this small: the glass draws it out. */
const PAINTED = { width: 192, height: 108 };

const programOf = (gl: WebGL2RenderingContext): WebGLProgram | null => {
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (shader === null) {
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) === true
    ? program
    : null;
};

const textureOn = (
  gl: WebGL2RenderingContext,
  unit: number,
  mipmaps: boolean
): WebGLTexture => {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR
  );
  return texture;
};

/** The graphics card's side of it, made anew when that was gone for a while. */
const cardOf = (gl: WebGL2RenderingContext) => {
  const program = programOf(gl);
  if (program === null) {
    return null;
  }
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const places = new Map<string, WebGLUniformLocation | null>();
  const place = (name: string) => {
    if (!places.has(name)) {
      places.set(name, gl.getUniformLocation(program, name));
    }
    return places.get(name) ?? null;
  };
  const light = textureOn(gl, 0, false);
  const his = textureOn(gl, 1, true);
  gl.uniform1i(place("light"), 0);
  gl.uniform1i(place("his"), 1);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const show = (unit: number, texture: WebGLTexture, from: TexImageSource) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
  };
  return {
    light: (from: TexImageSource) => {
      show(0, light, from);
    },
    his: (from: TexImageSource) => {
      show(1, his, from);
      gl.generateMipmap(gl.TEXTURE_2D);
    },
    set: (name: string, value: number) => {
      gl.uniform1f(place(name), value);
    },
    pair: (name: string, x: number, y: number) => {
      gl.uniform2f(place(name), x, y);
    },
    colour: (name: string, [red, green, blue]: Rgb) => {
      gl.uniform3f(place(name), red / 255, green / 255, blue / 255);
    },
    box: (x: number, y: number, width: number, height: number) => {
      gl.uniform4f(place("box"), x, y, width, height);
    },
    draw: () => {
      const { width, height } = gl.canvas;
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
};

/** The room on `canvas`; null where this browser can't draw it. */
export const createGlass = (canvas: HTMLCanvasElement): Glass | null => {
  const painting = document.createElement("canvas");
  painting.width = PAINTED.width;
  painting.height = PAINTED.height;
  const paint = painting.getContext("2d");
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  let card = gl === null ? null : cardOf(gl);
  if (paint === null || gl === null || card === null) {
    return null;
  }

  let wide = 1;
  let high = 1;
  let sharp = 1;
  let day = 0;
  let dayTo = 0;
  let dark = 0;
  /** How much of what he feels is in the light, and is to be. */
  let much = 0.2;
  let muchTo = 0.2;
  let own = feelsOf("calm");
  let ownTo = own;

  const lost = (event: Event) => {
    // Without this it never comes back.
    event.preventDefault();
    card = null;
  };
  const back = () => {
    card = cardOf(gl);
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", back);

  /** The light now: the hour's, what he feels, and dusk while they rest. */
  const lightNow = (): Hour => {
    const hour =
      day < 0.5
        ? between(morning, noon, day * 2)
        : between(noon, evening, day * 2 - 1);
    const [light, bright, full, , beside] = own;
    const felt: Hour = [
      mixed(hour[0], light, 0.5 * much),
      mixed(hour[1], light, 0.34 * much),
      mixed(hour[2], bright, 0.5 * much),
      hour[3],
      mixed(hour[4], full, 0.6 * much),
      mixed(hour[5], bright, 0.82 * much),
      mixed(hour[6], beside, 0.72 * much),
    ];
    return between(felt, dusk, dark);
  };

  const paintLight = (clock: number, { his, theirs, x, y }: Voices) => {
    const { width, height } = PAINTED;
    const [top, middle, bottom, sun, near, far, warm] = lightNow();
    const ground = paint.createLinearGradient(0, 0, 0, height);
    ground.addColorStop(0, css(top));
    ground.addColorStop(0.6, css(middle));
    ground.addColorStop(1, css(bottom));
    paint.fillStyle = ground;
    paint.fillRect(0, 0, width, height);
    const patch = (
      across: number,
      down: number,
      radius: number,
      colour: Rgb,
      alpha: number
    ) => {
      const round = paint.createRadialGradient(
        across,
        down,
        0,
        across,
        down,
        radius
      );
      round.addColorStop(0, css(colour, alpha));
      round.addColorStop(1, css(colour, 0));
      paint.fillStyle = round;
      paint.fillRect(0, 0, width, height);
    };
    const { sin, cos } = Math;
    const t = clock * 0.12;
    const across = x * width;
    const down = y * height;
    patch(across + 14 * sin(t), 26 + 6 * cos(t * 1.3), 78, sun, 0.9);
    patch(152 + 14 * cos(t * 0.8), 88 + 10 * sin(t), 84, near, 0.72);
    patch(14 + 12 * sin(t * 0.7 + 2), 92, 78, far, 0.72);
    patch(
      172 - day * 60,
      10 + day * 14 + 8 * sin(t * 0.9),
      64 + day * 22,
      warm,
      0.8
    );
    patch(20 + 8 * cos(t * 1.1), 8, 54, warm, 0.5 * much);
    if (his > 0.02) {
      patch(across, down, 70, own[1], his * 0.5);
    }
    if (theirs > 0.02) {
      patch(across, 112, 80, theirLight, theirs * 0.85);
    }
  };

  return {
    resize: (width, height, by) => {
      wide = width;
      high = height;
      sharp = by;
      canvas.width = Math.round(width * by);
      canvas.height = Math.round(height * by);
    },
    day: (to) => {
      dayTo = to;
      if (to === 0) {
        day = 0;
      }
    },
    feels: (feeling) => {
      ownTo = feelsOf(feeling);
      muchTo = feeling === "calm" ? 0.2 : 1;
    },
    step: (seconds, resting) => {
      const share = (rate: number) => 1 - Math.exp(-seconds * rate);
      const quick = share(1.9);
      day += (dayTo - day) * share(0.5);
      dark += ((resting ? 1 : 0) - dark) * share(1.8);
      much += (muchTo - much) * quick;
      own = [
        mixed(own[0], ownTo[0], quick),
        mixed(own[1], ownTo[1], quick),
        mixed(own[2], ownTo[2], quick),
        mixed(own[3], ownTo[3], quick),
        mixed(own[4], ownTo[4], quick),
      ];
    },
    draw: (clock, voices, behind, sway) => {
      if (card === null) {
        return;
      }
      paintLight(clock, voices);
      card.light(painting);
      const shown = behind !== null && behind.skin.width > 1;
      if (shown) {
        const { skin, more, x, y, size } = behind;
        const [across, up] = [size * more[0], size * more[1]];
        card.his(skin);
        card.box(x - across / 2, y - up / 2, across, up);
        card.pair("heart", x, y - size * 0.215);
      }
      const { gives, open, closed } = passage;
      const through = behind?.through ?? -1;
      const way = clamp((through - gives) / (open - gives));
      const rib = Math.max(26, wide / 36);
      const giving = through >= gives;
      card.pair("window", wide, high);
      card.set("sharp", sharp);
      card.set("rib", rib);
      card.set("off", -sway * 10 - rib);
      card.set("clock", clock);
      card.set("dark", dark);
      card.set("glass", shown ? behind.veil : 0);
      card.set(
        "rim",
        giving ? smooth(0, 0.12, way) * (1 - smooth(0.72, 1, way)) : 0
      );
      card.set(
        "open",
        giving
          ? Math.hypot(wide, high) * 0.92 * (0.42 * way + 0.58 * way ** 3)
          : 0
      );
      card.set("heal", smooth(open - 0.35, closed - 0.05, through));
      card.set(
        "glow",
        through < 0
          ? 0
          : smooth(0.1, gives, through) *
              (1 - smooth(gives, gives + 0.7, through))
      );
      card.pair(
        "ring",
        through < gives - 0.3 ? -1 : through - gives + 0.3,
        through < gives + 0.35 ? -1 : through - gives - 0.35
      );
      card.colour("a0", own[0]);
      card.colour("a1", own[1]);
      card.colour("a2", own[2]);
      card.colour("a3", own[4]);
      card.draw();
    },
    stop: () => {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", back);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
};
