import type { Anchor } from "./contract.ts";
import { overview, pick, projection } from "./island-engine.ts";
import type { Projection } from "./island-engine.ts";
import type { Summit, Surface } from "./island-terrain.ts";

const { max, min, sin, cos, hypot, exp } = Math;
const pitchLimit = (angle: number) => min(1.36, max(0.175, angle));
const distance = (a: Anchor, b: Anchor) => hypot(a.x - b.x, a.y - b.y);

export const explore = (
  host: HTMLElement,
  mesh: Surface,
  labels: readonly Summit[],
  motion: boolean,
  paint: (view: Projection, seconds: number) => void,
  activate: (index: number) => void
) => {
  const events = new AbortController();
  const { signal } = events;
  const pointers = new Map<number, Anchor>();
  const home = () => overview(host.clientWidth / max(1, host.clientHeight));
  let camera = home();
  let goal = home();
  let view = projection(camera, host.clientWidth, host.clientHeight);
  let zoomSpeed = 0;
  let frame = 0;
  let visible = true;
  let last = 0;
  let seconds = 0;
  let drift = 0;
  let touched = -Infinity;
  let velocity = { x: 0, y: 0 };
  let moved = 0;
  let dragged = false;
  let pan = false;
  let start = { x: 0, y: 0 };
  let focus = -1;
  let pinch:
    | { start: Anchor; distance: number; camera: typeof goal }
    | undefined;

  const awake = () =>
    visible && document.visibilityState !== "hidden" && !signal.aborted;
  const draw = () => {
    if (!awake()) {
      return;
    }
    if (!motion) {
      camera = { ...goal };
    }
    view = projection(camera, host.clientWidth, host.clientHeight);
    paint(view, seconds);
  };
  const orbit = (x: number, y: number) => {
    goal.yaw += x;
    goal.pitch = pitchLimit(goal.pitch + y);
    camera.yaw = goal.yaw;
    camera.pitch = goal.pitch;
  };
  const tick = (now: number) => {
    if (!awake()) {
      return;
    }
    const dt = last ? min(0.05, (now - last) / 1000) : 0;
    last = now;
    seconds += dt;
    if (!pointers.size) {
      const decay = exp(-12 * dt);
      const travel = (1 - decay) / 12;
      if (velocity.x || velocity.y) {
        orbit(velocity.x * travel, velocity.y * travel);
        velocity.x *= decay;
        velocity.y *= decay;
        if (hypot(velocity.x, velocity.y) < 0.01) {
          velocity = { x: 0, y: 0 };
        }
      }
      const previous = drift;
      drift += dt * min(1, max(0, seconds - touched - 1.6));
      const yaw = 0.045 * (sin(drift * 0.31) - sin(previous * 0.31));
      const pitch = 0.012 * (sin(drift * 0.43) - sin(previous * 0.43));
      goal.yaw += yaw;
      goal.pitch = pitchLimit(goal.pitch + pitch);
    }
    // Analytic critically damped spring, independent of display refresh.
    const offset = camera.zoom - goal.zoom;
    const speed = zoomSpeed + 28 * offset;
    const decay = exp(-28 * dt);
    camera.zoom = goal.zoom + (offset + speed * dt) * decay;
    zoomSpeed = (zoomSpeed - 28 * speed * dt) * decay;
    const blend = 1 - exp(-19 * dt);
    for (const key of ["x", "y", "z", "yaw", "pitch"] as const) {
      camera[key] += (goal[key] - camera[key]) * blend;
    }
    draw();
    frame = requestAnimationFrame(tick);
  };
  const refresh = () => {
    cancelAnimationFrame(frame);
    last = 0;
    if (!awake()) {
      return;
    }
    draw();
    if (motion) {
      frame = requestAnimationFrame(tick);
    }
  };
  const interact = () => {
    touched = seconds;
    velocity = { x: 0, y: 0 };
  };
  const update = () => {
    if (!motion) {
      draw();
    }
  };
  const fly = (index: number, point: Summit) => {
    interact();
    focus = index;
    goal = {
      ...goal,
      ...point,
      zoom: max(goal.zoom, index < mesh.labels.length ? 2.85 : 4.1),
      pitch: max(goal.pitch, 0.72),
    };
    update();
  };
  const move = (dx: number, dy: number, scale = view.scale) => {
    const { yaw, pitch } = goal;
    const across = dx / scale;
    const along = dy / scale / max(0.38, sin(pitch));
    const x = goal.x - across * cos(yaw) - along * sin(yaw);
    const y = goal.y + across * sin(yaw) - along * cos(yaw);
    const radius = hypot(x, y);
    const limit = min(0.43, 0.12 + max(0, goal.zoom - 1) * 0.3);
    const ease = max(0, radius - limit * 0.9);
    const factor =
      radius > 0
        ? (radius - ease + limit * 0.1 * (1 - exp(-ease / (limit * 0.1)))) /
          radius
        : 1;
    goal.x = x * factor;
    goal.y = y * factor;
    const travel = hypot(across, along);
    goal.z +=
      (mesh.elevation(goal.x, goal.y) - goal.z) * (1 - exp(-9 * travel));
    if (travel > 0) {
      focus = -1;
    }
  };
  const zoom = (ratio: number, position?: Anchor) => {
    const next = min(5, max(0.78, goal.zoom * ratio));
    const change = 1 - goal.zoom / next;
    goal.zoom = next;
    if (position && change) {
      const box = host.getBoundingClientRect();
      move(
        (box.left + view.width / 2 - position.x) * change,
        (box.top + view.height / 2 - position.y) * change
      );
    }
    if (next < 1.6 && change < 0) {
      const blend = next <= 1 ? 0 : (next - 1) / min(0.6, next / ratio - 1);
      goal.x *= blend;
      goal.y *= blend;
      goal.z = 0.085 + (goal.z - 0.085) * blend;
      focus = -1;
    }
    update();
  };
  const down = (e: PointerEvent) => {
    if (e.button > 2 || pointers.size >= 2) {
      return;
    }
    interact();
    const point = { x: e.clientX, y: e.clientY };
    const first = pointers.values().next().value;
    if (first) {
      // The two pointer moves arrive separately. Measure both against the
      // start so a parallel drag cannot undo its own pan as a pinch ends.
      pinch = {
        start: { x: (first.x + point.x) / 2, y: (first.y + point.y) / 2 },
        distance: max(1, distance(first, point)),
        camera: { ...goal },
      };
      dragged = true;
    } else {
      start = point;
      dragged = false;
      pan = e.button !== 0 || e.shiftKey;
    }
    pointers.set(e.pointerId, point);
    moved = e.timeStamp;
    if (e.button === 1) {
      e.preventDefault();
    }
    if (e.target === host) {
      host.focus({ preventScroll: true });
    }
    if (e.target instanceof HTMLElement) {
      e.target.setPointerCapture(e.pointerId);
    }
  };
  const drag = (e: PointerEvent) => {
    const from = pointers.get(e.pointerId);
    if (!from) {
      return;
    }
    const to = { x: e.clientX, y: e.clientY };
    if (!dragged && distance(start, to) < 4) {
      return;
    }
    dragged = true;
    touched = seconds;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    pointers.set(e.pointerId, to);
    const other = [...pointers.values()].find((point) => point !== to);
    if (other && pinch) {
      const ratio = distance(to, other) / pinch.distance;
      goal = {
        ...pinch.camera,
        zoom: min(5, max(0.78, pinch.camera.zoom * ratio)),
      };
      const scale = (view.scale * goal.zoom) / view.camera.zoom;
      const rect = host.getBoundingClientRect();
      const change = goal.zoom / pinch.camera.zoom - 1;
      move(
        (to.x + other.x) / 2 -
          pinch.start.x +
          (rect.left + view.width / 2 - pinch.start.x) * change,
        (to.y + other.y) / 2 -
          pinch.start.y +
          (rect.top + view.height / 2 - pinch.start.y) * change,
        scale
      );
    } else if (pan || e.shiftKey) {
      move(dx, dy);
    } else {
      const x = -dx * 0.007;
      const y = dy * 0.005;
      orbit(x, y);
      const rate = 1000 / max(8, e.timeStamp - moved);
      velocity = { x: x * rate, y: y * rate };
    }
    moved = e.timeStamp;
    update();
  };
  const up = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) {
      return;
    }
    pinch = undefined;
    touched = seconds;
    if (e.type === "pointercancel" || e.timeStamp - moved > 70) {
      interact();
    }
  };
  const focusLabel = () => {
    host.querySelectorAll("button")[focus]?.focus({ preventScroll: true });
  };
  const click = (e: MouseEvent) => {
    const label = e.target instanceof HTMLButtonElement;
    if (e.detail && (dragged || pan)) {
      return;
    }
    // The second press lands on the canvas as the summit moves. Keep
    // Enter on the original selection throughout the flight.
    if (e.detail > 1 && focus >= 0) {
      focusLabel();
      return;
    }
    const box = host.getBoundingClientRect();
    const index =
      e.target instanceof HTMLButtonElement
        ? Number(e.target.value)
        : pick(mesh, view, e.clientX - box.left, e.clientY - box.top);
    const point = labels[index];
    if (label && (!e.detail || index === focus)) {
      activate(index);
    } else if (point) {
      fly(index, point);
      focusLabel();
    }
  };
  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) {
      return;
    }
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    if (dx || dy) {
      if (e.shiftKey) {
        move(-dx * 45, -dy * 45);
      } else {
        orbit(dx * 0.16, dy * 0.1);
      }
    } else if (["+", "=", "-"].includes(e.key)) {
      zoom(e.key === "-" ? 1 / 1.3 : 1.3);
    } else if (e.key === "0") {
      goal = home();
      goal.yaw +=
        Math.round((camera.yaw - goal.yaw) / (2 * Math.PI)) * 2 * Math.PI;
      focus = -1;
    } else {
      return;
    }
    interact();
    e.preventDefault();
    update();
  };

  host.addEventListener("pointerdown", down, { signal });
  host.addEventListener("pointermove", drag, { signal });
  host.addEventListener("pointerup", up, { signal });
  host.addEventListener("pointercancel", up, { signal });
  host.addEventListener("click", click, { signal });
  host.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
    },
    { signal }
  );
  host.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      interact();
      const pixels = e.deltaY * (e.deltaMode === 0 ? 1 : 16);
      zoom(exp(-pixels * (e.ctrlKey ? 0.009 : 0.0016)), {
        x: e.clientX,
        y: e.clientY,
      });
    },
    { passive: false, signal }
  );
  host.addEventListener("keydown", key, { signal });
  document.addEventListener("visibilitychange", refresh, { signal });
  const intersection = new IntersectionObserver((entries) => {
    const next = entries.at(-1)?.isIntersecting ?? false;
    if (next !== visible) {
      visible = next;
      refresh();
    }
  });
  intersection.observe(host);
  refresh();
  return {
    draw,
    dispose: () => {
      events.abort();
      intersection.disconnect();
      cancelAnimationFrame(frame);
    },
  };
};
