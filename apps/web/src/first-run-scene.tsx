import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { AgentOrb } from "./agents/orb/agent-orb.tsx";
import type { AgentPalette } from "./agents/orb/palette.ts";
import { useTabShown } from "./use-tab-shown.ts";

// The player of a first run's scene: crops exported from one 920 × 504
// Blender frame, each moved by its own keyframes, and the live Orbs behind
// or among them. It plays once a tab when the scene comes into view, after
// its images have decoded, and then holds the last pose; a return visit,
// reduced motion or a browser that can't tell when it's seen shows the
// finished plate from the first paint.

const seen = (visit: string) => {
  try {
    return sessionStorage.getItem(visit) !== null;
  } catch {
    return false;
  }
};

export const sceneStyles = stylex.create({
  scene: {
    width: "100%",
    maxWidth: { default: 460, [media.maxSm]: 300 },
    aspectRatio: "920 / 504",
    position: "relative",
    isolation: "isolate",
    pointerEvents: "none",
    // Decoration: never part of a selection, the page's Select all too.
    userSelect: "none",
    animationPlayState: "paused",
  },
  running: { animationPlayState: "running" },
  // With each scene's own animationDuration.
  moving: {
    animationPlayState: "inherit",
    animationTimingFunction: "linear",
    animationFillMode: "both",
  },
  layer: { position: "absolute", display: "block", height: "auto" },
  plate: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    zIndex: 10,
  },
  // An Orb fills 69% of its frame, centred at 50% 51% of it.
  frame: {
    position: "absolute",
    aspectRatio: "1",
    transformOrigin: "50% 51%",
    translate: "-50% -51%",
  },
  fill: { display: "block", width: "100%", height: "100%" },
});

/**
 * Where a scene is in its one play: `waiting` holds the opening poses until
 * it's seen and decoded, `playing` runs, `finished` holds the last poses
 * and `still` shows the plate. `visit` names the session key that marks the
 * play as seen in this tab; `playMs` is how long it runs.
 */
export const useScenePlay = (visit: string, playMs: number) => {
  const scene = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const shown = useTabShown();
  const [phase, setPhase] = useState(() =>
    seen(visit) || reduced || typeof IntersectionObserver === "undefined"
      ? "still"
      : "waiting"
  );
  // Switching to reduced motion during the play also ends this visit's play.
  if (reduced && phase !== "still") {
    setPhase("still");
  }
  const still = reduced || phase === "still";
  const moving = !still && phase !== "finished";
  const running = shown && moving && phase === "playing";
  useEffect(() => {
    const element = scene.current;
    if (element === null || phase !== "waiting" || reduced) {
      return nothing;
    }
    let active = true;
    let deadline: number | undefined;
    const play = async () => {
      deadline = window.setTimeout(() => {
        active = false;
        setPhase("still");
      }, 5000);
      try {
        await Promise.all(
          [...element.querySelectorAll("img")].map(async (image) => {
            await image.decode();
          })
        );
        if (active) {
          setPhase("playing");
        }
      } catch {
        if (active) {
          setPhase("still");
        }
      }
      window.clearTimeout(deadline);
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        observer.disconnect();
        void play();
      }
    });
    observer.observe(element);
    return () => {
      active = false;
      window.clearTimeout(deadline);
      observer.disconnect();
    };
  }, [phase, reduced]);
  // A suppressed CSS animation may never send animationend. Count only
  // visible time, with a little room for the browser to paint the last frame.
  const elapsed = useRef(0);
  useEffect(() => {
    if (!running) {
      return nothing;
    }
    const start = performance.now();
    const timer = window.setTimeout(
      () => {
        setPhase("finished");
      },
      playMs - elapsed.current + 200
    );
    return () => {
      window.clearTimeout(timer);
      elapsed.current += performance.now() - start;
    };
  }, [running, playMs]);

  useEffect(() => {
    if (!running && phase !== "finished" && !still) {
      return;
    }
    try {
      sessionStorage.setItem(visit, "1");
    } catch {
      // Storage can be blocked. The mounted scene still plays only once.
    }
  }, [phase, running, still, visit]);

  const finish = () => {
    setPhase("finished");
  };
  return { scene, still, moving, running, finish };
};

/**
 * When an Orb turns its eyes, as a fraction of the play, and where to: yaw
 * and pitch, in degrees.
 */
export type Glance = readonly [at: number, yaw: number, pitch: number];

/**
 * A live Orb in a scene: placed by `place`, moved by `path` while the scene
 * moves, its eyes easing between `glances` on the same timeline of `playMs`. At rest it
 * looks at `yaw` and `pitch`. Only a new gaze needs a viewport point, never
 * a frame loop.
 */
export const SceneOrb = ({
  palette,
  yaw,
  pitch,
  glances,
  playMs,
  place,
  path,
  moving,
  running,
}: {
  palette: AgentPalette;
  yaw: number;
  pitch: number;
  glances: readonly Glance[];
  playMs: number;
  place: StyleXStyles;
  path: StyleXStyles;
  moving: boolean;
  running: boolean;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  const [lookAt, setLookAt] = useState<{ x: number; y: number }>();
  useEffect(() => {
    const element = frame.current;
    if (element === null) {
      return nothing;
    }
    const look = (horizontal: number, vertical: number) => {
      const box = element.getBoundingClientRect();
      const radians = Math.PI / 180;
      setLookAt({
        x: box.left + box.width * (0.5 + Math.tan(horizontal * radians)),
        y: box.top + box.height * (0.5 - Math.tan(vertical * radians)),
      });
    };
    if (!moving) {
      look(yaw, pitch);
      return nothing;
    }
    const [clock] = element.getAnimations?.() ?? [];
    const progress = Number(clock?.currentTime ?? 0) / playMs;
    const [, x, y] = glances.findLast(([at]) => at <= progress) ?? [
      0,
      yaw,
      pitch,
    ];
    look(x, y);
    if (!running) {
      return nothing;
    }
    const timers = glances
      .filter(([at]) => at > progress)
      .map(([at, horizontal, vertical]) =>
        window.setTimeout(
          () => {
            look(horizontal, vertical);
          },
          (at - progress) * playMs
        )
      );
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [moving, running, glances, playMs, yaw, pitch]);
  return (
    <div
      ref={frame}
      {...stylex.props(sceneStyles.frame, place, moving && path)}
    >
      <AgentOrb
        live
        palette={palette}
        lookAt={lookAt}
        style={sceneStyles.fill}
      />
    </div>
  );
};
