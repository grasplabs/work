import { rgb } from "../brain/dot-ink.ts";
import type { Anchor, Peak } from "./contract.ts";

const { sin, cos, exp, min, max, round } = Math;
const grid = 256;
const clamp = (n: number) => min(1, max(0, n));

const density = (peaks: Peak[], a: number, b: number) => {
  let h = 0;
  let nearest = 0;
  let strength = 0;
  let k = 0;
  for (const p of peaks) {
    const px = a - p.anchor.x;
    const py = b - p.anchor.y;
    const d = px * px * 49 + py * py * 31 + px * py * (k % 2 === 0 ? 12 : -12);
    const mass = p.height * exp(-d);
    h += mass;
    if (mass > strength) {
      strength = mass;
      nearest = k;
    }
    k += 1;
  }
  return { h, nearest };
};

// Project a rippled height field from front to back. The slant of the
// sampling lattice follows the coast. Compressed rows trace the contours.
export const surface = async (
  peaks: Peak[],
  compact: boolean,
  signal: AbortSignal
) => {
  const columns = compact ? 508 : 520;
  const rows = compact ? 365 : 370;
  const points = new Float32Array(columns * (rows + 24) * 4);
  const hits = new Uint8Array(grid * grid);
  const labels = peaks.map(({ anchor }) => ({ x: anchor.x, y: 1 }));
  let length = 0;
  const put = (x: number, y: number, ink: number, region: number) => {
    points[length] = x;
    points[length + 1] = y;
    points[length + 2] = ink;
    points[length + 3] = region;
    length += 4;
    hits[round(y * grid) * grid + round(x * grid)] = region + 1;
  };
  const above = new Float32Array(columns);
  const shore = new Float32Array(columns);
  const shoreX = new Float32Array(columns);
  const owners = new Uint8Array(columns);
  const silhouette = new Float32Array(columns).fill(1);
  const row = (j: number) => {
    const v = j / rows;

    let last = 0;
    for (let i = 0; i < columns; i += 1) {
      const x = i / columns;
      const y = v + 0.016 * sin(11 * x + v * 5) + 0.013 * sin(30 * x + v * 9);
      const dx = (x - 0.5) * 2;
      const dy = (y - 0.51) * 2;
      const coastX = x + 0.15 * clamp((y - 0.58) * 3);
      const coast =
        0.88 -
        dx * dx -
        dy * dy +
        0.105 * sin(13 * coastX + 7 * y) +
        0.118 * sin(17 * y - 10 * coastX) +
        0.07 * cos(23 * coastX + 6 * y) +
        0.021 * sin(41 * coastX - 26 * y);
      if (coast < 0 || x < 0.004 || x > 0.996) {
        continue;
      }
      const a = x + 0.008 * sin(23 * y + 11 * x) + 0.004 * sin(51 * x - 32 * y);
      const b = y + 0.017 * sin(x * 17 + y * 7) + 0.008 * cos(36 * x + 24 * y);
      const { h, nearest } = density(peaks, a, b);
      const lift =
        (0.181 * h +
          0.004 * sin(35 * a + 14 * b) +
          0.002 * cos(61 * b - 22 * a)) *
        clamp((1.24 - dx * dx - dy * dy) * 2.1);
      const screen = 0.135 + y * 0.49 - lift;
      const slope = (lift - last) * columns;
      const tilt = (lift - (above[i] ?? 0)) * rows;
      const shade = clamp(
        0.28 - 0.57 * slope + 0.21 * tilt + 0.045 * cos(lift * 172)
      );
      last = lift;
      above[i] = lift;
      if (screen > (silhouette[i] ?? 1)) {
        continue;
      }
      silhouette[i] = screen;
      const shifted =
        x + 0.022 * sin(7 * screen + 4 * x) + 0.016 * sin(14 * screen - 3 * x);
      put(shifted, screen, 0.145 + 0.85 * shade, nearest);
      const label = labels[nearest];
      if (label && Math.abs(x - label.x) < 0.045) {
        label.y = min(label.y, screen);
      }
      if (shore[i] !== 0) {
        continue;
      }
      shore[i] = screen;
      shoreX[i] = shifted;
      owners[i] = nearest;
    }
  };
  // Let input and paints through while preparing the next level. The
  // outgoing terrain remains interactive until the new mesh is complete.
  const prepare = async (start: number): Promise<void> => {
    const end = Math.max(-1, start - 48);
    for (let j = start; j > end; j -= 1) {
      row(j);
    }
    if (end < 0) {
      return;
    }
    if (
      typeof scheduler !== "undefined" &&
      typeof scheduler.yield === "function"
    ) {
      await scheduler.yield();
    }
    signal.throwIfAborted();
    await prepare(end);
  };
  await prepare(rows - 1);
  for (const [i, y] of shore.entries()) {
    if (!y) {
      continue;
    }
    for (let j = 1; j <= 22; j += 1) {
      put(shoreX[i] ?? 0, y + 0.0015 * j, 0.38 * (1 - j / 23), owners[i] ?? 0);
    }
  }
  return { points: points.subarray(0, length), labels, hits };
};

export type Surface = Awaited<ReturnType<typeof surface>>;
interface Frame {
  width: number;
  height: number;
  scale: number;
  dpr: number;
}
const origin = ({ width, height, scale }: Frame) => ({
  x: (width - scale) / 2,
  y: (height - scale * 0.65) / 2,
});
const project = (frame: Frame, point: Anchor) => {
  const o = origin(frame);
  return { x: o.x + point.x * frame.scale, y: o.y + point.y * frame.scale };
};

const vertex = `#version 300 es
layout(location=0) in vec4 point;
uniform vec2 scale;
uniform float size;
uniform float activeRegion;
out float ink;
void main(){
  gl_Position=vec4((point.xy-vec2(.5,.325))*scale,0.,1.);
  gl_PointSize=ceil(size)+1.;
  ink=min(1.,point.z*(point.w==activeRegion?1.52:1.));
}`;
const fragment = `#version 300 es
precision highp float;
uniform vec3 pine;
uniform float size;
in float ink;
out vec4 color;
void main(){
  float distanceToCenter=length(gl_PointCoord-.5)*(ceil(size)+1.);
  float alpha=ink*clamp(.5+.5*size-distanceToCenter,0.,1.);
  color=vec4(pine*alpha,alpha);
}`;

const sprites = (gl: WebGL2RenderingContext) => {
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const release = () => {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) {
      continue;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    release();
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const location = (name: string) => gl.getUniformLocation(program, name);
  const scale = location("scale");
  const size = location("size");
  const color = location("pine");
  const region = location("activeRegion");
  let previous: Float32Array | undefined;
  return {
    release,
    draw: (
      points: Float32Array,
      frame: Frame,
      ink: string,
      active: number,
      diameter: number
    ) => {
      if (previous !== points) {
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        previous = points;
      }
      const [r, g, b] = rgb(ink);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform3f(color, r / 255, g / 255, b / 255);
      gl.uniform2f(
        scale,
        (2 * frame.scale) / frame.width,
        (-2 * frame.scale) / frame.height
      );
      gl.uniform1f(size, diameter * frame.dpr);
      gl.uniform1f(region, active);
      gl.drawArrays(gl.POINTS, 0, points.length / 4);
    },
  };
};

const paper = (
  ctx: CanvasRenderingContext2D,
  points: Float32Array,
  frame: Frame,
  ink: string,
  diameter: number
) => {
  const { dpr, scale, width, height } = frame;
  const o = origin(frame);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = ink;
  for (let i = 0; i < points.length; i += 4) {
    ctx.globalAlpha = points[i + 2] ?? 0;
    ctx.fillRect(
      o.x + (points[i] ?? 0) * scale - diameter / 2,
      o.y + (points[i + 1] ?? 0) * scale - diameter / 2,
      diameter,
      diameter
    );
  }
};

export const islandEngine = (
  canvas: HTMLCanvasElement,
  fallback: HTMLCanvasElement
) => {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: false,
    preserveDrawingBuffer: true,
  });
  const gpu = gl && sprites(gl);
  const ctx = gpu ? null : fallback.getContext("2d");
  let frame: Frame = { width: 0, height: 0, scale: 0, dpr: 1 };
  let mesh: Surface | undefined;
  let active = -1;
  const draw = () => {
    if (!mesh || !frame.scale) {
      return;
    }
    const ink = getComputedStyle(canvas).color;
    const diameter = max(1, min(1.5, frame.scale / 805));
    if (gpu) {
      gpu.draw(mesh.points, frame, ink, active, diameter);
    } else if (ctx) {
      paper(ctx, mesh.points, frame, ink, diameter);
    }
  };
  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (
      width === frame.width &&
      height === frame.height &&
      frame.dpr === window.devicePixelRatio
    ) {
      return;
    }
    const scale = min(width * (width < 700 ? 0.94 : 0.73), height * 1.25);
    const dpr = window.devicePixelRatio;
    frame = { width, height, scale, dpr };
    const target = gpu ? canvas : fallback;
    target.width = round(width * dpr);
    target.height = round(height * dpr);
    draw();
  };
  return {
    resize,
    draw,
    show: (next: Surface) => {
      mesh = next;
      active = -1;
      draw();
    },
    labels: () => mesh?.labels.map((point) => project(frame, point)) ?? [],
    focus: (index: number) => {
      if (index === active) {
        return;
      }
      active = index;
      if (gpu) {
        draw();
      }
    },
    hit: (x: number, y: number) => {
      const o = origin(frame);
      const u = round(((x - o.x) / frame.scale) * grid);
      const v = round(((y - o.y) / frame.scale) * grid);
      if (!mesh || u < 0 || u >= grid) {
        return -1;
      }
      const cell = v * grid + u;
      // A steep face can stretch adjacent rows across two hit cells.
      for (const delta of [0, -grid, grid, -1, 1]) {
        const owner = mesh.hits[cell + delta];
        if (owner !== undefined && owner > 0) {
          return owner - 1;
        }
      }
      return -1;
    },
    target: gpu ? canvas : fallback,
    dispose: () => {
      gpu?.release();
      mesh = undefined;
    },
  };
};
