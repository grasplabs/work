// The brush: one WebGL2 context that draws any number of Souls. It knows nothing of how they feel; it is
// handed their numbers (rig.js) and draws what they say.
// Their bodies are painted first, whole, into a smaller picture. That picture is softened twice, a little for
// the body itself and widely for the glow round it, and laid down. What is crisp is then drawn over it.
// However many pictures are asked for at once, all of them go through these steps together, side by side on one page: a
// graphics card is slowed down by going from step to step far more than by how much there is to paint in each.
import { grid, hand, stalk, thinned, tube } from "./geometry.js";
import { skin as usual } from "./look.js";
import { ARM, CROWN, KIN, POOLS, RINGS, SIZE, SLITS, TOUCH, programs as sources, slots } from "./shaders.js";
import { formOf } from "./shapes.js";

// The painting, and the smaller pictures it is softened in, as shares of the canvas.
const SIZES = [1, 1 / 2, 1 / 4, 1 / 8];
const PAINTED = 0.95e6; // his body is painted in no more pixels than this, however large the canvas: it is softened anyway
const SMALL = 2.6e5; // a picture with fewer pixels than this is painted finer, or the light beside his arms would be lost
const SPREAD = 1.95; // how wide one pass of the blur is, in pixels, at a step of one
// What moves fast is painted at several moments between his last picture and this one, and those become one picture: as in a
// film, where the shutter stays open for a while. So a hand that goes by is a stroke through the air and not five hands.
const MOMENTS = 8; // at most so many
const APART = 2.5; // how far he may be from one of them to the next, in pixels of the canvas
const OPENED = 2.2e6; // how many pixels all moments of one go may have together; beyond that they are painted less finely, which nobody sees at that speed
const LEAST = 0.4; // but not less finely than this, as a share of the picture: on a very large canvas they get more room instead,
const HUGE = 9e6; // up to so many pixels
const STROKES = 0.6e6; // so much room for them there is on the page at least where bodies are painted, beside one moment of everybody
const IDLE = 900; // a page that was not used for so many goes is given back
// How browsers name what they draw with when there is no graphics card. They work every picture out themselves then, in the page's own time:
// the first one alone takes them many seconds, in which nobody can use the page.
const NO_CARD = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export function createPainter(canvas, { antialias = false, samples = 4 } = {}) {
  const gl = canvas.getContext("webgl2", {
    alpha: true, antialias, premultipliedAlpha: true, powerPreference: "high-performance", stencil: false,
  });
  if (!gl) return null;
  const card = gl.getExtension("WEBGL_debug_renderer_info");
  if (NO_CARD.test(gl.getParameter(card ? card.UNMASKED_RENDERER_WEBGL : gl.RENDERER))) return null;
  const SAMPLES = Math.min(samples, gl.getParameter(gl.MAX_SAMPLES));
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const made = {};
  const compile = () => {
    for (const [name, { vertex, fragment }] of Object.entries(sources)) {
      const p = gl.createProgram();
      const parts = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, text]) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, text);
        gl.compileShader(s);
        gl.attachShader(p, s);
        return s;
      });
      gl.linkProgram(p);
      made[name] = { p, parts, ready: false };
    }
    gl.flush();
  };
  const units = { uPaint: 0, uDeep: 1, uSoftly: 2, uNear: 3, uWidely: 4 };
  // The shaders are built beside the page; asking for the result too early would hold everything up.
  const ready = () => {
    for (const [name, m] of Object.entries(made)) {
      if (m.ready) continue;
      if (parallel && !gl.getProgramParameter(m.p, parallel.COMPLETION_STATUS_KHR)) return false;
      if (!gl.getProgramParameter(m.p, gl.LINK_STATUS)) {
        const log = m.parts.map((s) => gl.getShaderInfoLog(s)).join("\n") + gl.getProgramInfoLog(m.p);
        throw Error(`${name}: ${log}`);
      }
      const block = gl.getUniformBlockIndex(m.p, "Soul");
      if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(m.p, block, 0);
      gl.useProgram(m.p);
      const at = (n) => gl.getUniformLocation(m.p, n);
      for (const n of ["uSide", "uAlong", "uLevel", "uGlow", "uEdge", "uEdgeB", "uAt", "uIn", "uPixel", "uHang", "uSlits", "uSlit", "uFade", "uWhere", "uMany", "uSize"]) m[n] = at(n);
      for (const [n, unit] of Object.entries(units)) {
        const where = at(n);
        if (where) gl.uniform1i(where, unit);
      }
      m.ready = true;
    }
    return true;
  };

  // ------------------------------------------------------------ pictures to paint in
  const plain = (unit) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    ]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const kept_ = []; // the pages last painted on, the newest first
  const texture = (unit, format, w, h, near = false) => {
    const t = plain(unit);
    if (near) for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    return t;
  };
  const small = (w, h) => {
    const colour = texture(0, gl.RGBA8, w, h);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
    return { w, h, colour, frame };
  };
  /**
   * The painting itself: what he looks like, and how far away he is. finely: it is painted in four places a pixel. deep: whether anybody
   * asks later how far away he is there.
   */
  function painting(w, h, finely = SAMPLES > 1, deep = true) {
    const p = small(w, h);
    if (deep || !finely) {
      p.depth = texture(1, gl.DEPTH_COMPONENT24, w, h, true);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, p.depth, 0);
    }
    [p.finely, p.deep] = [finely, deep];
    return p;
  }
  const letGo = (p) => {
    gl.deleteFramebuffer(p.frame);
    if (p.colour) gl.deleteTexture(p.colour);
    if (p.depth) gl.deleteTexture(p.depth);
    for (const r of p.stores ?? []) gl.deleteRenderbuffer(r);
  };
  // A painting is small, so its edge has to be exact: every pixel of it looks in four places. Without that a side that is nearly straight up
  // would come out in steps. That takes eight times the room of a picture, and nobody needs it for longer than one step: so all of
  // them share one sheet for it, as wide as the widest of them and as tall as the tallest.
  let four_ = null;
  let open_ = null; // the page of the moments (`filmFor`)
  const largest = () => [...kept_, ...(open_?.finely ? [open_] : [])].reduce(([w, h], p) => [Math.max(w, p.w), Math.max(h, p.h)], [0, 0]);
  const tear = () => {
    if (four_) letGo(four_);
    four_ = null;
  };
  /** A sheet that was made for others is not kept when it is far too large for these. */
  const trim = () => {
    const [w, h] = largest();
    if (four_ && four_.w * four_.h > 1.5 * w * h) tear();
  };
  function sheetFor(p) {
    if (four_ && four_.w >= p.w && four_.h >= p.h) return four_;
    tear();
    const [w, h] = largest();
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    const stores = [[gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]].map(([format, place]) => {
      const r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, SAMPLES, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, r);
      return r;
    });
    four_ = { w, h, frame, stores };
    return four_;
  }
  /** Where this painting is painted. */
  const onto_ = (p) => gl.bindFramebuffer(gl.FRAMEBUFFER, (p.finely ? sheetFor(p) : p).frame);
  /**
   * What was painted in four places a pixel goes over into the picture that is read from. box: only so much of it is in use. What nobody reads
   * any more is said to be waste: a phone paints in small tiles, and else carries all of them out to its memory after every step.
   */
  function settle(p, box) {
    if (!p.finely) {
      if (!p.deep) gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
      return;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, four_.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, p.frame);
    gl.blitFramebuffer(...box, ...box, p.deep ? gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
  }

  const burn = ({ whole, steps }) => [whole, ...steps.flat()].forEach(letGo);
  /** Nobody is there to be painted for now: all its pages are given back. Whoever comes next gets new ones. */
  const rest = () => {
    kept_.splice(0).forEach(burn);
    if (open_) letGo(open_);
    open_ = null;
    tear();
  };
  /** A new page, and the smaller ones it is softened on. Beside the last one, no other is kept. */
  function pageOf(w, h) {
    for (const old of kept_.splice(1)) burn(old);
    kept_.unshift({ w, h, whole: painting(w, h), steps: SIZES.slice(1).map((k) => [small(w * k, h * k), small(w * k, h * k)]), used: go });
    trim();
    return kept_[0];
  }
  /**
   * A page with room for so much painting (`roomFor`). One that is there already will do if it is not far too large: making a new one
   * takes longer than a frame may take.
   */
  function pageFor({ tall, least }) {
    const at = kept_.findIndex((p) => p.h >= tall(p.w) && p.w * p.h <= 2.6 * least + 2e5);
    if (at > 0) kept_.unshift(...kept_.splice(at, 1));
    if (at < 0) {
      // Some widths hold them with less to spare than others. The sheet above counts most.
      const side = Math.sqrt(least);
      const [W, H] = kept_.length ? [kept_[0].w, kept_[0].h] : [0, 0];
      let [w, h, best] = [0, 0, Infinity];
      for (let wide = Math.ceil((0.6 * side) / 128) * 128; wide <= 1.8 * side || best === Infinity; wide += 128) {
        const high = tall(wide);
        const all = wide * high + 3 * Math.max(wide, W) * Math.max(high, H);
        if (all < best) [w, h, best] = [wide, high, all];
      }
      pageOf(w, h);
    }
    kept_[0].used = go;
    // What nobody has needed for a while is given back, and then the sheet need not be larger than what is left.
    if (kept_.length > 1 && go - kept_[1].used > IDLE) {
      burn(kept_.pop());
      tear();
    }
    return kept_[0];
  }

  /** How many pixels the moments of one go get, when they would be so many as finely as their pictures are. */
  const openedTo = (much) => Math.max(OPENED, Math.min(HUGE, LEAST ** 2 * much));
  /**
   * Where the moments of one picture stand side by side before they become one: as large from the first picture on as it will ever be. Only
   * on a very large canvas it grows once more, when the first of them moves so fast that he needs it.
   */
  function filmFor(pictures, much) {
    let area = much;
    let wide = 0;
    for (const { smear, moments, width, height, many } of pictures) {
      if (many > 1 || smear > 0) wide = Math.max(wide, width);
      if (smear > 0) area += Math.min(moments, MOMENTS) * width * height;
    }
    // One that nobody has needed for a while is given back, and so is one that is far too large by now.
    const idle = open_ && go - open_.used > IDLE, calm = open_ && go - open_.grew > IDLE;
    if (!wide) {
      if (idle) {
        letGo(open_);
        open_ = null;
        trim();
      }
      return open_;
    }
    let w = Math.min(2048, Math.max(1536, wide));
    let h = Math.ceil((1.2 * Math.min(area, OPENED)) / w / 64) * 64;
    const needs = openedTo(much);
    if (needs > OPENED && open_?.w * open_?.h > 1.1 * needs) {
      open_.used = open_.grew = go;
      return open_;
    }
    if (needs > OPENED) {
      // All moments of all of them, wherever they reach: on which width does that lie best?
      const full = pictures.filter((p) => p.smear > 0 || p.many > 1).map((p) => ({ picture: { ...p, many: Math.max(p.many, Math.min(p.moments, MOMENTS)), way: { box: all() } }, at: [] }));
      const every = full.reduce((n, { picture: p }) => n + p.many * p.width * p.height, 0);
      const less = Math.sqrt(openedTo(every) / every);
      let best = Infinity;
      for (let wide_ = 1536; wide_ <= 4096; wide_ += 128) {
        const [right, high] = side_by_side(full, less, wide_);
        if (right <= wide_ && high <= 8192 && wide_ * high < best) [w, h, best] = [wide_, Math.ceil(high / 64) * 64, wide_ * high];
      }
    }
    if (open_ && open_.w * open_.h >= w * h && !(calm && open_.w * open_.h > 2 * w * h)) {
      open_.used = go;
      return open_;
    }
    if (open_) letGo(open_);
    // What moves needs no finer edge, unless the pixels are large.
    open_ = painting(w, h, antialias && SAMPLES > 1, false);
    open_.used = open_.grew = go;
    trim();
    return open_;
  }
  /** Lays them all on it, the tall ones first, row after row, when each is `less` as large as its picture. Says how much of it that takes. */
  function side_by_side(strokes, less, wide) {
    let x = 0, y = 0, row = 0, w = 0;
    for (const s of strokes) {
      const { width, height, way: { box } } = s.picture;
      const [W, H] = [Math.round(width * less), Math.round(height * less)];
      // Even numbers: a shader finds out how fast something changes from pixels two by two, and an outline comes out a little different where
      // those two are not the same ones as in the last picture.
      const [l, b, r, t] = (s.tile = [2 * Math.floor((box[0] * W) / 2), 2 * Math.floor((box[1] * H) / 2), 2 * Math.ceil((box[2] * W) / 2), 2 * Math.ceil((box[3] * H) / 2)]);
      s.in = [l / W, b / H, r / W, t / H];
    }
    for (const { tile: [l, b, r, t], at, picture } of [...strokes].sort((p, q) => q.tile[3] - q.tile[1] - p.tile[3] + p.tile[1])) {
      for (let k = 0; k < picture.many; k++) {
        if (x && x + r - l > wide) [x, y, row] = [0, y + row, 0];
        at[k] = [x, y];
        x += r - l;
        w = Math.max(w, x);
        row = Math.max(row, t - b);
      }
    }
    return [w, y + row];
  }

  // ------------------------------------------------------------ shapes
  const buffer = (data, target = gl.ARRAY_BUFFER, use = gl.STATIC_DRAW) => {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, use);
    return b;
  };
  const point = (slot, size, stride, offset, divisor = 0) => {
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(slot, divisor);
  };
  const mesh = (shape, layout) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    buffer(shape.data);
    let offset = 0;
    layout.forEach((size, slot) => {
      point(slot, size, shape.stride, offset);
      offset += size;
    });
    buffer(shape.index, gl.ELEMENT_ARRAY_BUFFER);
    gl.bindVertexArray(null);
    return { vao, n: shape.index.length };
  };
  /** A flat piece, and as many of them at once as there are places on the page: four numbers for where, three for how wide each is softened. */
  const quads = () => {
    const quad = mesh({ data: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), stride: 2, index: new Uint16Array([0, 1, 3, 0, 3, 2]) }, [2]);
    gl.bindVertexArray(quad.vao);
    const places = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, places);
    point(1, 4, 7, 0, 1);
    point(2, 3, 7, 4, 1);
    gl.bindVertexArray(null);
    return { quad, places };
  };
  const kept = { arm: [], hand: [], stalk: [], quad: null, places: null, clay: new Map() };
  // What everybody has alike: arms, hands, what grows on a head. Each three times, with fewer and fewer corners (`fewer`). It is made in steps:
  // all at once it would take longer than a frame may.
  const steps_ = [
    () => Object.assign(kept, quads()),
    () => (kept.arm = [tube(28, 44), tube(28, 22, 3), tube(20, 16, 3, 28)].map((shape) => mesh(shape, [4]))),
    ...[31, 22, 15].map((n, i) => () => (kept.hand[i] = mesh(hand(n), [3, 2, 3]))),
    () => (kept.stalk = [stalk(), stalk(16, 20), stalk(12, 12)].map((shape) => mesh(shape, [2]))),
  ];
  const shared = () => {
    while (steps_.length) steps_.shift()();
    return kept;
  };
  /** One step of that, for whoever has time now. Says whether something is left. */
  const share = () => {
    steps_.shift()?.();
    return steps_.length > 0;
  };
  // Which places make a triangle is the same for every body and for every head.
  const lists = new Map();
  const listOf = (index) => lists.get(index) ?? lists.set(index, { index: buffer(index, gl.ELEMENT_ARRAY_BUFFER), n: index.length }).get(index);
  /**
   * The surfaces of one Soul on the graphics card, each three times: all of its places, every second and every fourth, both ways (`fewer`). Every
   * body has the same number of places, and so has every head.
   */
  const clay = (name) => {
    const { clay: known } = shared();
    if (!known.has(name)) {
      const { build, surface, skull } = formOf(name);
      const up = (surface_, nu, nv) => {
        const all = grid(surface_, nu, nv);
        // One after the other: each is only lent, and the next one is written over it.
        return [1, 2, 4].map((k) => {
          const { data, index } = k > 1 ? thinned(all.data, nu, nv, k) : all;
          return { points: buffer(data), list: listOf(index) };
        });
      };
      gl.bindVertexArray(null);
      known.set(name, { body: up(surface, 160, 110), head: up(skull, 96, 72), folds: Boolean(build.body.balls) });
    }
    return known.get(name);
  };
  /** Nobody is him any more: his surfaces need no room on the card. */
  const forget = (name) => {
    const { clay: known } = shared();
    const c = known.get(name);
    if (!c) return;
    for (const g of [...c.body, ...c.head]) gl.deleteBuffer(g.points);
    known.delete(name);
  };
  /** One shape on its way to another, or, most of the time, twice the same: with all corners, with fewer, and with very few. */
  const pair = (a, b) => a.map(({ list: { index, n } }, k) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    [a, b].forEach((g, j) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, g[k].points);
      [0, 1, 2].forEach((i) => point(j * 3 + i, 3, 9, i * 3));
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bindVertexArray(null);
    return { vao, n };
  });
  const shapes = (me, from, to) => {
    for (const k of ["body", "head"]) {
      for (const s of me[k] ?? []) gl.deleteVertexArray(s.vao);
      me[k] = pair(clay(from)[k], clay(to)[k]);
    }
    // Where two balls of a cloud meet he has a fold narrower than two places: with every second one it would get stairs (Puff's chin).
    me.folds = clay(from).folds || clay(to).folds;
    me.name = from;
    me.next = to;
  };

  const numbersOn = () => {
    const block = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, block);
    gl.bufferData(gl.UNIFORM_BUFFER, SIZE * 4, gl.DYNAMIC_DRAW);
    return block;
  };
  /** What one Soul needs of his own on the graphics card. */
  function add(name) {
    // was: his numbers as they were in his last picture. between: those of the moments since then. eye: where he is seen, and was (`see`).
    const eye = { go: 0, all: false, bodily: true, now: new Float64Array(MARKS * 4), known: null, wasBodily: true, then: new Float64Array(MARKS * 4) };
    const me = { block: numbersOn(), name: null, next: null, was: null, between: [], eye };
    shapes(me, name, name);
    return me;
  }
  /** Lets go of it again. */
  function drop(me) {
    for (const b of [me, ...me.between]) gl.deleteBuffer(b.block);
    for (const s of [...me.body, ...me.head]) gl.deleteVertexArray(s.vao);
  }

  const use = (name) => {
    gl.useProgram(made[name].p);
    return made[name];
  };
  const run = (m) => {
    gl.bindVertexArray(m.vao);
    gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
  };
  const bind = (unit, t) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
  };
  const always = () => true;
  const bodied = (soul) => !(soul.only >= 1);
  const crowned = (soul) => soul.crown;
  /** Whether this hand of his, the left or the right one, is to be seen: it is not when that arm lies melted into his side. */
  const loose = [0, 1].map((side) => (soul) => bodied(soul) && (soul.melt?.[side] ?? 0) < 0.985 && !(soul.only > 0.7));

  // The places that say how far he reaches, and how far he has moved: on his head, on what grows there, on his body, along his arms and
  // at his hands. Which of the matrices among his numbers each is told in, or -1: it is where it is. All of this is done for everybody
  // in every picture, so it is only numbers in rows that stay.
  const { uVP, uRoot, uHead, uHalf, uForm, uCrown, uCut, uBend, uSoft, uArm, uHandL, uHandR, uScreen, uPlace, uPage, uOut } = slots;
  const told = Int16Array.from([
    ...Array(4 + CROWN * 2).fill(uHead), ...Array(3).fill(uRoot), ...Array(ARM).fill(-1), uHandL, uHandR,
  ]);
  const MARKS = told.length;
  /** Whether it is on his head (0), at his left hand or his right (1, 2) or on his body (3): each of those has its own way to go (`moved`). */
  const partOf = Int8Array.from(told, (m, k) => (k < 4 ? 0 : m === uRoot ? 3 : m === uHandL ? 1 : m === uHandR ? 2 : -1));
  const mark = new Float64Array(MARKS * 4); // each: where it is, and how far round it there is something of him. Less than nought: it is not there
  /**
   * Where those are in his picture, from 0 to 1, and how far round them, as a share of its height. False if one lies behind who looks.
   * U: his numbers. only: 1 when nothing but his head is there.
   */
  function see(U, only, out) {
    const hw = U[uHalf], hh = U[uHalf + 1], hd = U[uHalf + 2], big = U[uForm + 2];
    mark[3] = Math.max(hw, hh, hd) * big * 1.35;
    mark[6] = hd;
    mark[8] = hw;
    mark[13] = hh;
    let n = 16;
    for (let i = 0; i < CROWN; i++) {
      const c = uCrown + i * 16;
      const long = U[c + 7], wide = U[c + 11];
      const r = !(U[c + 3] < -0.5 || long < 0.004) ? (wide + 0.3 * long) * big : -1;
      for (let s = 0.5; s <= 1; s += 0.5, n += 4) {
        mark[n] = U[c] * hw + (U[c + 4] * s + U[c + 8] * s * s) * long;
        mark[n + 1] = U[c + 1] * hh + (U[c + 5] * s + U[c + 9] * s * s) * long;
        mark[n + 2] = U[c + 2] * hd + (U[c + 6] * s + U[c + 10] * s * s) * long;
        mark[n + 3] = r;
      }
    }
    const bodily = only < 1;
    // His body as a barrel with room to spare: pressed flat, swollen, swaying and bent.
    const wide = 1.095 * U[uCut + 2] * 1.42, high = U[uBend + 3];
    for (let k = 0; k < 3; k++, n += 4) {
      const h = k === 0 ? 0 : k === 1 ? 0.5 : 1.1;
      mark[n] = U[uBend] * high * h * h * 0.6;
      mark[n + 1] = high * h * Math.max(0.7, U[uSoft]);
      mark[n + 2] = U[uBend + 1] * high * h * h * 0.6;
      mark[n + 3] = bodily ? wide * (h > 1 ? 0.6 : 1) * big : -1;
    }
    for (let i = 1; i < ARM * 2; i += 2, n += 4) {
      const a = uArm + i * 4;
      mark[n] = U[a];
      mark[n + 1] = U[a + 1];
      mark[n + 2] = U[a + 2];
      mark[n + 3] = bodily ? U[a + 3] * 1.3 : -1;
    }
    for (let k = 0; k < 2; k++, n += 4) {
      const m = k ? uHandR : uHandL;
      mark[n + 1] = 0.18;
      mark[n + 3] = bodily ? 0.3 * Math.sqrt(U[m] * U[m] + U[m + 1] * U[m + 1] + U[m + 2] * U[m + 2]) : -1;
    }

    const near = U[uScreen + 2] * 0.5;
    for (let i = 0, k = 0; k < MARKS; k++, i += 4) {
      const r = (out[i + 3] = mark[i + 3]);
      if (r < 0) continue;
      const m = told[k];
      let x = mark[i], y = mark[i + 1], z = mark[i + 2];
      if (m >= 0) {
        const a = U[m] * x + U[m + 4] * y + U[m + 8] * z + U[m + 12];
        const b = U[m + 1] * x + U[m + 5] * y + U[m + 9] * z + U[m + 13];
        z = U[m + 2] * x + U[m + 6] * y + U[m + 10] * z + U[m + 14];
        x = a;
        y = b;
      }
      const w = U[uVP + 3] * x + U[uVP + 7] * y + U[uVP + 11] * z + U[uVP + 15];
      if (!(w > 0.3)) return false;
      out[i] = ((U[uVP] * x + U[uVP + 4] * y + U[uVP + 8] * z + U[uVP + 12]) / w) * 0.5 + 0.5;
      out[i + 1] = ((U[uVP + 1] * x + U[uVP + 5] * y + U[uVP + 9] * z + U[uVP + 13]) / w) * 0.5 + 0.5;
      out[i + 2] = (r * near) / w;
    }
    return true;
  }
  // Each is only looked for once in a picture, and what was found stays until the next: then it is where he was.
  let go = 0; // the how-manieth picture this is
  /** Where he is seen now, or null if a part of him is behind who looks. */
  function seen({ gpu, numbers, only }) {
    const { eye } = gpu;
    if (eye.go !== go) {
      eye.go = go;
      eye.all = see(numbers, only, eye.now);
      eye.bodily = only < 1;
    }
    return eye.all ? eye.now : null;
  }
  /** And where in his last picture. */
  function saw({ gpu, only }) {
    const { eye } = gpu;
    if (eye.known === null || eye.wasBodily !== only < 1) {
      eye.known = see(gpu.was, only, eye.then);
      eye.wasBodily = only < 1;
    }
    return eye.known ? eye.then : null;
  }
  const slits = new Float32Array(SLITS * 8);
  const spot = [0, 0, 0];
  /** Where a place on the stage is in his picture, in pixels from its lower left corner, and how large a unit is there. */
  function onPicture(V, x, y, z, width, height) {
    const w = V[3] * x + V[7] * y + V[11] * z + V[15];
    spot[0] = ((V[0] * x + V[4] * y + V[8] * z + V[12]) / w * 0.5 + 0.5) * width;
    spot[1] = ((V[1] * x + V[5] * y + V[9] * z + V[13]) / w * 0.5 + 0.5) * height;
    spot[2] = Math.hypot(V[1], V[5], V[9]) / w * 0.5 * height;
    return w > 0;
  }
  /**
   * Where several stand in one picture most narrow gaps are between two of them, and only beside an arm that hangs there is a slit you
   * look through. These are its lines (`slit` in shaders.js): shoulder, elbow, wrist, his body on the left. Says how many.
   */
  function slitsOf(shows, width, height) {
    let n = 0;
    for (const { numbers: U, only } of shows) for (let side = 0; side < 2 && n < SLITS; side++) {
      const hangs = U[slots.uMelt + 2 + side];
      if (hangs < 0.02 || only > 0.5) continue;
      const V = U.subarray(slots.uVP, slots.uVP + 16);
      const a = slots.uArm + (side * ARM + 3) * 4, m = slots.uArm + (side * ARM + 7) * 4, b = slots.uArm + (side * ARM + ARM - 1) * 4, c = slots.uBellyBall;
      if (!onPicture(V, U[a], U[a + 1], U[a + 2], width, height)) continue;
      const [ax, ay] = spot;
      onPicture(V, U[m], U[m + 1], U[m + 2], width, height);
      const [mx, my, unit_] = spot;
      onPicture(V, U[b], U[b + 1], U[b + 2], width, height);
      const [bx, by] = spot;
      onPicture(V, U[c], U[c + 1], U[c + 2], width, height);
      const left = (bx - ax) * (spot[1] - ay) - (by - ay) * (spot[0] - ax) > 0;
      const i = n++ * 8;
      slits[i] = left ? ax : bx;
      slits[i + 1] = left ? ay : by;
      slits[i + 2] = mx;
      slits[i + 3] = my;
      slits[i + 4] = left ? bx : ax;
      slits[i + 5] = left ? by : ay;
      slits[i + 6] = 3.4 * U[m + 3] * unit_;
      slits[i + 7] = hangs;
    }
    return n;
  }
  const between_ = new Float64Array(MARKS * 4);
  const all = () => [0, 0, 1, 1];
  const nothing = () => [1, 1, 0, 0];
  function enclose(box, marks, { width, height, far }) {
    for (let i = 0; i < marks.length; i += 4) {
      if (!(marks[i + 3] > 0)) continue;
      const a = (marks[i + 2] * height + far) / width, b = marks[i + 2] + far / height;
      box[0] = Math.min(box[0], marks[i] - a);
      box[1] = Math.min(box[1], marks[i + 1] - b);
      box[2] = Math.max(box[2], marks[i] + a);
      box[3] = Math.max(box[3], marks[i + 1] + b);
    }
    return box;
  }
  const within = (box) => {
    for (let i = 0; i < 4; i++) box[i] = Math.min(1, Math.max(0, box[i]));
    return box;
  };
  /**
   * How much of his picture he and his glow can reach: left, bottom, right and top, from 0 to 1. The rest of it is empty, and
   * nothing is done there. far, in the job: how far his light goes, in pixels.
   */
  function reaches(job) {
    const box = nothing();
    for (const { soul, numbers, only } of job.shows) {
      const marks = numbers === soul.numbers ? seen(soul) : see(numbers, only, between_) ? between_ : null;
      if (!marks) return all();
      enclose(box, marks, job);
    }
    return within(box);
  }
  /**
   * How far the fastest place on him has gone since his last picture, in pixels of the canvas, and how much of the picture he and
   * his glow reach on the way. parts: the same for his head, his two hands and his body alone. Nothing, if there was no last picture, or if he is somewhere else altogether.
   */
  function moved(job) {
    const box = nothing();
    let far = 0;
    const parts = [];
    for (const soul of job.souls) {
      const { gpu, name } = soul;
      if (!gpu.was || gpu.whose !== name) return null;
      const now = seen(soul);
      const then = saw(soul);
      if (!now || !then) return null;
      enclose(box, now, job);
      enclose(box, then, job);
      const goes = [0, 0, 0, 0];
      for (let k = 0, i = 0; k < MARKS; k++, i += 4) {
        if (!(now[i + 3] >= 0 && then[i + 3] >= 0)) continue;
        const x = (now[i] - then[i]) * job.width, y = (now[i + 1] - then[i + 1]) * job.height, way = Math.sqrt(x * x + y * y);
        far = Math.max(far, way);
        if (partOf[k] >= 0) goes[partOf[k]] = Math.max(goes[partOf[k]], way);
      }
      parts.push(goes);
    }
    // That far in one picture is no movement but a cut.
    return far > 0.4 * job.height ? null : { far, parts, box: within(box) };
  }
  /** Finds every painting its place on a page that is so wide: the tall ones first, row after row. Says how tall it has to be for that. */
  function arrange(jobs, wide) {
    let x = 0, y = 0, row = 0;
    for (const j of jobs.length > 1 ? [...jobs].sort((a, b) => b.h - a.h) : jobs) {
      if (x + j.w > wide) [x, y, row] = [0, y + row, 0];
      Object.assign(j, { X: x, Y: y });
      x += j.w;
      row = Math.max(row, j.h);
    }
    return y + row;
  }
  const eight = (v) => Math.max(16, Math.ceil(v / 8) * 8);
  /** How finely one of so many moments of a picture is painted, as a share of it: less finely than somebody who stands still. */
  const shareOf = (share, many, most) => (many < 2 ? share : Math.min(share * (many > 2 ? 0.74 : 0.87), Math.sqrt(most / many)));
  /**
   * How much room these pictures need on a page: { tall(wide), least }. With an open shutter that is as much from the first of them on as
   * it will ever be: a page must not grow in the middle of a jump. There is room for the one who needs most of it, of however many
   * moments he is made. But not for everybody to move fast at once: that would be most of the memory all of this takes. When
   * they do, each of those moments is painted a little less finely.
   */
  function roomFor(pictures) {
    let still = 0, more = 0, one = 0, his = 0, him = null; // one: what one moment of him takes, his: how much more all of them do
    let broad = 0, high = 0; // the widest and the tallest there is
    for (const p of pictures) {
      const area = p.share ** 2 * p.width * p.height;
      broad = Math.max(broad, eight(p.width * p.share));
      high = Math.max(high, eight(p.height * p.share));
      const extra = p.smear > 0 ? Math.max(0, Math.min(Math.min(p.moments, MOMENTS) * area, PAINTED * p.quality) - area) : 0;
      still += area;
      more += extra;
      if (extra > his || (extra === his && area > one)) [one, his, him] = [area, extra, p];
    }
    const { width, height, share, quality, moments, smear } = him;
    const others = 1.15 * (still - one) + 1.3 * Math.min(more - his, Math.max(0, STROKES - his));
    const most = smear > 0 ? Math.min(moments, MOMENTS) : 1;
    return {
      least: others + one + his,
      tall(wide) {
        if (wide < broad) return Infinity;
        let tall = 0;
        for (let n = 1; n <= most; n++) {
          const k = shareOf(share, n, (PAINTED * quality) / (width * height));
          tall = Math.max(tall, Math.ceil(n / Math.floor(wide / eight(width * k))) * eight(height * k));
        }
        return Math.ceil(Math.max(high, tall + others / wide) / 64) * 64;
      },
    };
  }
  /**
   * How many corners somebody needs: 0 all there are, 1 every second one, 2 every fourth. Where triangles get smaller than a few pixels a
   * graphics card has more to do with them than with all the rest, and on the way from one corner to the next his outline is then
   * less than a tenth of a pixel off. So that goes by how large he is on the canvas: high is how high his picture is. share: how large
   * his painting is beside it. Of many moments he is painted only while he moves fast: then a quarter of a pixel is not seen either.
   */
  function fewer(U, high, share, many, show, crowd) {
    const V = uVP, r = uRoot + 12;
    const w = U[V + 3] * U[r] + U[V + 7] * U[r + 1] + U[V + 11] * U[r + 2] + U[V + 15];
    const unit = (Math.hypot(U[V + 1], U[V + 5], U[V + 9]) / w) * 0.5 * high * U[uForm + 2]; // so many pixels are one unit of him
    show.few = many > 2 ? (unit < 260 && unit * share < 56 ? 2 : 1) : unit < 270 ? 1 : 0;
    // What of him is crisp has an edge as sharp as the screen, and nothing of it is softened: there a corner more counts.
    show.fine = Math.max(0, show.few - 1);
    show.hands = show.few > 1 ? 1 : unit < 140 ? show.few : 0;
    // In the painting his head and his hands only shine: over them lies what is crisp.
    // Among many that is as good with one level less; whoever is alone in his picture has the line round his head from there.
    show.under = Math.min(2, show.few + (crowd && unit * share < 70 ? 1 : 0));
  }
  /** Whether none of these pictures lies over another. */
  function apart(some) {
    for (let i = 1; i < some.length; i++) for (let k = 0; k < i; k++) {
      const a = some[i], b = some[k];
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) return false;
    }
    return true;
  }
  let spots = new Float32Array(7 * 16);

  /**
   * Draws many pictures in one go. Each: { souls, ...how }.
   * souls: the furthest first, each { gpu, numbers, melt, name, next, crown, only, floor }, which is what a Soul hands out
   * himself (soul.js, `picture`). Nobody can be in two pictures of one go.
   * soft: how far a body is softened, in pixels of the canvas. reach: how far its glow goes. glow: how strong.
   * skin: how he ends (look.js, where `painted` makes all of these). quality: 1, or less for a smaller painting.
   * width, height, x, y: which part of the canvas this picture is, from its lower left corner; left out, it is all of it.
   * over: he comes over what is there already. sides: over which share of his part he runs out at its sides. edge: over how many
   * pixels all of him runs out at the sides, the top and the bottom, so that nothing is ever cut off by his picture's end.
   * share: how large his painting is at most, beside the picture. close: 0 to 1, how much of a tiny hole is filled with the light
   * of those round it: for people who hold each other.
   * smear: for how much of the time between two pictures the shutter is open, 0 to 1. What moves is then painted as it moves. With
   * 0 this picture is one moment, and the next one goes on from it.
   * moments: at most how many of them one picture is made of.
   * thing: something that is no Soul and stands among them: a sheet of paper in somebody's hands. of: for whom of `souls`, by number, it is painted,
   * after his head and before his hands; left out, after everybody. paint(on): paints it. on: { gl, key, V, moment, width, height, page }. key is another
   * one after the card was lost, so what is made for it is kept by that; V: the camera; moment: 0 as in the last picture, 1 as in this
   * one; page: where the painting under it lies on its page (left, bottom, wide, high, as shares), which is in texture unit 0, and how far away
   * everybody is there in unit 1. It paints with colours times their alpha, into the viewport it finds, and uses units from 5 on. box(): how
   * much of the picture it reaches on its way from the last one, from 0 to 1: left, bottom, right, top. far: how many pixels it has gone.
   */
  function drawAll(list) {
    if (!ready()) return false;
    // A graphics card gets ready for each thing it draws, on each kind of page, when it draws it there for the first time, and that
    // can take longer than a frame. So the first time everything is drawn once, also what these do not have: then none of it comes
    // in the middle of a jump.
    if (!rehearsed && list.some((p) => p.smear !== undefined)) {
      rehearsed = true;
      paintAll(list, 2);
      paintAll(list, 1);
    }
    return paintAll(list);
  }
  let rehearsed = false;
  /** rehearsal: 2, all there is to draw, at two moments; 1, all there is, at one; 0, what these pictures need. */
  function paintAll(list, rehearsal = 0) {
    const s = shared();
    go++;
    const pictures = list.map(({ souls, width = canvas.width, height = canvas.height, soft = 8, reach = 26, glow = 1, night = 0, quality = 1, skin = usual, x = 0, y = 0, over = false, sides = 0, edge = null, share = width * height < SMALL ? 0.75 : 0.5, close = 0, smear = null, moments = MOMENTS, thing = null }) => (
      { souls, thing, width, height, soft, reach, glow, night, skin, x, y, over, sides, edge, close, quality, share: Math.min(share, Math.sqrt((PAINTED * quality) / (width * height))), smear, moments, far: 3.1 * Math.hypot(soft, reach, reach * 3.2) }));
    if (!pictures.length) return true;

    // How many moments each of them is made of.
    let much = 0;
    for (const p of pictures) {
      const { width, height, smear } = p;
      p.many = 1;
      p.way = null;
      if (rehearsal === 2 && smear !== null) remember(p.souls);
      if (!(smear > 0) && rehearsal !== 2) continue;
      p.way = moved(p);
      if (!p.way) continue;
      if (p.thing?.box) {
        const [a, b] = [p.way.box, p.thing.box()];
        p.way.box = within([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
        p.way.far = Math.max(p.way.far, p.thing.far ?? 0);
      }
      const [l, b, r, t] = p.way.box;
      p.many = rehearsal === 2 ? 2 : Math.min(p.moments, MOMENTS, Math.max(1, Math.ceil((p.way.far * smear) / APART)));
      if (p.many > 1) much += p.many * (r - l) * width * (t - b) * height;
    }
    // Those moments stand side by side on a page of their own, only as much of each as he reaches on his way, and less finely where they
    // would not all have room there.
    const strokes = pictures.filter((p) => p.many > 1).map((p) => ({ picture: p, tile: null, in: null, all: [], at: [] }));
    const film = filmFor(pictures, much);
    let less_ = Math.min(1, Math.sqrt(openedTo(much) / much));
    let opened = [0, 0];
    while (strokes.length) {
      opened = side_by_side(strokes, less_, film.w);
      if ((opened[0] <= film.w && opened[1] <= film.h) || less_ < 0.01) break;
      less_ *= 0.94;
    }

    // A picture of one moment is one job. One of more is as many, and each of those is a picture of its own, elsewhere.
    const jobs = [];
    for (const p of pictures) {
      const { width, height, many, way, smear, souls, share } = p;
      if (many === 1) {
        // One who stands still has his last moment, and one who begins to move the middle of the way: so nothing ever jumps.
        const shows = souls.map((soul) => (way?.far > 0 ? between(soul, 0, 1 - smear / 2) : { soul, block: soul.gpu.block, numbers: soul.numbers, only: soul.only }));
        p.shows = shows;
        p.moment = way?.far > 0 ? 1 - smear / 2 : 1;
        p.w = eight(width * share);
        p.h = eight(height * share);
        jobs.push(p);
        continue;
      }
      const [W, H] = [Math.round(width * less_), Math.round(height * less_)];
      const own = shareOf(share, many, (PAINTED * p.quality) / (width * height));
      const stroke = strokes.find((s_) => s_.picture === p);
      const [l, b] = stroke.tile;
      for (let k = 0; k < many; k++) {
        const at = 1 - smear + (smear * (k + 0.5)) / many;
        const apart = (smear * less_) / many;
        const shows = souls.map((soul, i) => {
          const him = between(soul, k, at);
          him.numbers.set(way.parts[i].map((v) => v * apart), slots.uApart);
          return him;
        });
        const job = { ...p, stroke, shows, moment: at, apart: Math.min(...way.parts.map((v) => v[3])) * apart, width: W, height: H, soft: p.soft * less_, reach: p.reach * less_, far: p.far * less_, over: false, w: eight(width * own), h: eight(height * own), W_: width * own, H_: height * own };
        [job.X_, job.Y_] = stroke.at[k];
        [job.x, job.y] = [job.X_ - l, job.Y_ - b];
        jobs.push(job);
        stroke.all.push(job);
      }
    }
    const room = roomFor(pictures);
    let page = pageFor(room);
    let high = arrange(jobs, page.w);
    for (let k = 0.94; strokes.length && high > page.h && k > 0.6; k *= 0.94) {
      for (const j of jobs) if (j.stroke) [j.w, j.h] = [eight(j.W_ * k), eight(j.H_ * k)];
      high = arrange(jobs, page.w);
    }
    // They hardly ever lie so badly that it does not hold them.
    if (high > page.h) page = pageOf(page.w, Math.ceil(high / 64) * 64);

    const four = (U, at, a, b, c, d) => {
      U[at] = a;
      U[at + 1] = b;
      U[at + 2] = c;
      U[at + 3] = d;
    };
    const send = (block, U) => {
      gl.bindBuffer(gl.UNIFORM_BUFFER, block);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, U);
    };
    for (const j of jobs) {
      // Where his painting is, as shares of the page, and which part of it is in use.
      j.at = [j.X / page.w, j.Y / page.h, j.w / page.w, j.h / page.h];
      const box = reaches(j);
      const [l, b, r, t] = [Math.floor((box[0] * j.w) / 8) * 8, Math.floor((box[1] * j.h) / 8) * 8, Math.ceil((box[2] * j.w) / 8) * 8, Math.ceil((box[3] * j.h) / 8) * 8];
      j.in = [Math.min(l, j.w - 8), Math.min(b, j.h - 8), Math.max(r, l + 8), Math.max(t, b + 8)];
      const { edge, width, height, stroke } = j;
      const out = edge ? [edge[0] / (stroke?.picture.width ?? width), edge[1] / (stroke?.picture.height ?? height), edge[2] / (stroke?.picture.height ?? height), 0] : [0, 0, 0, 0];
      j.out = out;
      for (const show of j.shows) {
        const { numbers: U, block } = show;
        show.job = j;
        fewer(U, stroke ? height / less_ : height, (j.w / width) * (stroke ? less_ : 1), stroke ? stroke.all.length : 1, show, j.shows.length > 3);
        four(U, uPlace, j.x, j.y, j.sides, 0);
        four(U, uPage, j.at[0], j.at[1], j.at[2], j.at[3]);
        four(U, uOut, out[0], out[1], out[2], out[3]);
        U[uScreen] = width;
        U[uScreen + 1] = height;
        if (stroke) U[uScreen + 3] = Math.max(1.1, height * 0.0021);
        send(block, U);
      }
    }
    for (const { picture: p } of strokes) for (const soul of p.souls) {
      // Of the picture itself only the floor is painted as it is now: its light hardly moves.
      four(soul.numbers, uPlace, p.x, p.y, p.sides, 0);
      send(soul.gpu.block, soul.numbers);
    }
    for (const { souls } of pictures) for (const soul of souls) if (soul.name && (soul.gpu.name !== soul.name || soul.gpu.next !== (soul.next ?? soul.name))) shapes(soul.gpu, soul.name, soul.next ?? soul.name);

    // Everybody is drawn with one shader before the next is taken: to change over costs a graphics card more than what is drawn with it.
    // What belongs to one of them comes in the same order as ever.
    /** Goes to all of these who want it, to where their picture is (`to`), with their numbers in hand. */
    const everyone = (shows, to, wants, draw) => {
      for (const show of shows) {
        if (!rehearsal && !wants(show.soul)) continue;
        to(show.job);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, show.block);
        draw(show);
      }
    };
    const bodies = ({ soul, few }) => run(soul.gpu.body[Math.max(0, few - (soul.gpu.folds ? 1 : 0))]);
    const heads = ({ soul, under }) => run(soul.gpu.head[under]);
    const faces = ({ soul, few }) => run(soul.gpu.head[Math.min(few, 1)]);
    /** An arm or a hand on either side: first all the left ones. */
    const arms = (name, shape, mirrored, shows, to, wants, which = "few") => {
      const m = use(name);
      const draw = (show) => run(shape[show[which]]);
      for (const side of [0, 1]) {
        gl.uniform1i(m.uSide, side);
        if (mirrored) gl.frontFace(side ? gl.CW : gl.CCW);
        everyone(shows, to, wants[side], draw);
      }
      if (mirrored) gl.frontFace(gl.CCW);
    };
    /** What grows on a head: all of it at once. */
    const crowns = (name, shows, to, which) => {
      use(name);
      gl.disable(gl.CULL_FACE);
      everyone(shows, to, crowned, (show) => {
        const { numbers } = show;
        const { vao, n } = s.stalk[show[which]];
        // Only as many as he has: most have two or three of the eight.
        let many = CROWN;
        for (let c = uCrown + (CROWN - 1) * 16; many > 1 && (numbers[c + 3] < -0.5 || numbers[c + 7] < 0.004); c -= 16) many--;
        gl.bindVertexArray(vao);
        gl.drawElementsInstanced(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, 0, many);
      });
      gl.enable(gl.CULL_FACE);
    };

    // Their bodies, whole.
    const { whole } = page;
    onto_(whole);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    // Here nothing is seen through, so the nearest come first: what lies behind them need not be worked out.
    const all_ = jobs.flatMap((j) => j.shows).reverse();
    const onPage = (j) => gl.viewport(j.X, j.Y, j.w, j.h);
    use("body");
    everyone(all_, onPage, bodied, bodies);
    arms("arm", s.arm, false, all_, onPage, [bodied, bodied]);
    arms("hand", s.hand, true, all_, onPage, loose, "under");
    use("headWhole");
    everyone(all_, onPage, always, heads);
    crowns("crown", all_, onPage, "under");
    settle(whole, [0, 0, Math.max(...jobs.map((j) => j.X + j.w)), Math.max(...jobs.map((j) => j.Y + j.h))]);

    // Softened: a little for the body itself, more for the glow close to him, most for the light in the air.
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    const wants = jobs.map((j) => [j.soft, j.reach, j.reach * 3.2].map((far, i) => (far * SIZES[i + 1] * (j.w / j.width)) / SPREAD));
    // A wide blur is several narrow ones after another: one with wide steps would leave echoes of the edge.
    const times = [0, 1, 2].map((i) => Math.min(4, Math.max(...wants.map((w) => Math.max(1, Math.ceil((w[i] / 1.35) ** 2))))));
    if (spots.length < jobs.length * 7) spots = new Float32Array(jobs.length * 14);
    jobs.forEach((j, i) => {
      const [l, b, r, t] = j.in;
      spots.set([(j.X + l) / page.w, (j.Y + b) / page.h, (r - l) / page.w, (t - b) / page.h, ...wants[i].map((w, k) => w / Math.sqrt(times[k]))], i * 7);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, s.places);
    gl.bufferData(gl.ARRAY_BUFFER, spots, gl.DYNAMIC_DRAW, 0, jobs.length * 7);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(s.quad.vao);
    // Emptied first: then the card does not have to fetch what was on it from the last time.
    const onto = (p) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, p.frame);
      gl.clear(gl.COLOR_BUFFER_BIT);
    };
    const each = () => gl.drawElementsInstanced(gl.TRIANGLES, s.quad.n, gl.UNSIGNED_SHORT, 0, jobs.length);
    let from = whole;
    page.steps.forEach(([a, b], i) => {
      const m = use("less");
      onto(a);
      gl.viewport(0, 0, a.w, a.h);
      bind(0, from.colour);
      gl.uniform2f(m.uAlong, 0.5 / from.w, 0.5 / from.h);
      each();
      const n = use("blur");
      gl.uniform3f(n.uLevel, i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
      for (let k = 0; k < times[i] * 2; k++) {
        const [src, to] = k % 2 ? [b, a] : [a, b];
        onto(to);
        bind(0, src.colour);
        gl.uniform2f(n.uAlong, k % 2 ? 0 : 1 / a.w, k % 2 ? 1 / a.h : 0);
        each();
      }
      from = a;
    });

    // Laid down, and over it all that is crisp.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    page.steps.forEach(([a], i) => bind(2 + i, a.colour));
    bind(1, whole.depth);
    const stands = (soul) => soul.floor !== false;
    const floors = (shows, to) => {
      use("floor");
      everyone(shows.filter(({ soul }) => stands(soul)), to, always, () => run(s.quad));
    };
    /** The softened painting, laid down where this picture is. */
    const lay = (j) => {
      const { width, height, shows, skin, soft, reach, sides, out } = j;
      const m = use("lay");
      const share = j.w / width;
      gl.uniform4f(m.uGlow, j.glow, j.night, sides, j.close);
      gl.uniform4f(m.uEdge, skin.sharp, skin.fade, skin.line, skin.lineWide * Math.max(1, height / 900));
      // How far he was really softened: what was asked for, and a little for the small picture itself.
      gl.uniform4f(m.uEdgeB, skin.lineDeep, Math.hypot(soft, 0.75 / (share * SIZES[1])), Math.hypot(soft, reach), j.apart ?? 0);
      gl.uniform4f(m.uAt, j.at[0], j.at[1], j.at[2], j.at[3]);
      gl.uniform4f(m.uIn, j.in[0] / j.w, j.in[1] / j.h, j.in[2] / j.w, j.in[3] / j.h);
      gl.uniform2f(m.uPixel, 1 / width, 1 / height);
      // How much each arm only hangs: beside one that does something a narrow gap is none.
      const his = shows.length === 1 ? shows[0].numbers : null;
      gl.uniform2f(m.uHang, his ? his[slots.uMelt + 2] : 1, his ? his[slots.uMelt + 3] : 1);
      const many = shows.length > 1 ? slitsOf(shows, width, height) : -1;
      gl.uniform1i(m.uSlits, many);
      if (many > 0) gl.uniform4fv(m.uSlit, slits, 0, many * 8);
      gl.uniform3f(m.uFade, out[0], out[1], out[2]);
      run(s.quad);
    };
    /** And over it all that is crisp. */
    const crisp = (shows, to, held = null) => {
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      use("head");
      everyone(shows, to, always, faces);
      crowns("crownCrisp", shows, to, "fine");
      held?.();
      arms("handCrisp", s.hand, true, shows, to, loose, "hands");
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
    };
    const stay = () => {};
    /** Where several stand in one picture each of them is finished before the next, who may stand before him. */
    const laid = (j) => {
      bind(0, whole.colour);
      lay(j);
      const { thing, moment, width, height } = j;
      const put = () => {
        gl.enable(gl.DEPTH_TEST);
        thing.paint({ gl, key: made, V: j.shows[thing.of ?? 0].numbers.subarray(uVP, uVP + 16), moment, width, height, page: j.at });
        // Whatever it needed, the others find everything as it was.
        for (const k of [gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND]) gl.enable(k);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(true);
      };
      j.shows.forEach((show, i) => crisp([show], stay, thing?.of === i ? put : null));
      if (!thing || thing.of !== undefined) return;
      put();
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
    };
    gl.enable(gl.BLEND);
    if (strokes.length) {
      onto_(film);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      for (const { tile: [l, b, r, t], all } of strokes) for (const j of all) {
        gl.viewport(j.x, j.y, j.width, j.height);
        gl.scissor(j.X_, j.Y_, r - l, t - b);
        laid(j);
      }
      gl.disable(gl.SCISSOR_TEST);
      settle(film, [0, 0, ...opened]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!pictures[0].over) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    // Those who are alone in their picture, with nobody else's under it, are finished together as well.
    const inPicture = ({ x, y, width, height }) => gl.viewport(x, y, width, height);
    const alone = jobs.filter((j) => !j.stroke);
    const single = alone.filter((j) => j.shows.length === 1 && !j.over && !j.thing);
    const together = single.length > 1 && apart(single);
    if (together) {
      const shows = single.map((j) => j.shows[0]);
      floors(shows, inPicture);
      bind(0, whole.colour);
      for (const j of single) {
        inPicture(j);
        lay(j);
      }
      crisp(shows, inPicture);
    }
    for (const p of [...(together ? alone.filter((j) => !single.includes(j)) : alone), ...strokes]) {
      const { x, y, width, height, over, souls } = p.picture ?? p;
      gl.viewport(x, y, width, height);
      if (over) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, width, height);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);
      }
      if (!p.picture) {
        floors(p.shows, stay);
        laid(p);
        continue;
      }
      floors(souls.map((soul) => ({ soul, block: soul.gpu.block })), stay);
      const m = use("mean");
      const [l, b, r, t] = p.tile;
      bind(0, film.colour);
      gl.uniform4f(m.uIn, ...p.in);
      gl.uniform1i(m.uMany, p.all.length);
      gl.uniform2f(m.uSize, (r - l) / film.w, (t - b) / film.h);
      p.all.forEach((j, i) => {
        wheres[i * 2] = j.X_ / film.w;
        wheres[i * 2 + 1] = j.Y_ / film.h;
      });
      gl.uniform2fv(m.uWhere, wheres);
      run(s.quad);
    }
    gl.bindVertexArray(null);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH]);
    for (const { souls, smear } of pictures) if (smear !== null) remember(souls);
    return true;
  }
  /** Tells where the next picture of these begins, for whoever did not paint the last one: numbers, or else as they are now. */
  function remember(souls, from = null) {
    for (const { gpu, numbers, name } of souls) {
      const { eye } = gpu;
      (gpu.was ??= new Float32Array(SIZE)).set(from ?? numbers);
      gpu.whose = name;
      // What was found out about this picture is what the next one wants to know of the last.
      const known = !from && eye.go === go;
      eye.known = known ? eye.all : null;
      if (known) [eye.now, eye.then, eye.wasBodily, eye.go] = [eye.then, eye.now, eye.bodily, 0];
    }
  }
  const wheres = new Float32Array(MOMENTS * 2);
  /** All that says which colours he has and how far they have come, as runs in his numbers (shaders.js): from, to. */
  const COLOURS = [["uTurn", "uArm"], ["uTint", "uHLamp"], ["uHTint", "uRing"], ["uPat", "uPage"]].map((run) => run.map((k) => slots[k]));
  /** Rows in his numbers in which people change places from one picture to the next: who presses on him, and who stands close to him.
   * n of them, the first at `from`; what else is known of each stands `more` further on. far: nobody comes that far in one picture. */
  const ROWS = [
    { n: TOUCH - 3, from: slots.uTouch + 12, more: [], far: 0.8 },
    { n: KIN, from: slots.uKinA, more: [slots.uKinB - slots.uKinA, slots.uKinC - slots.uKinA], far: 1 },
  ];
  /** His numbers at a moment between his last picture (0) and this one (1), the k-th of those that are needed at once. */
  function between(soul, k, at) {
    const { gpu, numbers } = soul;
    while (gpu.between.length <= k) gpu.between.push({ block: numbersOn(), numbers: new Float32Array(SIZE) });
    const { block, numbers: U } = gpu.between[k];
    const { was } = gpu;
    for (let i = 0; i < SIZE; i++) U[i] = was[i] + (numbers[i] - was[i]) * at;
    // Some of them have become somebody else's since then, and there is no way between those two. When his colour begins to change,
    // who he had become is who he was from now on: halfway he would light up in his new colours, for one picture. And a ring of
    // light takes the place in the row of one that has gone.
    if (numbers[slots.uTurn] < was[slots.uTurn] - 0.5) for (const run of COLOURS) for (let i = run[0]; i < run[1]; i++) U[i] = numbers[i];
    for (let r = slots.uRing; r < slots.uRing + RINGS * 4; r += 4) {
      if (numbers[r + 3] >= was[r + 3]) continue;
      const b = r - slots.uRing + slots.uRingB;
      for (let j = 0; j < 4; j++) {
        U[r + j] = numbers[r + j];
        U[b + j] = numbers[b + j];
      }
    }
    for (let l = slots.uPool; l < slots.uPool + POOLS * 4; l += 4) {
      if (was[l + 3] > 0 && numbers[l + 2] >= was[l + 2]) continue;
      for (let j = 0; j < 4; j++) U[l + j] = numbers[l + j];
    }
    // Each goes on from where he himself was, whichever place in the row he had then. Halfway between two different people there is
    // nobody: a ball as large as he is would lie in his picture there. Who has just come is here at once.
    for (const { n, from, more, far } of ROWS) for (let i = 0; i < n; i++) {
      const p = from + i * 4;
      let best = far * far, who = -1;
      if (numbers[p + 3] > 0) for (let j = 0; j < n; j++) {
        const q = from + j * 4;
        if (!(was[q + 3] > 0) || Math.abs(was[q + 3] - numbers[p + 3]) > 0.3) continue;
        const d = (was[q] - numbers[p]) ** 2 + (was[q + 1] - numbers[p + 1]) ** 2 + (was[q + 2] - numbers[p + 2]) ** 2;
        if (d < best) [best, who] = [d, j];
      }
      for (let f = -1; f < more.length; f++) {
        const at_ = f < 0 ? 0 : more[f];
        for (let c = 0; c < 4; c++) {
          const now = numbers[p + at_ + c];
          U[p + at_ + c] = who < 0 ? now : was[from + who * 4 + at_ + c] * (1 - at) + now * at;
        }
      }
    }
    U[slots.uKin] = numbers[slots.uKin];
    U.fill(0, slots.uApart, slots.uApart + 4);
    return { soul, block, numbers: U, only: soul.only };
  }
  /** One picture. */
  const draw = (souls, how = {}) => drawAll([{ souls, ...how }]);

  /**
   * Of how many moments a picture may be made when one of them takes the card `took` milliseconds, and all may take `time`.
   */
  const momentsIn = (time, took) => Math.max(1, Math.min(MOMENTS, Math.floor(1 + (time / took - 1) / 0.75)));
  /**
   * How many milliseconds the graphics card really takes for what `paint` draws. It is waited for, so ask only while nobody is looking.
   * slow: when the first one takes longer than this there is no need to know it more exactly.
   */
  function cost(paint, { times = 4, slow = 60 } = {}) {
    const dot = new Uint8Array(4);
    const done = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, dot);
    paint();
    done(); // the first one also makes what all of them need
    let from = performance.now();
    paint();
    done();
    const first = performance.now() - from;
    if (first > slow) return first;
    from = performance.now();
    for (let i = 0; i < times; i++) paint();
    done();
    return (performance.now() - from) / times;
  }

  compile();
  /** For tests: its shaders by name. */
  const programs = () => Object.entries(made).map(([name, m]) => [name, m.p]);
  return { gl, ready, add, drop, draw, drawAll, remember, cost, momentsIn, share, warm: clay, forget, rest, programs, lost: () => gl.isContextLost() };
}
