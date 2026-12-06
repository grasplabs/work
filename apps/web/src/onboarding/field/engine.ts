import { voiceLevel } from "../../voice/voice.ts";
import { readTones } from "../campaign/pixels.ts";
import { drawMarks } from "./marks.ts";
import { FRAGMENT, VERTEX } from "./shader.ts";

// What drives Stephen's field (shader.ts): the canvas's size, the page's
// colours, the pointer, what he holds, and where he rests on this screen.
// One loop, a frame at a time; under reduced motion it draws him once,
// still.

/** A cell's side in CSS pixels: Damsko's own pixel, half a flag's, so he is a fine grain beside them. */
const CELL = 2;

/** Where he rests on a screen and how he moves there, so each screen has its own. */
export interface Pose {
  /** The middle of his light, as parts of the window: 0 to 1 across and down. */
  at: readonly [number, number];
  /** How far it reaches, as parts of the window's width and height. */
  reach: readonly [number, number];
  /** Which silk: any number, another look. */
  seed: number;
  /** How fast he moves: 1 is calm. */
  tempo: number;
  /** How much of him shows at rest: 0 to 1. */
  strength: number;
}

type Rgb = readonly [number, number, number];
type Box = [number, number, number, number];

const UNIFORMS = [
  "u_cells",
  "u_cell",
  "u_time",
  "u_amb[0]",
  "u_palette[0]",
  "u_rest",
  "u_mood",
  "u_pointer",
  "u_holds[0]",
  "u_holdLooks[0]",
  "u_keep[0]",
  "u_trail[0]",
  "u_motion",
] as const;
type Uniform = (typeof UNIFORMS)[number];

interface Layer {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  at: Map<Uniform, WebGLUniformLocation | null>;
}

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
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) === true
    ? shader
    : null;
};

/** A canvas ready to draw the field, or none where WebGL can't run. */
const layerOf = (canvas: HTMLCanvasElement): Layer | null => {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
  });
  if (gl === null) {
    return null;
  }
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (vertex === null || fragment === null || program === null) {
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  const position = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const at = new Map(
    UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)])
  );
  return { canvas, gl, at };
};

const mix = (from: Rgb, to: Rgb, part: number): Rgb => [
  from[0] + (to[0] - from[0]) * part,
  from[1] + (to[1] - from[1]) * part,
  from[2] + (to[2] - from[2]) * part,
];

/** The system's red, as the page resolves it. */
const destructiveOf = (element: Element): string => {
  const probe = document.createElement("span");
  probe.hidden = true;
  element.parentElement?.append(probe);
  probe.style.color = "var(--damsko-destructive)";
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

/** The page's colours as the shader takes them, read from the tokens as the page resolves them. */
const coloursOf = (canvas: HTMLCanvasElement) => {
  const tones = readTones(canvas);
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const context = probe.getContext("2d", { willReadFrequently: true });
  const rgb = (colour: string): Rgb => {
    if (context === null) {
      return [0, 0, 0];
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = colour;
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = context.getImageData(
      0,
      0,
      1,
      1
    ).data;
    return [red / 255, green / 255, blue / 255];
  };
  const ground = rgb(tones.background);
  const night = rgb(tones.night);
  const ink = rgb(tones.ink);
  const pine = rgb(tones.pine);
  const mint = rgb(tones.mint);
  const sea = rgb(tones.sea);
  const lime = rgb(tones.lime);
  const paper = rgb(tones.paper);
  const dark = ground[0] + ground[1] + ground[2] < 1.5;
  // Something went wrong: the same light in the system's own red, its deep and pale tones from it.
  const red = rgb(destructiveOf(canvas));
  const blood = mix(red, night, 0.45);
  const rose = mix(red, paper, 0.4);
  const alarmed: { amb: Rgb[]; palette: Rgb[] } = {
    amb: dark
      ? [
          mix(ground, blood, 0.3),
          mix(ground, blood, 0.62),
          mix(blood, red, 0.35),
          mix(blood, red, 0.85),
        ]
      : [
          mix(ground, red, 0.3),
          mix(ground, red, 0.52),
          mix(red, blood, 0.18),
          mix(red, blood, 0.42),
        ],
    palette: [
      mix(night, blood, 0.5),
      mix(ink, blood, 0.6),
      blood,
      red,
      rose,
      mix(rose, paper, 0.4),
      paper,
    ],
  };
  return {
    alarmed,
    // At rest he is close to the page's own ground; only where he gathers does he light up. On a
    // light page the palest greens would vanish into it: there he is mint, deepening toward pine.
    amb: dark
      ? [
          mix(ground, pine, 0.3),
          mix(ground, pine, 0.62),
          mix(pine, mint, 0.35),
          mix(pine, mint, 0.85),
        ]
      : [
          mix(ground, mint, 0.34),
          mix(ground, mint, 0.6),
          mix(mint, pine, 0.18),
          mix(mint, pine, 0.42),
        ],
    palette: [night, ink, pine, mint, sea, lime, paper],
  };
};

type Colours = ReturnType<typeof coloursOf>;

/** Halfway toward `to` every `halfLife` milliseconds. */
const toward = (
  from: number,
  to: number,
  elapsed: number,
  halfLife: number
): number => to + (from - to) * 0.5 ** (elapsed / halfLife);

const boxOf = (element: Element): Box => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x, y, width, height];
};

/** One thing he holds: its light builds up while he is on it and fades there once he leaves. */
interface Hold {
  element: Element;
  box: Box;
  /** How much of his light is there, 0 to 1. */
  on: number;
  /** He is on it now. */
  held: boolean;
  /** Its corner, read from the page: his light follows it. */
  radius: number;
  /** It paints its own ground: his light runs on under its edge, and its own smooth corner covers it. */
  solid: boolean;
}

/** A colour's alpha, as the browser writes a computed one: after a slash, or rgba's fourth. */
const alphaPattern =
  /(?:\/|^rgba\(.*,)\s*(?<alpha>[\d.]+)(?<percent>%?)\s*\)$/u;

/** Whether a computed background colour hides what is under it. */
const opaque = (colour: string): boolean => {
  if (colour === "transparent") {
    return false;
  }
  const groups = alphaPattern.exec(colour)?.groups;
  if (groups === undefined) {
    return true;
  }
  const alpha = Number(groups.alpha);
  return groups.percent === "%" ? alpha >= 100 : alpha >= 1;
};

/** How many things he lights at once: the one he is on, and those still fading. */
const HOLDS = 4;

/** Everything about him that outlives a canvas: a screen drawn anew finds him as he was. */
interface Him {
  pose: Pose | null;
  /** Where he rests now, on his way to the pose: centre, reach, strength. */
  rest: { x: number; y: number; w: number; h: number; strength: number };
  clock: number;
  pointer: {
    x: number;
    y: number;
    tx: number;
    ty: number;
    on: number;
    there: boolean;
  };
  /** What he holds now and what he still lets go of: each its own light, in its own place. */
  holds: Hold[];
  /** How red he is: 0 calm, 1 while something went wrong, and on his way between. */
  alarm: number;
  /** What his red is on its way to. */
  alarmed: boolean;
  /** Where the pointer has just been: newest first, each fading, his soft wake behind it. */
  trail: { x: number; y: number; on: number }[];
  /** How the pointer is moving, in CSS pixels a second, eased. */
  motion: { x: number; y: number };
}

const him: Him = {
  pose: null,
  rest: { x: 0.5, y: 0, w: 0.8, h: 0.4, strength: 0 },
  clock: 0,
  pointer: { x: 0, y: 0, tx: 0, ty: 0, on: 0, there: false },
  holds: [],
  alarm: 0,
  alarmed: false,
  trail: [],
  motion: { x: 0, y: 0 },
};

/** How many boxes his dots keep clear of (`u_keep` in the shader). */
const KEEPS = 24;
/**
 * What stands on the page that his dots never cross: every control, field, card and block of
 * words (Ruben: "dots cannot go through components", on every screen). Pressable things first, so
 * they are never the ones left out when a page has more than the shader takes.
 */
const KEEP_FIRST =
  'button, a[href], input, textarea, select, [role="button"], [role="dialog"], [role="alert"], [data-slot="prompt-input"], [data-slot="file-input-dropzone"], [data-field-keep]';
const KEEP_THEN =
  '[data-slot="card"], [data-slot="item"], [data-slot="badge"], [data-slot="bubble"], [data-slot="separator"], [role="separator"], hr, h1, h2, h3, p, li, label, output';
/** How often the boxes are read from the page again, in ms: a layout that moves is followed this soon. */
const KEEP_EVERY = 200;

/** The boxes his dots keep clear of now, read from the page now and then (`readKeeps`). */
let keeps: Box[] = [];

/** Reads what stands on the page, as boxes in CSS pixels: on the screen, seen, and not his own canvas. */
const readKeeps = (): Box[] => {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const boxes: Box[] = [];
  const seen = new Set<Element>();
  for (const selector of [KEEP_FIRST, KEEP_THEN]) {
    for (const element of document.querySelectorAll(selector)) {
      if (boxes.length >= KEEPS) {
        return boxes;
      }
      // Inside one already kept clear: its box covers it.
      if (seen.has(element) || element.closest("[aria-hidden=true]") !== null) {
        continue;
      }
      let inside = false;
      for (const kept of seen) {
        if (kept.contains(element)) {
          inside = true;
          break;
        }
      }
      if (inside) {
        continue;
      }
      const box = element.getBoundingClientRect();
      if (
        box.width < 1 ||
        box.height < 1 ||
        box.bottom < 0 ||
        box.right < 0 ||
        box.top > height ||
        box.left > width ||
        getComputedStyle(element).visibility === "hidden"
      ) {
        continue;
      }
      seen.add(element);
      boxes.push([box.left, box.top, box.width, box.height]);
    }
  }
  return boxes;
};

/** How many points of the pointer's trail the shader takes. */
const TRAIL = 8;

/** What stops the drawing on the canvas he is drawn on now; none between two screens. */
let stopDrawing: (() => void) | null = null;

/** Draws him once more as he stands, where he is drawn still (reduced motion); none otherwise. */
let redrawStill: (() => void) | null = null;

const draw = (layer: Layer, colours: Colours) => {
  const { gl, at, canvas } = layer;
  const { pose, rest, pointer } = him;
  const u = (name: Uniform) => at.get(name) ?? null;
  const width = window.innerWidth;
  const height = window.innerHeight;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform2f(u("u_cells"), canvas.width, canvas.height);
  gl.uniform1f(u("u_cell"), CELL);
  gl.uniform1f(u("u_time"), him.clock);
  const red = (calm: Rgb[], alarmed: Rgb[]): number[] =>
    calm.flatMap((tone, place) => mix(tone, alarmed[place] ?? tone, him.alarm));
  gl.uniform3fv(u("u_amb[0]"), red(colours.amb, colours.alarmed.amb));
  gl.uniform3fv(
    u("u_palette[0]"),
    red(colours.palette, colours.alarmed.palette)
  );
  gl.uniform4f(
    u("u_rest"),
    rest.x * width,
    rest.y * height,
    rest.w * width,
    rest.h * height
  );
  // While he speaks, his light swells with his voice: he is heard and seen at once.
  const speaking = 1 + voiceLevel() * 1.4;
  gl.uniform3f(
    u("u_mood"),
    pose?.seed ?? 0,
    pose?.tempo ?? 1,
    rest.strength * speaking
  );
  gl.uniform3f(u("u_pointer"), pointer.x, pointer.y, pointer.on);
  gl.uniform3fv(
    u("u_trail[0]"),
    Array.from({ length: TRAIL }, (_, place) => {
      const point = him.trail[place];
      return point === undefined ? [0, 0, 0] : [point.x, point.y, point.on];
    }).flat()
  );
  gl.uniform2f(u("u_motion"), him.motion.x, him.motion.y);
  const holds = Array.from({ length: HOLDS }, (_, slot) => him.holds[slot]);
  gl.uniform4fv(
    u("u_holds[0]"),
    holds.flatMap((hold) => hold?.box ?? [0, 0, 0, 0])
  );
  gl.uniform4fv(
    u("u_keep[0]"),
    Array.from(
      { length: KEEPS },
      (_, slot) => keeps[slot] ?? [0, 0, 0, 0]
    ).flat()
  );
  gl.uniform3fv(
    u("u_holdLooks[0]"),
    holds.flatMap((hold) =>
      hold === undefined
        ? [0, 0, 0]
        : [hold.on, hold.solid ? 1 : 0, hold.radius]
    )
  );
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
};

/** Him a moment later: on his way to his pose, behind the pointer, round what he attends to. */
const settle = (elapsed: number) => {
  const { pose, rest, pointer } = him;
  if (pose !== null) {
    rest.x = toward(rest.x, pose.at[0], elapsed, 260);
    rest.y = toward(rest.y, pose.at[1], elapsed, 260);
    rest.w = toward(rest.w, pose.reach[0], elapsed, 260);
    rest.h = toward(rest.h, pose.reach[1], elapsed, 260);
    rest.strength = toward(rest.strength, pose.strength, elapsed, 320);
  }
  him.alarm = toward(him.alarm, him.alarmed ? 1 : 0, elapsed, 180);
  const wasX = pointer.x;
  const wasY = pointer.y;
  pointer.x = toward(pointer.x, pointer.tx, elapsed, 110);
  pointer.y = toward(pointer.y, pointer.ty, elapsed, 110);
  if (elapsed > 0) {
    const moved = pointer.there ? 1000 / elapsed : 0;
    him.motion.x = toward(
      him.motion.x,
      (pointer.x - wasX) * moved,
      elapsed,
      90
    );
    him.motion.y = toward(
      him.motion.y,
      (pointer.y - wasY) * moved,
      elapsed,
      90
    );
  }
  pointer.on = toward(pointer.on, pointer.there ? 1 : 0, elapsed, 180);
  // The trail: a new point each time the pointer has gone a little way, each fading behind it.
  const [head] = him.trail;
  if (
    pointer.there &&
    (head === undefined ||
      Math.hypot(head.x - pointer.x, head.y - pointer.y) > 14)
  ) {
    him.trail.unshift({ x: pointer.x, y: pointer.y, on: 1 });
  }
  for (const point of him.trail) {
    // The wake settles slowly behind it.
    point.on = toward(point.on, 0, elapsed, 420);
  }
  him.trail = him.trail.filter((point) => point.on > 0.01).slice(0, TRAIL);
  // Each thing he holds stays where it is; his light builds up there, or fades there.
  for (const hold of him.holds) {
    if (hold.element.isConnected) {
      hold.box = boxOf(hold.element);
    }
    const on = hold.held && hold.element.isConnected;
    hold.on = toward(hold.on, on ? 1 : 0, elapsed, on ? 130 : 90);
  }
  him.holds = him.holds.filter((hold) => hold.held || hold.on > 0.004);
};

/** Him at rest where this screen has him, nothing gathered: what reduced motion shows. */
const rested = () => {
  const { pose, rest, pointer } = him;
  if (pose !== null) {
    const [x, y] = pose.at;
    const [w, h] = pose.reach;
    rest.x = x;
    rest.y = y;
    rest.w = w;
    rest.h = h;
    rest.strength = pose.strength;
  }
  pointer.on = 0;
  him.holds = [];
  him.trail = [];
};

const onMove = (event: PointerEvent) => {
  // A finger is no pointer that rests anywhere: it counts while it touches, and its wake fades
  // once it lifts.
  if (event.pointerType !== "mouse" && event.pressure <= 0) {
    return;
  }
  const { pointer } = him;
  pointer.tx = event.clientX;
  pointer.ty = event.clientY;
  if (!pointer.there) {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }
  pointer.there = true;
};

const onLeave = () => {
  him.pointer.there = false;
};

const onUp = (event: PointerEvent) => {
  if (event.pointerType !== "mouse") {
    him.pointer.there = false;
  }
};

/**
 * He is drawn on this canvas, under the page, from now on, as he is: a
 * screen drawn anew finds him where he was. Each thing he holds gets his
 * light up to its edge, with no line of his own round it (Ruben: never a
 * green ring round a component), and its own picture drawn large in his
 * dither on `marks`, a canvas over the page (marks.ts). Gives what stops it; nothing where WebGL can't
 * run.
 */
export const attachField = (
  canvas: HTMLCanvasElement,
  marks: HTMLCanvasElement
): (() => void) | null => {
  const layer = layerOf(canvas);
  if (layer === null) {
    return null;
  }
  stopDrawing?.();
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let colours = coloursOf(canvas);
  // The light's own colour, as the page resolves it: the colour of the marks he draws.
  let { mint } = readTones(canvas);
  let frame = 0;
  let last = performance.now();
  let keptAt = Number.NEGATIVE_INFINITY;

  const size = () => {
    canvas.width = Math.ceil(window.innerWidth / CELL);
    canvas.height = Math.ceil(window.innerHeight / CELL);
    layer.gl.viewport(0, 0, canvas.width, canvas.height);
  };
  const loop = (now: number) => {
    const elapsed = Math.min(Math.max(now - last, 0), 64);
    last = now;
    him.clock += elapsed / 1000;
    settle(elapsed);
    if (now - keptAt > KEEP_EVERY) {
      keptAt = now;
      keeps = readKeeps();
    }
    draw(layer, colours);
    drawMarks(marks, him.holds, mint, him.clock);
    frame = requestAnimationFrame(loop);
  };
  const run = () => {
    cancelAnimationFrame(frame);
    if (still.matches) {
      rested();
      keeps = readKeeps();
      draw(layer, colours);
      redrawStill = () => {
        keeps = readKeeps();
        draw(layer, colours);
      };
      return;
    }
    redrawStill = null;
    last = performance.now();
    draw(layer, colours);
    frame = requestAnimationFrame(loop);
  };
  const onResize = () => {
    size();
    if (still.matches) {
      draw(layer, colours);
    }
  };
  // A finger's wake starts where it touches.
  const onDown = (event: PointerEvent) => {
    onMove(event);
  };
  const onColours = () => {
    colours = coloursOf(canvas);
    ({ mint } = readTones(canvas));
    if (still.matches) {
      draw(layer, colours);
    }
  };

  size();
  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerdown", onDown);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  document.documentElement.addEventListener("pointerleave", onLeave);
  still.addEventListener("change", run);
  const modes = new MutationObserver(onColours);
  modes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-mode"],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", onColours);

  const stop = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onDown);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    still.removeEventListener("change", run);
    modes.disconnect();
    scheme.removeEventListener("change", onColours);
    if (stopDrawing === stop) {
      stopDrawing = null;
      redrawStill = null;
    }
    drawMarks(marks, [], mint, 0);
  };
  stopDrawing = stop;
  run();
  return stop;
};

/** Something went wrong (`true`), or it is put right: his light turns red, or calm again. */
export const alarmField = (alarmed: boolean) => {
  him.alarmed = alarmed;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    him.alarm = alarmed ? 1 : 0;
    redrawStill?.();
  }
};

/** Where he rests on this screen and how he moves there. */
export const poseField = (pose: Pose) => {
  if (him.pose === null) {
    // His first screen: he is there, not on his way.
    const [x, y] = pose.at;
    const [w, h] = pose.reach;
    him.rest.x = x;
    him.rest.y = y;
    him.rest.w = w;
    him.rest.h = h;
  }
  him.pose = pose;
};

/** He takes hold of an element (and lets go of the one before, which fades where it is). */
const hold = (element: Element | null) => {
  for (const each of him.holds) {
    each.held = false;
  }
  if (element === null) {
    return;
  }
  const kept = him.holds.find((each) => each.element === element);
  if (kept !== undefined) {
    kept.held = true;
    return;
  }
  // His light follows the element's own corner, read from the page.
  const style = getComputedStyle(element);
  const corner = Number(style.borderTopLeftRadius.replace("px", ""));
  him.holds.push({
    element,
    box: boxOf(element),
    on: 0,
    held: true,
    radius: Number.isFinite(corner) ? corner : 0,
    solid: opaque(style.backgroundColor),
  });
  // The faintest that is fading makes room: never more than he can draw.
  while (him.holds.length > HOLDS) {
    const [faintest] = him.holds
      .filter((each) => !each.held)
      .toSorted((a, b) => a.on - b.on);
    him.holds = him.holds.filter((each) => each !== faintest);
  }
};

/** He gathers round an element, a thing to press; `null` lets go. */
export const attendField = (element: Element | null) => {
  hold(element);
};

/** He lets go of this element, if he is on it; one he has moved on to keeps its light. */
export const releaseField = (element: Element) => {
  const held = him.holds.find((each) => each.element === element);
  if (held !== undefined) {
    held.held = false;
  }
};
