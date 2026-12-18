import { rgb } from "../brain/dot-ink.ts";
import type { Surface } from "./island-terrain.ts";
import { spacing, stride } from "./island-terrain.ts";

const { sin, cos, min, max, round } = Math;

export const overview = (aspect: number) => ({
  yaw: -0.07,
  // A lower approach gives a wide screen the same sweeping coastline.
  pitch: max(0.32, min(0.6, 1.42 / max(1, aspect) - 0.345)),
  zoom: 1,
  x: 0,
  y: 0,
  z: 0.085,
});
export type Camera = ReturnType<typeof overview>;

export const projection = (camera: Camera, width: number, height: number) => {
  const { yaw, pitch, zoom } = camera;
  const scale =
    min(
      width * 0.92,
      (height * 0.876) / (0.9 * sin(pitch) + 0.22 * cos(pitch))
    ) * zoom;
  // Perspective brings the near coast down. Lift the overview to keep
  // the foreshore in frame, then center the selected summit at depth.
  const lift =
    scale * (0.016 + 0.059 * sin(2 * pitch)) * min(1, max(0, 2 - zoom));
  const right = [cos(yaw), -sin(yaw), 0] as const;
  const down = [
    sin(yaw) * sin(pitch),
    cos(yaw) * sin(pitch),
    -cos(pitch),
  ] as const;
  const near = [
    sin(yaw) * cos(pitch),
    cos(yaw) * cos(pitch),
    sin(pitch),
  ] as const;
  const project = (x: number, y: number, z: number) => {
    const a = x - camera.x;
    const b = y - camera.y;
    const c = z - camera.z;
    const depth = a * near[0] + b * near[1] + c * near[2];
    const factor = scale / (1 - 0.42 * depth);
    return {
      x: width / 2 + factor * (a * right[0] + b * right[1]),
      y: height / 2 - lift + factor * (a * down[0] + b * down[1] + c * down[2]),
      depth,
    };
  };
  return { camera, width, height, scale, lift, right, down, near, project };
};
export type Projection = ReturnType<typeof projection>;

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec4 terrain;
uniform vec3 right, down, nearAxis, center;
uniform vec2 scale;
uniform float lift;
uniform float time, activeRegion, detail, stepSize, size;
uniform bool skin;
out float ink;
void main(){
  vec3 p = position;
  // At close range add samples on the local tangent plane. The original
  // dot never moves when the three finer samples fade in.
  if(gl_InstanceID > 0) {
    vec2 shift = vec2(gl_InstanceID & 1, gl_InstanceID >> 1)*.5;
    p.xy += shift*stepSize;
    p.z += dot(shift, terrain.zw);
  }
  float tide = sin(15.*p.x + 8.*p.y + time*.54)
             + .55*cos(19.*p.y - 7.*p.x - time*.39);
  p.z *= 1. + .008*tide;
  vec3 delta = p-center;
  float depth = dot(delta,nearAxis);
  float w = 1.-.42*depth;
  gl_Position = vec4(vec2(dot(delta,right),dot(delta,down))*scale,
                     (-depth*.68 + (skin ? .008 : 0.))*w,w);
  gl_Position.y += lift*w;
  gl_PointSize = ceil(size)+1.;
  vec3 normal = normalize(vec3(-terrain.zw,stepSize));
  float shade = .5 + .37*dot(normal,vec3(-.84,.48,.21));
  float bands = .84 + .16*cos(p.z*485.);
  float fog = smoothstep(-.64,.24,depth);
  float coast = mix(.18,.98,terrain.x)*smoothstep(0.,.26,terrain.x);
  float glow = terrain.y == activeRegion ? 1.25 : 1.;
  ink = coast*(shade*bands+.06+.037*tide)*(.62+.52*fog)*glow;
  if(gl_InstanceID > 0) ink *= detail;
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
  const skin = gl.createBuffer();
  const dots = gl.createBuffer();
  const release = () => {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(skin);
    gl.deleteBuffer(dots);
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
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride * 4, 0);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride * 4, 12);
  gl.enable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const location = (name: string) => gl.getUniformLocation(program, name);
  const scale = location("scale");
  const lift = location("lift");
  const size = location("size");
  const color = location("pine");
  const region = location("activeRegion");
  const right = location("right");
  const down = location("down");
  const near = location("nearAxis");
  const center = location("center");
  const time = location("time");
  const detail = location("detail");
  const depthPass = location("skin");
  gl.uniform1f(location("stepSize"), spacing);
  return {
    release,
    upload: (mesh: Surface) => {
      gl.bufferData(gl.ARRAY_BUFFER, mesh.points, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, skin);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.skin, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, dots);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.dots, gl.STATIC_DRAW);
    },
    draw: (
      mesh: Surface,
      view: Projection,
      ink: string,
      active: number,
      diameter: number,
      seconds: number
    ) => {
      const [r, g, b] = rgb(ink);
      const { camera, width, height } = view;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
      gl.uniform3f(color, r / 255, g / 255, b / 255);
      gl.uniform3f(right, ...view.right);
      gl.uniform3f(down, ...view.down);
      gl.uniform3f(near, ...view.near);
      gl.uniform3f(center, camera.x, camera.y, camera.z);
      gl.uniform2f(scale, (2 * view.scale) / width, (-2 * view.scale) / height);
      gl.uniform1f(lift, (2 * view.lift) / height);
      gl.uniform1f(size, diameter * window.devicePixelRatio);
      gl.uniform1f(region, active);
      gl.uniform1f(time, seconds);
      gl.uniform1f(detail, min(1, max(0, (camera.zoom - 1.6) * 1.25)));
      gl.colorMask(false, false, false, false);
      gl.uniform1i(depthPass, 1);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, skin);
      gl.drawElements(gl.TRIANGLES, mesh.skin.length, gl.UNSIGNED_INT, 0);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.uniform1i(depthPass, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, dots);
      gl.drawElementsInstanced(
        gl.POINTS,
        mesh.dots.length,
        gl.UNSIGNED_INT,
        0,
        camera.zoom > 1.6 ? 4 : 1
      );
      gl.depthMask(true);
    },
  };
};

// Picking follows the same projection as the shader. Only sample on a
// click, preferring the closest visible face when two ridges overlap.
export const pick = (mesh: Surface, view: Projection, x: number, y: number) => {
  let nearest = -1;
  let front = -Infinity;
  const radius = max(10, view.scale * spacing * 2);
  const { points, dots } = mesh;
  for (let i = 0; i < dots.length; i += 3) {
    const offset = (dots[i] ?? 0) * stride;
    const point = view.project(
      points[offset] ?? 0,
      points[offset + 1] ?? 0,
      points[offset + 2] ?? 0
    );
    if (
      point.depth > front &&
      (point.x - x) ** 2 + (point.y - y) ** 2 < radius ** 2
    ) {
      front = point.depth;
      nearest = points[offset + 4] ?? -1;
    }
  }
  return nearest;
};

export const islandEngine = (
  canvas: HTMLCanvasElement,
  fallback: HTMLCanvasElement
) => {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    preserveDrawingBuffer: true,
  });
  const gpu = gl && sprites(gl);
  const ctx = gpu ? null : fallback.getContext("2d");
  const target = gpu ? canvas : fallback;
  let ink = getComputedStyle(canvas).color;
  return {
    target,
    animated: Boolean(gpu),
    dispose: () => gpu?.release(),
    upload: (mesh: Surface) => gpu?.upload(mesh),
    theme: () => {
      ink = getComputedStyle(canvas).color;
    },
    draw: (
      mesh: Surface,
      view: Projection,
      active: number,
      seconds: number
    ) => {
      const { width, height, scale } = view;
      const dpr = window.devicePixelRatio;
      if (
        target.width !== round(width * dpr) ||
        target.height !== round(height * dpr)
      ) {
        target.width = round(width * dpr);
        target.height = round(height * dpr);
      }
      const diameter = max(1, min(2.35, 1.36 * (scale / 1000) ** 0.4));
      if (gpu) {
        gpu.draw(mesh, view, ink, active, diameter, seconds);
      } else if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = ink;
        for (const index of mesh.dots) {
          const offset = index * stride;
          const { points } = mesh;
          const p = view.project(
            points[offset] ?? 0,
            points[offset + 1] ?? 0,
            points[offset + 2] ?? 0
          );
          ctx.globalAlpha = (points[offset + 3] ?? 0) * 0.46;
          ctx.fillRect(p.x, p.y, diameter, diameter);
        }
      }
    },
  };
};
