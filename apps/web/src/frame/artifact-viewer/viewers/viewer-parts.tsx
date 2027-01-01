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
import { useEffect } from "react";
import type { ReactNode, RefObject } from "react";

import { formatPercent } from "../../../format.ts";
import { nearFonts } from "./near-fonts.ts";

// What the viewers of a file share (docx-viewer.tsx and the others beside
// it): the ground, edge to edge under the workspace's bar; the calm
// controls floating at the foot of the canvas, so the bar stays quiet; the
// zoom's steps, its keys (⌘+, ⌘−, ⌘0) and its wheel (⌘ or Ctrl and the
// wheel, or a trackpad's pinch); what a link in a file does; and how a
// viewer waits or says why it can't draw the file.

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

/** Whether a key press was typed into a field, where it is the field's. */
export const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest("input, textarea, select, [contenteditable=true]") !== null;

/** Whether a key press landed on a control, whose own Space and Enter it is. */
export const onControl = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest('button, a[href], [role="button"], [role="tab"]') !== null;

/** Whether a key press landed on a control that moves with the arrow keys, or opens with one. */
export const onMover = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest(
    '[aria-haspopup], [role="menu"], [role="listbox"], [role="tab"]'
  ) !== null;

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

/** The scrolling view of what a viewer draws. */
export const ViewerScroller = ({
  ref,
  label,
  children,
}: {
  ref: RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
}) => (
  <section
    aria-label={label}
    ref={ref}
    // Scrolled by its keys too, as any view of a file is.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region takes focus to scroll by its keys
    tabIndex={0}
    {...stylex.props(styles.scroller)}
  >
    {children}
  </section>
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

/** What a viewer says when the file couldn't be drawn. */
export const ViewerFailed = () => {
  const { t } = useLingui();
  return (
    <output {...stylex.props(styles.centre)}>
      <Text color="muted" size="sm">
        {t`This couldn't be shown here. Download the file to read it.`}
      </Text>
    </output>
  );
};

/**
 * Takes the address out of every link drawn in `into`, so that no click,
 * middle click or menu of the browser follows one past the page's own
 * question; `onLink` gets it as the link is pressed.
 */
export const holdLinks = (
  into: HTMLElement,
  onLink: (href: string) => void
): void => {
  for (const link of into.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href") ?? "";
    link.removeAttribute("href");
    link.setAttribute("role", "link");
    link.setAttribute("tabindex", "0");
    const press = (event: Event) => {
      event.preventDefault();
      onLink(href);
    };
    link.addEventListener("click", press);
    link.addEventListener("keydown", (event) => {
      if (event instanceof KeyboardEvent && event.key === "Enter") {
        press(event);
      }
    });
  }
};

/** `css` with a font to fall back on behind each that only Office brings. */
export const withNearFonts = (css: string): string =>
  css.replaceAll(
    /font-family:\s*["']?(?<name>Calibri|Consolas)["']?\s*(?=[;}]|$)/gu,
    (_, name: string) => `font-family: ${nearFonts(name)}`
  );
