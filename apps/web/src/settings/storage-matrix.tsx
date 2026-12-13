import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import type {
  OrgStorageSummary,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { colors, media, radius, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef } from "react";

import { lightness, rgb, token } from "../brain/dot-ink.ts";
import { StoragePaint } from "./storage-paint.ts";
import type {
  MatrixData,
  MatrixDurations,
  MatrixInks,
} from "./storage-paint.ts";
import { durationTokenMs, storageParts } from "./storage-parts.ts";

// Settings › Storage's dither (storage-paint.ts) in its tray: a sunken
// well of the card, the canvas filling it edge to edge at the screen's own
// pixels, its rounded corners clipping the cells and its rim drawn over
// them,
// sized again as the tray is and painted again in the theme's inks as the
// theme changes. Pointing at a part says which (`onPoint`), as the legend
// does; the legend says everything the matrix shows, so the canvas itself
// is hidden from screen readers.

const styles = stylex.create({
  tray: {
    position: "relative",
    overflow: "hidden",
    borderRadius: radius.lg,
    backgroundColor: colors.muted,
    // Its rim, over the cells, so they run right up to it.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    },
  },
  canvas: {
    display: "block",
    width: "100%",
    height: { default: "5rem", [media.maxSm]: "4.5rem" },
  },
});

/** What the matrix paints with: each part's ink, the free room's, the scan's, read where it stands. */
const inksOf = (element: Element): MatrixInks => ({
  parts: new Map(
    storageCategoryIds.map((id) => [
      id,
      rgb(token(element, storageParts[id].ink)),
    ])
  ),
  free: rgb(token(element, "--damsko-muted-foreground")),
  scan: rgb(token(element, "--storage-scan")),
  dark: lightness(rgb(token(element, "--damsko-card"))) < 0.5,
});

/** Motion lengths read from Damsko's CSS duration tokens, each within 300 ms. */
const durationsOf = (element: Element): MatrixDurations => {
  const open = durationTokenMs(element, "--damsko-duration-open", 300);
  return {
    reveal: open,
    work: open,
    settle: open,
    hover: durationTokenMs(element, "--damsko-duration-hover", 150),
    dissolveSpread: durationTokenMs(element, "--damsko-duration-mark", 200),
    dissolveJitter: durationTokenMs(element, "--damsko-duration-stagger", 90),
    drift: durationTokenMs(element, "--damsko-duration-ui", 250),
  };
};

/** What the matrix stands for: each part's bytes, in order. */
const dataOf = (summary: OrgStorageSummary): MatrixData => ({
  parts: summary.categories.map(({ id, bytes }) => ({ id, bytes })),
});

const reducedMotion = (): boolean =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Paints the matrix on `canvas`, held in `paintRef`: sized as the canvas
 * is, at the screen's own pixels, and painted again in the theme's inks
 * as the theme changes. Hands back what stops it.
 */
const paintOn = (
  canvas: HTMLCanvasElement,
  paintRef: { current: StoragePaint | undefined }
): (() => void) => {
  const paint = new StoragePaint(
    canvas,
    inksOf(canvas),
    durationsOf(canvas),
    reducedMotion()
  );
  paintRef.current = paint;
  const measure = (): void => {
    const { width, height } = canvas.getBoundingClientRect();
    paint.resize(width, height, window.devicePixelRatio || 1);
  };
  measure();
  const resized = new ResizeObserver(measure);
  resized.observe(canvas);
  const recolour = (): void => {
    paint.recolour(inksOf(canvas));
  };
  // The theme is the root's mode (src/theme.js) or the system's.
  const themeWatch = new MutationObserver(recolour);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-mode", "data-theme", "class", "style"],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", recolour);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const onMotion = (): void => {
    paint.setReduced(motion.matches);
  };
  motion.addEventListener("change", onMotion);
  return () => {
    resized.disconnect();
    themeWatch.disconnect();
    scheme.removeEventListener("change", recolour);
    motion.removeEventListener("change", onMotion);
    paint.destroy();
    paintRef.current = undefined;
  };
};

/** The dither of `summary`, its changes painted as they come. */
export const StorageMatrix = ({
  summary,
  arrival,
  scanning,
  dissolving,
  focus,
  onPoint,
}: {
  summary: OrgStorageSummary;
  /** How `summary` arrives: under the scan's light, or closing up after a clear. */
  arrival: "reveal" | "settle";
  /** A count is out: the light sweeps until it answers. */
  scanning: boolean;
  /** The share of the caches clearing lets go of while it runs; 0 when it isn't. */
  dissolving: number;
  /** The part pointed at here or in the legend. */
  focus: StorageCategoryId | undefined;
  onPoint: (id?: StorageCategoryId) => void;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef<StoragePaint | undefined>(undefined);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stop = canvas === null ? undefined : paintOn(canvas, paintRef);
    return () => {
      stop?.();
    };
  }, []);

  // In this order: what arrived first, then what ended with it, so a
  // scan or a clear that ended without an answer is told apart.
  useEffect(() => {
    paintRef.current?.show(dataOf(summary), arrival);
  }, [summary, arrival]);

  useEffect(() => {
    if (scanning) {
      paintRef.current?.scan();
    } else {
      paintRef.current?.scanFailed();
    }
  }, [scanning]);

  useEffect(() => {
    if (dissolving > 0) {
      paintRef.current?.dissolve("caches", dissolving);
    } else {
      paintRef.current?.restore();
    }
  }, [dissolving]);

  useEffect(() => {
    paintRef.current?.focus(focus);
  }, [focus]);

  return (
    <div {...stylex.props(styles.tray)}>
      <canvas
        aria-hidden="true"
        onPointerLeave={() => {
          onPoint();
        }}
        onPointerMove={(event) => {
          onPoint(paintRef.current?.partAt(event.nativeEvent.offsetX));
        }}
        ref={canvasRef}
        {...stylex.props(styles.canvas)}
      />
    </div>
  );
};
