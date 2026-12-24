// The one drawing surface of every live Soul on the page: one WebGL2 context, one frame for all of
// them. A Soul asks for a turn with `ask`; once everything that runs in this frame has asked, all of
// them are drawn side by side on one sheet, and each canvas on the page takes its own piece of it.
import { HEAD_VERTEX, headShader } from "./head.ts";
import { LIMB } from "./limbs.ts";
import type { Box, Four, Matrix, Rgb } from "./numbers.ts";
import { spend } from "./pace.ts";

const LIMB_VERTEX = `#version 300 es
in vec2 a;uniform vec4 Q;void main(){gl_Position=vec4(Q.xy+a*Q.zw,0,1);}`;

// Pieces of picture: a texture, a soft light, or a run of five colours, under any flat transform.
const PIECE_VERTEX = `#version 300 es
in vec2 a;uniform vec4 A[10];out vec2 at,uv;
void main(){vec2 p=A[2].xy+a*A[2].zw,q=vec2(A[0].x*p.x+A[0].z*p.y,A[0].y*p.x+A[0].w*p.y)+A[1].xy;at=p;uv=a;gl_Position=vec4(A[1].zw+q*A[3].xy,0,1);}`;
// A picture made larger both ways is drawn by Mitchell's curve, else by its nearest four pixels: that is
// what the browser's own drawImage does at its best quality, so a head looks the same drawn either way.
const PIECE = `#version 300 es
precision highp float;in vec2 at,uv;uniform vec4 A[10];uniform sampler2D uTex;out vec4 o;
// A whole figure whose arms have come off its sides: below the shoulders it is slimmer by what they took.
// A[5]: its middle at the shoulders and at the foot, A[6].x: how far off they are, A[7]: its box.
vec4 slim(vec2 q){float v=(q.y-A[5].y)/(A[5].w-A[5].y),f=1.,X=mix(A[5].x,A[5].z,v);
 if(v>0.){float e=clamp(v/.62,0.,1.),r=clamp((v-.7)/.5,0.,1.);f-=A[6].x*(.15*e*e*(3.-2.*e)-.05*r*r*(3.-2.*r));}
 vec2 s=(vec2(X+(q.x-X)/f,q.y)-A[7].xy)/A[7].zw;return s==clamp(s,0.,1.)?textureLod(uTex,mix(A[4].xy,A[4].zw,s),0.):vec4(0);}
vec4 curve(float t){vec4 d=vec4(1.+t,t,1.-t,2.-t);vec4 q=d*d,c=q*d;return vec4(-7./18.*c.x+2.*q.x-10./3.*d.x+16./9.,7./6.*c.y-2.*q.y+8./9.,7./6.*c.z-2.*q.z+8./9.,-7./18.*c.w+2.*q.w-10./3.*d.w+16./9.);}
void main(){float k=A[3].z;
 if(A[3].w<.5)o=textureLod(uTex,mix(A[4].xy,A[4].zw,uv),0.)*k;
 else if(A[3].w>3.5)o=slim(at)*k;
 else if(A[3].w>2.5){vec2 p=mix(A[4].xy,A[4].zw,uv)*vec2(textureSize(uTex,0))-.5,f=fract(p);ivec2 i=ivec2(floor(p));vec4 X=curve(f.x),Y=curve(f.y),c=vec4(0);
  for(int y=0;y<4;y++)for(int x=0;x<4;x++)c+=X[x]*Y[y]*texelFetch(uTex,i+ivec2(x-1,y-1),0);c.a=clamp(c.a,0.,1.);o=vec4(clamp(c.rgb,0.,c.a),c.a)*k;}
 else if(A[3].w<1.5){float r=length(uv*2.-1.),s=A[4].w,m=s*.67;s=r<.4?mix(s,m,r*2.5):m*max(0.,(1.-r)/.6);o=vec4(A[4].rgb,1)*(s*k);}
 else{vec2 d=A[4].zw-A[4].xy;float t=dot(at-A[4].xy,d)/dot(d,d);vec3 c=A[5].rgb;for(int i=1;i<5;i++)c=mix(c,A[5+i].rgb,clamp((t-A[4+i].a)/(A[5+i].a-A[4+i].a),0.,1.));o=vec4(c,1)*k;}
}`;

/** A place on a sheet, from its top left corner. */
interface Spot {
  x: number;
  y: number;
}
/** What takes a place on a sheet: `box` is what of its own square it fills. */
interface Piece {
  box: Box;
  at: Spot;
}
/** A piece that is drawn: its square is `px` pixels wide. */
export interface Drawn extends Piece {
  px: number;
  draw: () => void;
}
/** A Soul that asks to be drawn. */
export interface Turn extends Drawn {
  /** Makes what it still needs, while there is `room`, and says whether it is all there. */
  ready: () => boolean;
  /** Says how big it is now: its `px` and `box`, and those of `raw`. */
  measure: () => void;
  /** A small head is drawn larger first, a figure with its arms off its sides whole, and from there in its place. */
  raw: Drawn | null;
  /** Takes its piece of the sheet, from (x, y) on. */
  show: (sheet: HTMLCanvasElement, x: number, y: number) => void;
  /** Told that it did. */
  shown?: () => void;
}

/** Pixels, four bytes each. */
interface Pixels {
  width: number;
  height: number;
  bytes: Uint8Array;
}
type Picture = HTMLCanvasElement | Pixels;
/** Laid over what is there, or only where something is there already. */
type Lay = "atop" | "over";
const KINDS = ["piece", "limb", "head"] as const;
/** What a head that can be a ball is drawn with, and Stephen's own arms: made once one was asked for. */
type Late = "arm" | "ball";
type Kind = Late | (typeof KINDS)[number];

/** One under way to the graphics card, and once it is there where its numbers go. */
interface Making {
  program: WebGLProgram;
  shaders: readonly WebGLShader[];
}
interface Program {
  program: WebGLProgram;
  list: WebGLUniformLocation | null;
  quad: WebGLUniformLocation | null;
}

/** Between two pieces, so that none samples its neighbour. */
const SPACE = 8;
/** The sheet's sizes: for one head, and for a few whole Souls. */
const SMALL = 512;
const WIDE = 2048;
const HIGH = 1024;

interface Surface {
  gl: WebGL2RenderingContext;
  sheet: HTMLCanvasElement;
  /** The largest a sheet may be on this graphics card. */
  most: number;
}
let surface: Surface | null | undefined;
const surfaceNow = (): Surface => {
  if (surface === null || surface === undefined) {
    throw new Error("There is no sheet to draw Souls on.");
  }
  return surface;
};

let making = new Map<Kind, Making>();
let programs = new Map<Kind, Program>();
const textures = new Map<string, WebGLTexture>();
// What is set now, so nothing is set twice.
let used: Program | null = null;
let bound: (WebGLTexture | null)[] = [];
let laid: Lay | null = null;

const program = (
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string
): Making => {
  const made = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vertex] as const,
    [gl.FRAGMENT_SHADER, fragment] as const,
  ].flatMap(([type, source]) => {
    const shader = gl.createShader(type);
    if (shader === null) {
      return [];
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
    return [shader];
  });
  gl.bindAttribLocation(made, 0, "a");
  gl.linkProgram(made);
  return { program: made, shaders };
};
/** The shaders of each that was asked for. */
const lates = new Map<Late, readonly [vertex: string, fragment: string]>();
const compile = (gl: WebGL2RenderingContext) => {
  making = new Map<Kind, Making>([
    ["piece", program(gl, PIECE_VERTEX, PIECE)],
    ["limb", program(gl, LIMB_VERTEX, LIMB)],
    ["head", program(gl, HEAD_VERTEX, headShader())],
  ]);
  for (const [kind, [vertex, fragment]] of lates) {
    making.set(kind, program(gl, vertex, fragment));
  }
  programs = new Map();
  used = null;
  bound = [];
  laid = null;
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.enable(gl.SCISSOR_TEST);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  // Off to the graphics card now, not with the first drawing.
  gl.flush();
};

// The graphics card can go, and come back, at any time. While it is gone
// nothing is drawn, shown or asked for; what asked stays, and is drawn once
// it is back.
let back: PromiseWithResolvers<null> | null = null;
const heard = new Set<(here: boolean) => void>();
/** Tells `hear` each time the graphics card went, and when it is back. */
export const onCard = (hear: (here: boolean) => void): void => {
  heard.add(hear);
};
/** Once there is a graphics card to draw with: at once, unless it went. */
export const there = async (): Promise<void> => {
  await back?.promise;
};
const goes = () => {
  if (back === null) {
    back = Promise.withResolvers<null>();
    for (const hear of heard) {
      hear(false);
    }
  }
};
const comes = () => {
  back?.resolve(null);
  back = null;
  for (const hear of heard) {
    hear(true);
  }
};

// The shaders compile beside the page: asking for the result too early would hold everything up.
const made = (gl: WebGL2RenderingContext, kind: Kind): boolean => {
  if (programs.has(kind)) {
    return true;
  }
  const one = making.get(kind);
  if (one === undefined) {
    return false;
  }
  const { program: p, shaders } = one;
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  if (
    parallel !== null &&
    gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR) !== true
  ) {
    return false;
  }
  if (gl.getProgramParameter(p, gl.LINK_STATUS) !== true) {
    // As good as gone: nothing asks again, and a plain head stands in.
    goes();
    if (gl.isContextLost()) {
      return false;
    }
    throw new Error(
      [
        gl.getProgramInfoLog(p),
        ...shaders.map((shader) => gl.getShaderInfoLog(shader)),
      ].join("\n")
    );
  }
  const at = (name: string) => gl.getUniformLocation(p, name);
  used = { program: p, list: at("A") ?? at("U"), quad: at("Q") };
  programs.set(kind, used);
  gl.useProgram(p);
  for (const [unit, name] of ["uOutline", "uContour", "uTex"].entries()) {
    gl.uniform1i(at(name), unit);
  }
  return true;
};
const ready = (gl: WebGL2RenderingContext): boolean =>
  KINDS.every((kind) => made(gl, kind));

/** Whether `kind` can be drawn yet, on a sheet that is there: from the first time asked on, what that takes compiles beside the page. */
const lazily = (kind: Late, vertex: string, fragment: () => string) => {
  if (surface === null || surface === undefined) {
    return false;
  }
  const { gl } = surface;
  if (!lates.has(kind)) {
    const shaders = [vertex, fragment()] as const;
    lates.set(kind, shaders);
    making.set(kind, program(gl, ...shaders));
    gl.flush();
  }
  return made(gl, kind);
};
/** Whether a head can be a ball yet: `ball` is what that takes (arrival/ball.ts). */
export const rounds = (ball: string): boolean =>
  lazily("ball", HEAD_VERTEX, () => headShader(ball));
/** Whether Stephen's own arms can be drawn yet, by their shader (hug/arms.ts). */
export const armed = (arm: string): boolean =>
  lazily("arm", LIMB_VERTEX, () => arm);

const take = (gl: WebGL2RenderingContext, kind: Kind): Program | null => {
  const next = programs.get(kind) ?? null;
  if (used !== next) {
    used = next;
    gl.useProgram(next?.program ?? null);
  }
  return next;
};
const bind = (
  gl: WebGL2RenderingContext,
  unit: number,
  picture: WebGLTexture | null
) => {
  if (bound[unit] !== picture) {
    bound[unit] = picture;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, picture);
  }
};
const lay = (gl: WebGL2RenderingContext, how: Lay) => {
  if (laid !== how) {
    laid = how;
    gl.blendFunc(
      how === "atop" ? gl.DST_ALPHA : gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA
    );
  }
};
/** A new texture, bound to be filled. */
const newTexture = (gl: WebGL2RenderingContext): WebGLTexture => {
  const texture = gl.createTexture();
  bind(gl, 2, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return texture;
};

export const has = (name: string): boolean => textures.has(name);
/** A texture made once and shared by all who name it. */
export const texture = (name: string, make: () => Picture): WebGLTexture => {
  const kept = textures.get(name);
  if (kept !== undefined) {
    return kept;
  }
  const { gl } = surfaceNow();
  const picture = make();
  const fresh = newTexture(gl);
  if ("bytes" in picture) {
    const { width, height, bytes } = picture;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      bytes
    );
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      picture
    );
  }
  textures.set(name, fresh);
  return fresh;
};

// Where the Soul being drawn stands: its box within its own square, and the corner of the sheet
// it goes to.
const view = { x: 0, y: 0, sx: 0, sy: 0, fx: 0, fy: 0 };
const place = (
  gl: WebGL2RenderingContext,
  { box: [x, y, w, h], at, px }: Drawn,
  width: number,
  height: number
) => {
  view.sx = 2 / width;
  view.sy = -2 / height;
  view.x = (at.x - x) * view.sx - 1;
  view.y = ((at.y + y + h) * 2) / height - 1;
  view.fx = at.x - x;
  view.fy = at.y + y + h - px;
  gl.scissor(at.x, at.y, w, h);
};
const A = new Float32Array(40);
const Q = new Float32Array(4);
/** What of it is a texture, a soft light, a run of colours, a texture made larger, or one made slimmer. */
const AS = { picture: 0, light: 1, run: 2, larger: 3, slim: 4 };
const piece = (
  m: Matrix,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha: number,
  as: keyof typeof AS,
  how: Lay
) => {
  const { gl } = surfaceNow();
  A.set(m);
  A.set([view.x, view.y, x, y, w, h, view.sx, view.sy, alpha, AS[as]], 6);
  const taken = take(gl, "piece");
  lay(gl, how);
  gl.uniform4fv(taken?.list ?? null, A);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
};
/** A texture over the rectangle. */
export const stamp = (
  m: Matrix,
  picture: WebGLTexture,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha = 1
): void => {
  bind(surfaceNow().gl, 2, picture);
  A.set([0, 0, 1, 1], 16);
  piece(m, x, y, w, h, alpha, "picture", "over");
};
/** A soft light round (x, y), half `w` wide and half `h` high. */
export const light = (
  m: Matrix,
  x: number,
  y: number,
  w: number,
  h: number,
  colour: Rgb,
  strength: number,
  alpha: number,
  how: Lay
): void => {
  A.set(colour, 16);
  A[19] = strength;
  piece(m, x - w, y - h, 2 * w, 2 * h, alpha, "light", how);
};
/** Five colours along a line, over the rectangle: each with its share of the way. */
export const run = (
  m: Matrix,
  along: Four,
  stops: readonly (readonly [share: number, colour: Rgb])[],
  x: number,
  y: number,
  w: number,
  h: number,
  alpha: number,
  how: Lay
): void => {
  A.set(along, 16);
  for (const [i, [share, colour]] of stops.entries()) {
    A.set(colour, 20 + 4 * i);
    A[23 + 4 * i] = share;
  }
  piece(m, x, y, w, h, alpha, "run", how);
};
/** One of the big shaders over the rectangle [x, y, w, h] of the Soul's square. */
export const shade = (
  kind: Exclude<Kind, "piece">,
  values: Float32Array,
  [x, y, w, h]: Box,
  outline: WebGLTexture | null = null,
  contour: WebGLTexture | null = null
): void => {
  const { gl } = surfaceNow();
  const taken = take(gl, kind);
  lay(gl, "over");
  if (outline !== null) {
    bind(gl, 0, outline);
  }
  if (contour !== null) {
    bind(gl, 1, contour);
  }
  Q.set([view.x + x * view.sx, view.y + y * view.sy, w * view.sx, h * view.sy]);
  gl.uniform4fv(taken?.quad ?? null, Q);
  values[0] = view.fx;
  values[1] = view.fy;
  gl.uniform4fv(taken?.list ?? null, values);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
};

// A small head is drawn at twice its size first and turned from there, and a figure with its arms off
// its sides made slimmer: those stand on a sheet of their own.
interface RawSheet {
  size: number;
  texture: WebGLTexture;
  frame: WebGLFramebuffer;
  /** Its smaller copies are of what is on it now. */
  soft: boolean;
}
let raw: RawSheet | null = null;
const rawSheet = (gl: WebGL2RenderingContext, size: number): RawSheet => {
  if (raw !== null && raw.size >= size) {
    return raw;
  }
  gl.deleteTexture(raw?.texture ?? null);
  const frame = raw?.frame ?? gl.createFramebuffer();
  const fresh = newTexture(gl);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR
  );
  gl.texStorage2D(gl.TEXTURE_2D, Math.log2(size) + 1, gl.RGBA8, size, size);
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    fresh,
    0
  );
  raw = { size, texture: fresh, frame, soft: false };
  return raw;
};
/** The picture the first round was drawn on, and which part of it `piece` is: its left, top, right and bottom, as shares. */
const inRaw = ({
  box: { 2: w, 3: h },
  at,
}: Piece): { texture: WebGLTexture; part: Four } | null => {
  if (raw === null) {
    return null;
  }
  const { size, texture: picture } = raw;
  return {
    texture: picture,
    part: [at.x / size, (at.y + h) / size, (at.x + w) / size, at.y / size],
  };
};
/** The same, with smaller copies of it to take a colour from that is no single hair's. */
export const softInRaw = (of: Piece): ReturnType<typeof inRaw> => {
  if (raw !== null && !raw.soft) {
    const { gl } = surfaceNow();
    raw.soft = true;
    bind(gl, 2, raw.texture);
    gl.activeTexture(gl.TEXTURE2);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  return inRaw(of);
};
/** What was drawn in the first round, box and all, under a transform of its own. */
const again = (m: Matrix, of: Piece, as: "larger" | "picture" | "slim") => {
  const from = inRaw(of);
  if (from !== null) {
    bind(surfaceNow().gl, 2, from.texture);
    A.set(from.part, 16);
    piece(m, ...of.box, 1, as, "over");
  }
};
/** A head. `larger`: made larger both ways. */
export const stampRaw = (m: Matrix, head: Piece, larger: boolean): void => {
  again(m, head, larger ? "larger" : "picture");
};
/** A figure, slimmer by `apart`. `trunk`: its middle at the shoulders and at the foot. */
export const stampSlim = (figure: Piece, trunk: Four, apart: number): void => {
  A.set(trunk, 20);
  A[24] = apart;
  A.set(figure.box, 28);
  again([1, 0, 0, 1, 0, 0], figure, "slim");
};

const open = (): Surface | null => {
  if (typeof WebGL2RenderingContext === "undefined") {
    return null;
  }
  const sheet = document.createElement("canvas");
  sheet.width = WIDE;
  sheet.height = HIGH;
  const gl = sheet.getContext("webgl2", {
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
  });
  if (gl === null) {
    return null;
  }
  const limit: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  return {
    gl,
    sheet,
    most: Math.min(8192, typeof limit === "number" ? limit : WIDE),
  };
};

// Rows, one after the other. Says how high they come.
const pack = (list: readonly Piece[], width: number): number => {
  let row = 0;
  let x = 0;
  let y = 0;
  for (const { box, at } of list) {
    const { 2: w, 3: h } = box;
    if (x + w > width) {
      x = 0;
      y += row + SPACE;
      row = 0;
    }
    at.x = x;
    at.y = y;
    x += w + SPACE;
    row = Math.max(row, h);
  }
  return y + row;
};
const fits = (list: readonly Piece[], width: number, height: number) =>
  list.every(({ box }) => box[2] <= width) && pack(list, width) <= height;
/** As many of them, from the first on, as fit: the others go with the next frame. */
const fitting = <P extends Piece>(
  list: readonly P[],
  width: number,
  height: number
): readonly P[] => {
  let many = list.length;
  while (many > 1 && !fits(list.slice(0, many), width, height)) {
    many -= 1;
  }
  return list.slice(0, many);
};

// The sheet's size changes seldom, as the browser waits for the graphics card each time. It is small for
// one head, else it starts with room for a few whole Souls, and doubles when full or for a wider piece.
// It takes a smaller size only once half of that has been enough for a while, or, for its usual width again, all of it.
let roomy = 0;
const fitSheet = <P extends Piece>(
  { sheet, most }: Surface,
  list: readonly P[]
): readonly P[] => {
  const { width, height } = sheet;
  let [lessWide, lessHigh, enough] = [SMALL, SMALL, SMALL / 2];
  if (width > WIDE) {
    [lessWide, lessHigh, enough] = [WIDE, height, height];
  } else if (height > HIGH) {
    [lessWide, lessHigh, enough] = [WIDE, height / 2, height / 4];
  }
  if (!fits(list, width, height)) {
    let wide = WIDE;
    while (wide * 2 <= most && list.some(({ box }) => box[2] > wide)) {
      wide *= 2;
    }
    let high = HIGH;
    while (high * 2 <= most && !fits(list, wide, high)) {
      high *= 2;
    }
    sheet.width = wide;
    sheet.height = high;
    roomy = 0;
  } else if (width > SMALL && fits(list, lessWide, enough)) {
    roomy += 1;
    if (roomy > 240) {
      sheet.width = lessWide;
      sheet.height = lessHigh;
      roomy = 0;
    }
  } else {
    roomy = 0;
  }
  return fitting(list, sheet.width, sheet.height);
};

// What a new Soul needs is made a few milliseconds a frame: the others go on meanwhile.
let opened = -99;
export const room = (): boolean => {
  const now = performance.now();
  if (now - opened > 12) {
    opened = now;
  }
  return now - opened < 4;
};

const asked = new Set<Turn>();
let late: number | null = null;
const later = (draw: () => void) => {
  late ??= requestAnimationFrame(draw);
};
const clean = (gl: WebGL2RenderingContext, width: number, height: number) => {
  gl.viewport(0, 0, width, height);
  gl.scissor(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT);
};

/** The first round, for those that need one. Which of them found room. */
const drawRaws = (
  { gl, most }: Surface,
  raws: readonly Drawn[]
): readonly Drawn[] => {
  let size = raw?.size ?? 512;
  while (size * 2 <= most && !fits(raws, size, size)) {
    size *= 2;
  }
  const list = fitting(raws, size, size);
  const sheet = rawSheet(gl, size);
  sheet.soft = false;
  bind(gl, 2, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, sheet.frame);
  clean(gl, size, size);
  for (const each of list) {
    place(gl, each, size, size);
    each.draw();
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return list;
};
/** Draws those of `souls` there is room for, and shows them. Which they are. */
const drawAll = (on: Surface, souls: readonly Turn[]): readonly Turn[] => {
  const { gl, sheet } = on;
  const raws = souls.flatMap((soul) => (soul.raw === null ? [] : [soul.raw]));
  const first = new Set(raws.length > 0 ? drawRaws(on, raws) : []);
  const list = fitSheet(
    on,
    souls.filter((soul) => soul.raw === null || first.has(soul.raw))
  );
  const { width, height } = sheet;
  clean(gl, width, height);
  for (const soul of list) {
    place(gl, soul, width, height);
    soul.draw();
  }
  if (!gl.isContextLost()) {
    for (const soul of list) {
      soul.show(sheet, soul.at.x, height - soul.at.y - soul.box[3]);
    }
  }
  return list;
};
/** Draws all who asked. */
const flush = () => {
  late = null;
  if (asked.size === 0 || back !== null) {
    return;
  }
  const on = surfaceNow();
  const { gl } = on;
  // It may be gone before the browser says so.
  if (gl.isContextLost()) {
    goes();
    return;
  }
  if (!ready(gl)) {
    later(flush);
    return;
  }
  const from = performance.now();
  const souls = [...asked].filter((soul) => soul.ready());
  if (souls.length > 0) {
    for (const soul of souls) {
      soul.measure();
    }
    const drawn = drawAll(on, souls);
    // It went meanwhile: what was drawn is nothing, and all of them still wait.
    if (gl.isContextLost()) {
      goes();
      return;
    }
    for (const soul of drawn) {
      asked.delete(soul);
      soul.shown?.();
    }
  }
  if (asked.size > 0) {
    later(flush);
  }
  spend(performance.now() - from);
};
let soon = false;
/** Draws `soul` with all others that ask in this frame. */
export const ask = (soul: Turn): void => {
  asked.add(soul);
  if (soon) {
    return;
  }
  soon = true;
  queueMicrotask(() => {
    soon = false;
    if (late !== null) {
      cancelAnimationFrame(late);
    }
    flush();
  });
};
export const leave = (soul: Turn): void => {
  asked.delete(soul);
};

/** Whether Souls can be drawn here. Ask first: it makes the sheet they are drawn on. */
export const supported = (): boolean => {
  if (surface === undefined) {
    surface = open();
    if (surface !== null) {
      const { gl, sheet } = surface;
      sheet.addEventListener("webglcontextlost", (event) => {
        // Without this it never comes back.
        event.preventDefault();
        goes();
      });
      sheet.addEventListener("webglcontextrestored", () => {
        textures.clear();
        raw = null;
        compile(gl);
        comes();
        later(flush);
      });
      compile(gl);
    }
  }
  return surface !== null;
};
