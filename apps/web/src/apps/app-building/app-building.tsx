import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef } from "react";

import { usePlain } from "../../souls/drawing.ts";
import { styles } from "./app-building.stylex.ts";
import { advanceTime, largest, stillTime } from "./choreography.ts";
import { mountHeads } from "./heads.ts";
import type { BuilderHeads } from "./heads.ts";
import { drawScene } from "./scene.ts";

// The scene illustrates work already in progress. It never gates the real preview.
// Keep time only while the person can see the build, including across a pause for chat.
const useScene = (paused: boolean) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const playback = useRef<(pause: boolean, still: boolean) => void>(null);
  const reduced = useReducedMotion();
  const plain = usePlain();
  const plays = useEffectEvent(() => {
    playback.current?.(paused, reduced);
  });
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) {
      return nothing;
    }

    let gone = false;
    let team: BuilderHeads | undefined;
    const readPalette = () => {
      const style = getComputedStyle(element);
      return { paper: style.fill, ink: style.color, accent: style.stroke };
    };
    let palette = readPalette();
    let elapsed = 0;
    let running = false;
    let still = false;
    let frame = 0;
    let last: number | undefined;
    let visible = typeof IntersectionObserver === "undefined";

    const time = () => (still ? stillTime : elapsed);
    const paint = () => {
      drawScene(ctx, team?.heads ?? [], time(), palette);
    };
    const fit = () => {
      const scale = Math.min(
        element.clientWidth / 600,
        element.clientHeight / 400
      );
      team?.size(largest(time()).map((radius) => radius * scale));
    };
    const play = (now: number) => {
      const seconds = Math.min(0.1, (now - (last ?? now)) / 1000);
      last = now;
      // It begins once who builds it is there.
      if (team?.drawn() === true && running) {
        elapsed = advanceTime(elapsed + seconds);
      }
      fit();
      team?.step(seconds);
      paint();
      // Standing still it goes on until each has its picture.
      frame =
        running || team?.drawn() !== true ? requestAnimationFrame(play) : 0;
    };
    const update = () => {
      cancelAnimationFrame(frame);
      last = undefined;
      if (
        team !== undefined &&
        visible &&
        !document.hidden &&
        (running || !team.drawn())
      ) {
        frame = requestAnimationFrame(play);
      }
    };
    const start = async () => {
      const heads = await mountHeads(plain);
      if (gone) {
        heads.stop();
        return;
      }
      team = heads;
      paint();
      update();
    };
    void start();
    const view =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? false;
            update();
          });
    const resize = () => {
      const density = Math.min(2.5, window.devicePixelRatio);
      element.width = Math.round(element.clientWidth * density);
      element.height = Math.round(element.clientHeight * density);
      paint();
    };
    const size = new ResizeObserver(resize);
    const refreshPalette = () => {
      palette = readPalette();
      paint();
    };
    const theme = new MutationObserver(refreshPalette);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-mode", "data-accent", "class"],
    });
    const forcedColors =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(forced-colors: active)")
        : null;
    forcedColors?.addEventListener("change", refreshPalette);
    size.observe(element);
    view?.observe(element);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", update);
    // Pausing chat leaves the current pixels as they are.
    playback.current = (pause, showStill) => {
      running = !pause && !showStill;
      if (showStill !== still) {
        still = showStill;
        paint();
      }
      update();
    };
    plays();
    return () => {
      gone = true;
      playback.current = null;
      cancelAnimationFrame(frame);
      view?.disconnect();
      size.disconnect();
      theme.disconnect();
      forcedColors?.removeEventListener("change", refreshPalette);
      team?.stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", update);
    };
  }, [plain]);
  useEffect(() => {
    playback.current?.(paused, reduced);
  }, [paused, reduced]);
  return canvas;
};

export const AppBuilding = ({
  "aria-label": label,
  paused = false,
  step,
  style,
}: {
  "aria-label": string;
  paused?: boolean;
  step: string;
  style?: LayoutStyle;
}) => {
  const canvas = useScene(paused);
  return (
    <section
      aria-busy={!paused}
      aria-label={label}
      {...stylex.props(styles.root, style)}
    >
      <canvas
        aria-hidden="true"
        ref={canvas}
        {...stylex.props(styles.canvas)}
      />
      <p aria-live="polite" {...stylex.props(styles.step)}>
        {step}
      </p>
    </section>
  );
};
