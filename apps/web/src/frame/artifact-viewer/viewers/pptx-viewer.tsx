import { Button } from "@grasp-os/ui/components/button";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
  PanelLeftIcon,
  PlayIcon,
  ScanIcon,
} from "@grasp-os/ui/lib/icons";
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
import type * as PptxPreviewModule from "pptx-preview";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import type { ViewerHandle } from "./viewer-handle.ts";
import {
  clampZoom,
  ControlBar,
  ControlRule,
  ControlWords,
  holdNothing,
  onControl,
  pngOf,
  typing,
  useDocumentKeys,
  useFileBytes,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ZoomButtons,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A PowerPoint deck as it came, in the Artifact workspace: its slides drawn
// by pptx-preview (built into the app, loaded only with a deck), one at a
// time on a 16:9 stage on the canvas's muted ground, fitted to the view
// and zoomed from 50% to 200%; its thumbnails down the left (folded away
// on asking), each a press to its slide; ← and →, Space, Home and End to
// move through it, the slide of how many in the controls; and Present
// (F), the stage alone on the whole screen. Its pictures come as `data:`
// addresses, as the frontend's policy allows; sound and video don't play.

/** The stage's own size, in CSS pixels: a slide at 100%. */
const stageWidth = 960;
const stageHeight = 540;

/** A thumbnail's width, in CSS pixels. */
const thumbWidth = 144;

const minZoom = 0.5;
const maxZoom = 2;

const styles = stylex.create({
  body: { display: "flex", flexGrow: 1, minWidth: 0, minHeight: 0 },
  // The thumbnails, down the left.
  rail: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    flexShrink: 0,
    width: "12rem",
    overflowY: "auto",
    boxSizing: "border-box",
    padding: space["3"],
    paddingBlockEnd: space["20"],
    backgroundColor: colors.card,
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  folded: { display: "none" },
  thumb: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    margin: 0,
    padding: space["1"],
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: "transparent",
    cursor: "pointer",
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
  },
  thumbShown: { color: colors.foreground, fontWeight: font.weightMedium },
  thumbSlide: {
    display: "block",
    flexShrink: 0,
    width: `${thumbWidth}px`,
    overflow: "hidden",
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    outlineOffset: "2px",
  },
  thumbSlideShown: { outline: `2px solid ${colors.ring}` },
  // The stage: the slide shown, centred on the ground (black when presented).
  stage: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    backgroundColor: {
      default: colors.muted,
      ":fullscreen": colors.brandNight,
    },
    outline: "none",
  },
  slide: {
    flexShrink: 0,
    width: `${stageWidth}px`,
    height: `${stageHeight}px`,
    overflow: "hidden",
    boxShadow: shadow.md,
    backgroundColor: colors.card,
  },
  zoomed: (zoom: number) => ({ zoom }),
});

/** pptx-preview, as its module gives it. */
type PptxPreview = typeof PptxPreviewModule;

/** A deck's previewer, as pptx-preview makes one. */
type Previewer = ReturnType<PptxPreview["init"]>;

/** pptx-preview, loaded once it is needed. */
const loadPptxPreview = async (): Promise<PptxPreview> =>
  await import("pptx-preview");

/** Loads pptx-preview, for a card's hover: nothing is drawn. */
export const warmPptxEngine = async (): Promise<void> => {
  await loadPptxPreview();
};

/** The deck drawn: its stage's previewer, how many slides it has, and each slide drawn small. */
interface Deck {
  stage: Previewer;
  count: number;
  thumbs: (HTMLElement | undefined)[];
}

/**
 * Reads the deck in `bytes` onto `stage` (one slide at a time), and draws
 * every slide small for the thumbnails. Outside the component: the React
 * Compiler doesn't compile `try`.
 */
const drawDeck = async (
  bytes: ArrayBuffer,
  stage: HTMLElement
): Promise<Deck | undefined> => {
  try {
    const { init } = await loadPptxPreview();
    stage.replaceChildren();
    const previewer = init(stage, {
      width: stageWidth,
      height: stageHeight,
      mode: "slide",
    });
    // The stage's ground is the canvas's, not pptx-preview's black.
    previewer.wrapper.style.background = "transparent";
    await previewer.load(bytes);
    const count = previewer.slideCount;
    // The thumbnails after the stage: each read clears the charts of the read before.
    const strip = document.createElement("div");
    const thumbs = init(strip, { width: thumbWidth, mode: "list" });
    await thumbs.preview(bytes);
    const small = Array.from({ length: count }, (_, at) => {
      const drawn = strip.querySelector<HTMLElement>(
        `.pptx-preview-slide-wrapper-${at}`
      );
      drawn?.style.setProperty("margin", "0");
      return drawn ?? undefined;
    });
    previewer.renderSingleSlide(0);
    return { stage: previewer, count, thumbs: small };
  } catch {
    return undefined;
  }
};

/** The slide shown in `stage` as a PNG at twice its size, drawn through SVG. */
const slidePng = async (stage: HTMLElement): Promise<Blob> => {
  const slide = stage.querySelector<HTMLElement>(".pptx-preview-slide-wrapper");
  const copy = slide?.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    throw new TypeError("No slide is shown.");
  }
  copy.style.position = "relative";
  copy.style.top = "0";
  copy.style.margin = "0";
  const width = slide?.offsetWidth ?? stageWidth;
  const height = slide?.offsetHeight ?? stageHeight;
  copy.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(copy)}</foreignObject></svg>`;
  const picture = new Image();
  picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await picture.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("No canvas to draw on.");
  }
  context.scale(2, 2);
  context.drawImage(picture, 0, 0);
  return await pngOf(canvas);
};

/** Shows `element` alone on the whole screen, where the browser lets it. */
const presentOn = async (element: HTMLElement | null): Promise<void> => {
  try {
    await element?.requestFullscreen();
  } catch {
    // Refused (a frame without the right, a browser without it): the stage stays as it is.
  }
};

/** A slide's thumbnail: its number, and the slide drawn small in its slot. */
const SlideThumb = ({
  at,
  shown,
  onGo,
}: {
  at: number;
  shown: boolean;
  onGo: (at: number) => void;
}) => {
  const { t } = useLingui();
  const number = at + 1;
  return (
    <button
      aria-current={shown ? "true" : undefined}
      aria-label={t`Slide ${number}`}
      data-thumb={at}
      onClick={() => {
        onGo(at);
      }}
      type="button"
      {...stylex.props(styles.thumb, shown && styles.thumbShown)}
    >
      {number}
      <span
        data-thumb-slot={at}
        {...stylex.props(styles.thumbSlide, shown && styles.thumbSlideShown)}
      />
    </button>
  );
};

/** The view's size, followed as it changes (and as it goes to the whole screen). */
const useViewSize = (target: RefObject<HTMLElement | null>) => {
  const [view, setView] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = target.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return holdNothing;
    }
    const watcher = new ResizeObserver(() => {
      setView({ width: element.clientWidth, height: element.clientHeight });
    });
    watcher.observe(element);
    return () => {
      watcher.disconnect();
    };
  }, [target]);
  return view;
};

/** A PowerPoint deck as it came (see the file's head). */
export const PptxViewer = ({
  url,
  title,
  handle,
}: {
  url: string;
  title: string;
  handle: ViewerHandle;
}) => {
  const { t } = useLingui();
  const bytes = useFileBytes(url);
  const ready = bytes.state === "ready" ? bytes.bytes : undefined;
  const [deck, setDeck] = useState<{
    of: ArrayBuffer;
    deck: Deck | undefined;
  }>();
  const [index, setIndex] = useState(0);
  const [railOpen, setRailOpen] = useState(true);
  const [manual, setManual] = useState<number>();
  const stageFrame = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const view = useViewSize(stageFrame);
  const shown = deck?.of === ready ? deck?.deck : undefined;
  const count = shown?.count ?? 0;
  useEffect(() => {
    const into = stage.current;
    if (ready === undefined || into === null) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const drawn = await drawDeck(ready, into);
      if (!gone) {
        setDeck({ of: ready, deck: drawn });
        setIndex(0);
      }
    })();
    return () => {
      gone = true;
    };
  }, [ready]);
  // Each slide drawn small goes into its thumbnail's slot, once the slots are drawn.
  useEffect(() => {
    const thumbs = rail.current;
    if (shown === undefined || thumbs === null) {
      return;
    }
    for (const [at, drawn] of shown.thumbs.entries()) {
      const slot = thumbs.querySelector(`[data-thumb-slot="${at}"]`);
      if (drawn !== undefined && slot !== null) {
        slot.replaceChildren(drawn);
      }
    }
  }, [shown]);
  const goTo = (next: number) => {
    if (shown === undefined || count === 0) {
      return;
    }
    const target = Math.min(count - 1, Math.max(0, next));
    shown.stage.renderSingleSlide(target);
    setIndex(target);
    rail.current
      ?.querySelector(`[data-thumb="${target}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const present = () => {
    void presentOn(stageFrame.current);
  };
  // Fitted to the view, never past twice its size, until a zoom is chosen.
  const fitted =
    view.width === 0
      ? 1
      : clampZoom(
          Math.min(
            (view.width - 48) / stageWidth,
            (view.height - 112) / stageHeight
          ),
          0.2,
          maxZoom
        );
  const zoom = manual ?? fitted;
  const zoomTo = (next: number) => {
    setManual(clampZoom(next, minZoom, maxZoom));
  };
  const zoomIn = () => {
    zoomTo(zoomStepOf(zoom, 1, minZoom, maxZoom));
  };
  const zoomOut = () => {
    zoomTo(zoomStepOf(zoom, -1, minZoom, maxZoom));
  };
  useZoomKeys({
    zoomIn,
    zoomOut,
    reset: () => {
      setManual(undefined);
    },
  });
  useWheelZoom(stageFrame, (factor) => {
    zoomTo(zoom * factor);
  });
  useDocumentKeys((event) => {
    if (
      typing(event.target) ||
      onControl(event.target) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    const keys: Record<string, () => void> = {
      ArrowRight: () => {
        goTo(index + 1);
      },
      ArrowDown: () => {
        goTo(index + 1);
      },
      PageDown: () => {
        goTo(index + 1);
      },
      " ": () => {
        goTo(event.shiftKey ? index - 1 : index + 1);
      },
      ArrowLeft: () => {
        goTo(index - 1);
      },
      ArrowUp: () => {
        goTo(index - 1);
      },
      PageUp: () => {
        goTo(index - 1);
      },
      Home: () => {
        goTo(0);
      },
      End: () => {
        goTo(count - 1);
      },
      f: present,
      F: present,
    };
    const action = keys[event.key];
    if (action !== undefined && shown !== undefined) {
      event.preventDefault();
      action();
    }
  });
  useEffect(() => {
    const owner = {};
    const into = stage.current;
    if (shown !== undefined && into !== null) {
      handle.attach(owner, { snapshot: async () => await slidePng(into) });
    }
    return () => {
      handle.detach(owner);
    };
  }, [handle, shown]);
  const number = index + 1;
  if (
    bytes.state === "failed" ||
    (deck !== undefined && deck.of === ready && deck.deck === undefined)
  ) {
    return (
      <ViewerRoot kind="pptx" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="pptx" label={title}>
      <div {...stylex.props(styles.body)}>
        <nav
          aria-label={t`Slides`}
          ref={rail}
          {...stylex.props(
            styles.rail,
            (!railOpen || shown === undefined) && styles.folded
          )}
        >
          {Array.from({ length: count }, (_, at) => (
            <SlideThumb at={at} key={at} onGo={goTo} shown={at === index} />
          ))}
        </nav>
        <section
          aria-label={t`Slide ${number} of ${count}`}
          ref={stageFrame}
          {...stylex.props(styles.stage)}
        >
          {shown === undefined ? (
            <ViewerLoading label={t`Opening the deck`} />
          ) : null}
          {/* pptx-preview draws the slide here, outside React's own tree. */}
          <div
            ref={stage}
            {...stylex.props(
              styles.slide,
              styles.zoomed(zoom),
              shown === undefined && styles.folded
            )}
          />
        </section>
      </div>
      {shown === undefined ? null : (
        <ControlBar label={t`Deck controls`}>
          <Button
            aria-label={t`Thumbnails`}
            aria-pressed={railOpen}
            onClick={() => {
              setRailOpen(!railOpen);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={PanelLeftIcon} />
          </Button>
          <ControlRule />
          <Button
            aria-label={t`Previous slide`}
            disabled={index <= 0}
            onClick={() => {
              goTo(index - 1);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ChevronLeftIcon} />
          </Button>
          <ControlWords>{t`Slide ${number} / ${count}`}</ControlWords>
          <Button
            aria-label={t`Next slide`}
            disabled={index >= count - 1}
            onClick={() => {
              goTo(index + 1);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ChevronRightIcon} />
          </Button>
          <ControlRule />
          <ZoomButtons
            onReset={() => {
              zoomTo(1);
            }}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            zoom={zoom}
          />
          <Button
            aria-label={t`Zoom to fit`}
            aria-pressed={manual === undefined}
            onClick={() => {
              setManual(undefined);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ScanIcon} />
          </Button>
          <ControlRule />
          <Button onClick={present} size="xs" variant="ghost">
            <Icon icon={PlayIcon} />
            {t`Present`}
          </Button>
        </ControlBar>
      )}
    </ViewerRoot>
  );
};
