// Grasp's mark in sand over Chat's start (chat-start.tsx): one canvas, its drawer (draw.ts)
// loaded the first time it comes into view, drawing while it is in view and the tab is seen,
// holding its last picture otherwise, and one still picture with reduced motion, as the
// backdrop's field does (backdrop/field.tsx).
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";

import { backdrop } from "../backdrop/backdrop.stylex.ts";
import { nothingDrawn } from "../backdrop/drawing.ts";
import type { Drawing } from "../backdrop/drawing.ts";

const styles = stylex.create({
  // The grains in the sand backdrop's own colour (pine on a light ground, sea on a dark one), the
  // light in deep mint on a light ground and Grasp's lime on a dark one (draw.ts reads both off
  // the canvas). The sand thins out by itself towards the canvas's edges, so it needs no mask.
  canvas: {
    display: "block",
    width: "100%",
    height: "100%",
    color: backdrop.grain,
    outlineStyle: "none",
    outlineColor: `light-dark(${colors.mintDeep}, ${colors.brandLime})`,
  },
});

const REDUCED = "(prefers-reduced-motion: reduce)";

/** Draws on `element` while it is in view and the tab is seen. Returns what stops it for good. */
const watch = (element: HTMLCanvasElement): (() => void) => {
  let drawing: Drawing | undefined;
  let loading = false;
  let gone = false;
  let inView = false;
  const update = (): void => {
    drawing?.run(inView && document.visibilityState === "visible");
  };
  const load = async (): Promise<void> => {
    loading = true;
    let started: Drawing = nothingDrawn;
    try {
      const { startSandMark } = await import("./draw.ts");
      started = startSandMark(element, matchMedia(REDUCED).matches);
    } catch {
      // A drawer that fails to load leaves the canvas clear: the page reads without it.
    }
    if (gone) {
      started.stop();
      return;
    }
    drawing = started;
    update();
  };
  const seen = new IntersectionObserver((entries) => {
    inView = entries.some((entry) => entry.isIntersecting);
    if (inView && !loading) {
      void load();
    }
    update();
  });
  seen.observe(element);
  document.addEventListener("visibilitychange", update);
  return () => {
    gone = true;
    seen.disconnect();
    document.removeEventListener("visibilitychange", update);
    drawing?.stop();
  };
};

/** Grasp's mark, drawn in sand, filling the box it is placed in; decoration only. */
export const SandMark = ({ style }: { style?: stylex.StyleXStyles }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    return element === null ? undefined : watch(element);
  }, []);
  return (
    <canvas
      aria-hidden="true"
      data-slot="sand-mark"
      ref={canvas}
      {...stylex.props(styles.canvas, style)}
    />
  );
};
