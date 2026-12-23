// The one drawing surface of every live Soul on the page: one WebGL2 context, one frame for all of
// them. A Soul asks for a turn with `ask`; once everything that runs in this frame has asked, all of
// them are drawn side by side on one sheet, and each canvas on the page takes its own piece of it.
import { HEAD, HEAD_VERTEX } from "./head.js";
import { LIMB } from "./limbs.js";
import { spend } from "./pace.js";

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
vec4 curve(float t){vec4 d=vec4(1.+t,t,1.-t,2.-t);vec4 q=d*d,c=q*d;return vec4(-7./18.*c.x+2.*q.x-10./3.*d.x+16./9.,7./6.*c.y-2.*q.y+8./9.,7./6.*c.z-2.*q.z+8./9.,-7./18.*c.w+2.*q.w-10./3.*d.w+16./9.);}
void main(){float k=A[3].z;
 if(A[3].w<.5)o=texture(uTex,mix(A[4].xy,A[4].zw,uv))*k;
 else if(A[3].w>2.5){vec2 p=mix(A[4].xy,A[4].zw,uv)*vec2(textureSize(uTex,0))-.5,f=fract(p);ivec2 i=ivec2(floor(p));vec4 X=curve(f.x),Y=curve(f.y),c=vec4(0);
  for(int y=0;y<4;y++)for(int x=0;x<4;x++)c+=X[x]*Y[y]*texelFetch(uTex,i+ivec2(x-1,y-1),0);c.a=clamp(c.a,0.,1.);o=vec4(clamp(c.rgb,0.,c.a),c.a)*k;}
 else if(A[3].w<1.5){float r=length(uv*2.-1.),s=A[4].w,m=s*.67;s=r<.4?mix(s,m,r*2.5):m*max(0.,(1.-r)/.6);o=vec4(A[4].rgb,1)*(s*k);}
 else{vec2 d=A[4].zw-A[4].xy;float t=dot(at-A[4].xy,d)/dot(d,d);vec3 c=A[5].rgb;for(int i=1;i<5;i++)c=mix(c,A[5+i].rgb,clamp((t-A[4+i].a)/(A[5+i].a-A[4+i].a),0.,1.));o=vec4(c,1)*k;}
}`;
const SPACE = 8; // between two pieces, so that none samples its neighbour

let gl = null,
  image,
  late = null,
  programs = null;
const asked = new Set();
const textures = new Map();
export const supported = () =>
  gl !== null || (typeof WebGL2RenderingContext !== "undefined" && start());

function program(vertex, fragment) {
  const p = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ].map(([type, source]) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
    return s;
  });
  gl.bindAttribLocation(p, 0, "a");
  gl.linkProgram(p);
  return { p, shaders };
}
function compile() {
  gl.parallel = gl.getExtension("KHR_parallel_shader_compile");
  programs = {
    piece: program(PIECE_VERTEX, PIECE),
    limb: program(LIMB_VERTEX, LIMB),
    head: program(HEAD_VERTEX, HEAD),
  };
  used = null;
  bound = [];
  blend = "";
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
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
  gl.flush(); // off to the graphics card now, not with the first drawing
}
function start() {
  image = document.createElement("canvas");
  image.width = WIDE;
  image.height = HIGH;
  gl = image.getContext("webgl2", {
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
  });
  if (!gl) {
    return false;
  }
  image.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    programs = null;
  });
  image.addEventListener("webglcontextrestored", () => {
    textures.clear();
    raw.size = 0;
    raw.texture = raw.frame = null;
    compile();
  });
  compile();
  return true;
}
// The shaders compile beside the page: asking for the result too early would hold everything up.
function made(k) {
  const it = programs?.[k];
  if (!it) {
    return false;
  }
  if (it.made) {
    return true;
  }
  const { p, shaders } = it;
  if (
    gl.parallel &&
    !gl.getProgramParameter(p, gl.parallel.COMPLETION_STATUS_KHR)
  ) {
    return false;
  }
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw Error(
      gl.getProgramInfoLog(p) ||
        shaders.map((s) => gl.getShaderInfoLog(s)).join("\n")
    );
  }
  const at = (n) => gl.getUniformLocation(p, n);
  programs[k] = { p, made: true, list: at("A") ?? at("U"), quad: at("Q") };
  use(k);
  ["uOutline", "uContour", "uTex"].forEach((n, i) => gl.uniform1i(at(n), i));
  return true;
}
const ready = () => ["piece", "limb", "head"].every(made);

// What is set now, so nothing is set twice.
let used = null;
let bound = [];
let blend = "";
const use = (k) => {
  const p = programs[k];
  if (used !== p) {
    gl.useProgram((used = p).p);
  }
  return p;
};
const bind = (unit, t) => {
  if (bound[unit] !== t) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, (bound[unit] = t));
  }
};
// "over" lays a piece on what is there, "atop" only where something is there already.
const mode = (m) => {
  if (blend !== m) {
    blend = m;
    gl.blendFunc(m === "atop" ? gl.DST_ALPHA : gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
};
/** A texture made once and shared by all who name it: pixels from `make`, a canvas or [w, h, bytes]. */
export function texture(name, make) {
  let t = textures.get(name);
  if (t) {
    return t;
  }
  const from = make();
  t = gl.createTexture();
  bind(2, t);
  smooth();
  if (Array.isArray(from)) {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      from[0],
      from[1],
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      from[2]
    );
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
  }
  textures.set(name, t);
  return t;
}
export const has = (name) => textures.has(name);

// Where the Soul being drawn stands: its box [x, y, w, h] within its own square of `px` pixels, and
// the corner of the sheet it goes to.
const view = { x: 0, y: 0, sx: 0, sy: 0, fx: 0, fy: 0, tw: 1, th: 1 };
const A = new Float32Array(40);
const Q = new Float32Array(4);
function place(box, at, tw, th, px) {
  const [x, y, w, h] = box;
  view.sx = 2 / tw;
  view.sy = -2 / th;
  view.x = (at.x - x) * view.sx - 1;
  view.y = ((at.y + y + h) * 2) / th - 1;
  view.fx = at.x - x;
  view.fy = at.y + y + h - px;
  view.tw = tw;
  view.th = th;
  gl.scissor(at.x, at.y, w, h);
}
function piece(m, x, y, w, h, alpha, kind, how) {
  A[0] = m[0];
  A[1] = m[1];
  A[2] = m[2];
  A[3] = m[3];
  A[4] = m[4];
  A[5] = m[5];
  A[6] = view.x;
  A[7] = view.y;
  A[8] = x;
  A[9] = y;
  A[10] = w;
  A[11] = h;
  A[12] = view.sx;
  A[13] = view.sy;
  A[14] = alpha;
  A[15] = kind;
  const p = use("piece");
  mode(how);
  gl.uniform4fv(p.list, A);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
export const stamp = (m, t, x, y, w, h, alpha = 1) => {
  bind(2, t);
  A[16] = 0;
  A[17] = 0;
  A[18] = 1;
  A[19] = 1;
  piece(m, x, y, w, h, alpha, 0, "over");
};
export const light = (m, x, y, w, h, [r, g, b], strength, alpha, how) => {
  A[16] = r;
  A[17] = g;
  A[18] = b;
  A[19] = strength;
  piece(m, x - w, y - h, 2 * w, 2 * h, alpha, 1, how);
};
/** Five colours along a line, over the rectangle: `stops` is [share, colour] five times. */
export const run = (m, line, stops, x, y, w, h, alpha, how) => {
  A.set(line, 16);
  stops.forEach(([s, c], i) => {
    A.set(c, 20 + 4 * i);
    A[23 + 4 * i] = s;
  });
  piece(m, x, y, w, h, alpha, 2, how);
};
/** One of the big shaders over the rectangle [x, y, w, h] of the Soul's square. */
export function shade(kind, values, x, y, w, h, outline, contour) {
  const p = use(kind);
  mode("over");
  if (outline) {
    bind(0, outline);
  }
  if (contour) {
    bind(1, contour);
  }
  Q[0] = view.x + x * view.sx;
  Q[1] = view.y + y * view.sy;
  Q[2] = w * view.sx;
  Q[3] = h * view.sy;
  gl.uniform4fv(p.quad, Q);
  values[0] = view.fx;
  values[1] = view.fy;
  gl.uniform4fv(p.list, values);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function smooth() {
  for (const [k, v] of [
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
  ]) {
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
}
function plainTexture(size) {
  const t = gl.createTexture();
  bind(2, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
  smooth();
  return t;
}
// A small head is drawn at twice its size first and turned from there: those stand on a sheet of
// their own.
const raw = { size: 0, texture: null, frame: null };
function rawSheet(size) {
  if (raw.size >= size) {
    return;
  }
  raw.size = size;
  raw.frame ??= gl.createFramebuffer();
  if (raw.texture) {
    gl.deleteTexture(raw.texture);
  }
  raw.texture = plainTexture(size);
  gl.bindFramebuffer(gl.FRAMEBUFFER, raw.frame);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    raw.texture,
    0
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
/** The head drawn in the first round, box and all, under a transform of its own. `larger`: made larger both ways. */
export function stampRaw(m, soul, larger) {
  const [x, y, w, h] = soul.rawBox;
  const { x: u, y: v } = soul.rawAt;
  const s = raw.size;
  bind(2, raw.texture);
  A[16] = u / s;
  A[17] = (v + h) / s;
  A[18] = (u + w) / s;
  A[19] = v / s;
  piece(m, x, y, w, h, 1, larger ? 3 : 0, "over");
}

// Rows, one after the other. Says how high they come.
function pack(list, box, at, width) {
  let row = 0,
    x = 0,
    y = 0;
  for (const s of list) {
    const [, , w, h] = s[box];
    if (x + w > width) {
      x = 0;
      y += row + SPACE;
      row = 0;
    }
    const p = (s[at] ??= { x: 0, y: 0 });
    p.x = x;
    p.y = y;
    x += w + SPACE;
    if (h > row) {
      row = h;
    }
  }
  return y + row;
}
// The sheet's size changes seldom, as the browser waits for the graphics card each time. It is small for
// one head, else it starts with room for a few whole Souls and doubles when full. It takes a smaller
// size only once half of that has been enough for a while.
const HIGH = 1024,
  SMALL = 512,
  WIDE = 2048;
let roomy = 0;
const fits = (list, w, h, box = "box", at = "at") =>
  list.every((s) => s[box][2] <= w) && pack(list, box, at, w) <= h;
function fitSheet(list) {
  const { width, height } = image;
  const less = height > HIGH ? [WIDE, height / 2] : [SMALL, SMALL];
  if (!fits(list, width, height)) {
    let w = WIDE;
    let h = HIGH;
    while (list.some((s) => s.box[2] > w)) {
      w *= 2;
    }
    while (h < 8192 && !fits(list, w, h)) {
      h *= 2;
    }
    image.width = w;
    image.height = h;
    roomy = 0;
  } else if (width > SMALL && fits(list, less[0], less[1] / 2)) {
    if (++roomy > 240) {
      [image.width, image.height] = less;
      roomy = 0;
    }
  } else {
    roomy = 0;
  }
  pack(list, "box", "at", image.width);
}

/**
 * Draws all who asked. A Soul: `ready()` makes what it still needs, while there is `room`, and says whether it is all there,
 * `measure()` sets `box` (and `rawBox`), then `first()`, `draw()` and `show(sheet, x, y)`.
 */
const souls = [];
const raws = [];
// What a new Soul needs is made a few milliseconds a frame: the others go on meanwhile.
let opened = -99;
export const room = () => {
  const now = performance.now();
  if (now - opened > 12) {
    opened = now;
  }
  return now - opened < 4;
};
function flush() {
  late = null;
  if (asked.size === 0) {
    return;
  }
  if (!ready()) {
    later();
    return;
  }
  const from = performance.now();
  souls.length = raws.length = 0;
  for (const s of asked) {
    if (s.ready()) {
      asked.delete(s);
      s.measure();
      souls.push(s);
      if (s.rawBox) raws.push(s);
    }
  }
  if (raws.length > 0) {
    let size = raw.size || 512;
    while (!fits(raws, size, size, "rawBox", "rawAt")) {
      size *= 2;
    }
    rawSheet(size);
    bind(2, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, raw.frame);
    gl.viewport(0, 0, size, size);
    gl.scissor(0, 0, size, size);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const s of raws) {
      place(s.rawBox, s.rawAt, size, size, s.rawPx);
      s.first();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  if (souls.length > 0) {
    fitSheet(souls);
    const { width, height } = image;
    gl.viewport(0, 0, width, height);
    gl.scissor(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const s of souls) {
      place(s.box, s.at, width, height, s.px);
      s.draw();
    }
    for (const s of souls) {
      s.show(image, s.at.x, height - s.at.y - s.box[3]);
    }
  }
  if (asked.size > 0) {
    later();
  }
  spend(performance.now() - from);
}
const later = () => {
  late ??= requestAnimationFrame(flush);
};
let soon = false;
/** Draws `soul` with all others that ask in this frame. */
export function ask(soul) {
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
}
export const leave = (soul) => asked.delete(soul);
