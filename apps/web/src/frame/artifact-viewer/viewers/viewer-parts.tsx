import { Button } from "@grasp-os/ui/components/button";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, ZoomInIcon, ZoomOutIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode, RefObject } from "react";

import { formatPercent } from "../../../format.ts";
import { fetchBinaryCached } from "../binary-cache.ts";

// What the Artifact workspace's viewers share (pdf-viewer.tsx and the
// others beside it): the file's bytes, read through the binary cache;
// the viewer's ground, edge to edge under the workspace's bar; its calm
// controls, floating at the foot of the canvas so the bar stays quiet;
// the zoom's steps, its keys (⌘+, ⌘−, ⌘0) and its wheel (⌘ or Ctrl and
// the wheel, or a trackpad's pinch); dragging to pan what is larger than
// the view; and how a viewer waits or says why it can't draw the file.

const styles = stylex.create({
  // The viewer's ground: the canvas's muted one, from edge to edge.
  root: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    backgroundColor: colors.muted,
    outline: "none",
  },
  // What the viewer draws, scrolling both ways, room at its foot for the controls.
  scroller: {
    position: "relative",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    overscrollBehavior: "contain",
    outline: "none",
  },
  grab: { cursor: "grab" },
  grabbing: { cursor: "grabbing", userSelect: "none" },
  // The controls: one calm pill floating at the foot of the canvas.
  bar: {
    position: "absolute",
    insetBlockEnd: space["4"],
    insetInlineStart: "50%",
    transform: "translateX(-50%)",
    zIndex: 2,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: `calc(100% - 2 * ${space["4"]})`,
    overflowX: "auto",
    boxSizing: "border-box",
    padding: space["1"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.md,
  },
  // A hairline between the bar's groups.
  rule: {
    flexShrink: 0,
    width: size.hairline,
    height: space["5"],
    marginInline: space["1"],
    backgroundColor: colors.border,
  },
  words: {
    flexShrink: 0,
    minWidth: "3.25rem",
    paddingInline: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    textAlign: "center",
    whiteSpace: "nowrap",
  },
  centre: {
    display: "grid",
    placeItems: "center",
    alignContent: "center",
    gap: space["3"],
    flexGrow: 1,
    minHeight: "12rem",
    paddingInline: space["4"],
    textAlign: "center",
  },
});
/** An effect's cleanup when it started nothing. */
export const holdNothing = () => {
  // Nothing was started.
};

/** The file's bytes for a viewer: loading, there, or why not. */
export type FileBytes =
  | { state: "loading" }
  | { state: "ready"; bytes: ArrayBuffer }
  | { state: "failed" };

/** The bytes at `url`, or that they couldn't be fetched. Outside the hook: the React Compiler doesn't compile `try`. */
const readBytes = async (
  url: string,
  signal: AbortSignal
): Promise<FileBytes> => {
  try {
    return { state: "ready", bytes: await fetchBinaryCached(url, signal) };
  } catch {
    return { state: "failed" };
  }
};

/** The bytes of the file at `url`, read through the binary cache: at once when kept. Nothing is read without a `url`. */
export const useFileBytes = (url: string | undefined): FileBytes => {
  const [read, setRead] = useState<{ url: string; bytes: FileBytes }>();
  useEffect(() => {
    if (url === undefined) {
      return holdNothing;
    }
    const controller = new AbortController();
    void (async () => {
      const bytes = await readBytes(url, controller.signal);
      if (!controller.signal.aborted) {
        setRead({ url, bytes });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [url]);
  return read !== undefined && read.url === url
    ? read.bytes
    : { state: "loading" };
};

/** Whether a key press was typed into a field, where it is the field's. */
export const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest("input, textarea, select, [contenteditable=true]") !== null;

/** Whether a key press landed on a control, whose own Space and Enter it is. */
export const onControl = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest('button, a[href], [role="button"], [role="tab"]') !== null;

/** `onKey` for every key pressed on the page while the viewer is drawn. */
export const useDocumentKeys = (onKey: (event: KeyboardEvent) => void) => {
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  });
};

/** The zoom's steps, as fractions of the file's own size. */
const steps = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];

/** The next step of the zoom from `from` in `direction`, within `min` and `max`. */
export const zoomStepOf = (
  from: number,
  direction: 1 | -1,
  min: number,
  max: number
): number => {
  const next =
    direction > 0
      ? (steps.find((step) => step > from + 0.001) ?? max)
      : (steps.findLast((step) => step < from - 0.001) ?? min);
  return Math.min(max, Math.max(min, next));
};

/** `zoom` within `min` and `max`. */
export const clampZoom = (zoom: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, zoom));

/**
 * The zoom's keys while the viewer is drawn: ⌘+ (or =) in, ⌘− out, ⌘0
 * back to `reset`, the browser's own page zoom kept out of it.
 */
export const useZoomKeys = ({
  zoomIn,
  zoomOut,
  reset,
}: {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
}) => {
  useDocumentKeys((event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) {
      return;
    }
    const actions: Record<string, () => void> = {
      "=": zoomIn,
      "+": zoomIn,
      "-": zoomOut,
      "0": reset,
    };
    const action = actions[event.key];
    if (action !== undefined) {
      event.preventDefault();
      action();
    }
  });
};

/**
 * Zooms by the wheel over `target` with ⌘ or Ctrl held (a trackpad's pinch
 * comes so too): `onZoom` with the factor to zoom by.
 */
export const useWheelZoom = (
  target: RefObject<HTMLElement | null>,
  onZoom: (factor: number) => void
) => {
  useEffect(() => {
    const element = target.current;
    if (element === null) {
      return holdNothing;
    }
    const onWheel = (event: WheelEvent) => {
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      event.preventDefault();
      onZoom(Math.exp(-event.deltaY / 300));
    };
    // Not passive: the browser's own zoom must be held back.
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
    };
  });
};

/** Whether Space is held outside a field: Space and drag pans, as in a design tool. */
export const useSpaceHeld = (): boolean => {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (
        event.key === " " &&
        !typing(event.target) &&
        !onControl(event.target)
      ) {
        event.preventDefault();
        setHeld(true);
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.key === " ") {
        setHeld(false);
      }
    };
    const onBlur = () => {
      setHeld(false);
    };
    document.addEventListener("keydown", onDown);
    document.addEventListener("keyup", onUp);
    globalThis.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onDown);
      document.removeEventListener("keyup", onUp);
      globalThis.removeEventListener("blur", onBlur);
    };
  }, []);
  return held;
};

/** Where a drag to pan started: the pointer, and the scroll then. */
interface PanStart {
  pointer: number;
  x: number;
  y: number;
  left: number;
  top: number;
}

/**
 * Dragging to pan the scroller the handlers are put on, where `canStart`
 * allows it for the press: the handlers, and whether it pans now (for the
 * cursor).
 */
export const usePan = (
  canStart: (event: PointerEvent<HTMLElement>) => boolean
) => {
  const start = useRef<PanStart>(null);
  const [panning, setPanning] = useState(false);
  return {
    panning,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        const element = event.currentTarget;
        if (event.button !== 0 || !canStart(event)) {
          return;
        }
        event.preventDefault();
        element.setPointerCapture(event.pointerId);
        start.current = {
          pointer: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left: element.scrollLeft,
          top: element.scrollTop,
        };
        setPanning(true);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const from = start.current;
        const element = event.currentTarget;
        if (from === null || from.pointer !== event.pointerId) {
          return;
        }
        element.scrollLeft = from.left - (event.clientX - from.x);
        element.scrollTop = from.top - (event.clientY - from.y);
      },
      onPointerUp: (event: PointerEvent<HTMLElement>) => {
        if (start.current?.pointer === event.pointerId) {
          start.current = null;
          setPanning(false);
        }
      },
      onPointerCancel: () => {
        start.current = null;
        setPanning(false);
      },
    },
  };
};

/** The ground a viewer draws on, edge to edge, named for what it shows. */
export const ViewerRoot = ({
  label,
  kind,
  children,
}: {
  label: string;
  /** Which viewer it is (`data-viewer`). */
  kind: string;
  children: ReactNode;
}) => (
  <section aria-label={label} data-viewer={kind} {...stylex.props(styles.root)}>
    {children}
  </section>
);

/** The scrolling view of what a viewer draws, grabbing while it may be dragged. */
export const ViewerScroller = ({
  ref,
  grab = false,
  grabbing = false,
  handlers,
  label,
  children,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  grab?: boolean;
  grabbing?: boolean;
  handlers?: ReturnType<typeof usePan>["handlers"];
  label?: string;
  children: ReactNode;
}) => (
  <div
    aria-label={label}
    ref={ref}
    // Scrolled by its keys too, as any view of a file is.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region takes focus to scroll by its keys
    tabIndex={0}
    {...handlers}
    {...stylex.props(
      styles.scroller,
      grab && styles.grab,
      grabbing && styles.grabbing
    )}
  >
    {children}
  </div>
);

/** A viewer's controls: a calm pill at the foot of the canvas. */
export const ControlBar = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div aria-label={label} role="toolbar" {...stylex.props(styles.bar)}>
    {children}
  </div>
);

/** A hairline between the bar's groups. */
export const ControlRule = () => (
  <span aria-hidden="true" {...stylex.props(styles.rule)} />
);

/** Quiet words in the bar: the zoom, the page of how many. */
export const ControlWords = ({ children }: { children: ReactNode }) => (
  <output aria-live="polite" {...stylex.props(styles.words)}>
    {children}
  </output>
);

/** The zoom in the bar: out, how far, in. */
export const ZoomButtons = ({
  zoom,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Back to the file's own size, from the zoom's words. */
  onReset: () => void;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        aria-label={t`Zoom out`}
        onClick={onZoomOut}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ZoomOutIcon} />
      </Button>
      <Button
        aria-label={t`Actual size`}
        onClick={onReset}
        size="xs"
        variant="ghost"
      >
        {formatPercent(zoom)}
      </Button>
      <Button
        aria-label={t`Zoom in`}
        onClick={onZoomIn}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ZoomInIcon} />
      </Button>
    </>
  );
};

/** The viewer while its file is read. */
export const ViewerLoading = ({ label }: { label: string }) => (
  <div {...stylex.props(styles.centre)}>
    <Spinner aria-label={label} size="lg" />
  </div>
);

/** The viewer with nothing to draw: why, and what to do next. */
export const ViewerProblem = ({ children }: { children: ReactNode }) => (
  <output {...stylex.props(styles.centre)}>
    <Text color="muted" size="sm">
      {children}
    </Text>
  </output>
);

/** What a viewer says when the file couldn't be read or drawn. */
export const ViewerFailed = () => {
  const { t } = useLingui();
  return (
    <ViewerProblem>
      {t`Grasp couldn't open this file here. Download the original from Export, or try again in a moment.`}
    </ViewerProblem>
  );
};

/** `canvas` as a PNG. */
export const pngOf = async (canvas: HTMLCanvasElement): Promise<Blob> => {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob((blob) => {
    if (blob === null) {
      reject(new Error("The picture couldn't be made."));
    } else {
      resolve(blob);
    }
  }, "image/png");
  return await promise;
};
