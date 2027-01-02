import { radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type * as DocxPreviewModule from "docx-preview";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { alignedLists, inTheDark, unbroken } from "./docx-look.ts";
import { nearFonts } from "./near-fonts.ts";
import {
  AroundViewer,
  clampZoom,
  holdLinks,
  holdNothing,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ViewerScroller,
  withNearFonts,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A Word file as one column of its words, laid out by docx-preview (loaded
// only with a Word file) with the file's own look and no edge of a page
// anywhere, as wide as is read well, zoomed by its keys from 50% to 200%
// (⌘+, ⌘−, ⌘0, or ⌘ or Ctrl with the wheel). Its pictures come as `data:`
// addresses and no font of a file's own is loaded, as the page's policy
// allows nothing else. In the dark its words are light on the page itself:
// its colours are made for paper, and turned over there (docx-look.ts), its
// pictures on white. The file that is saved keeps its own.

const minZoom = 0.5;
const maxZoom = 2;
/** How wide the words stand at first, in CSS pixels, where there is room. */
const columnWidth = 704;
/** The least beside them. */
const beside = 24;

const styles = stylex.create({
  // The column, centred while narrower than the view, scrolled to either edge once wider.
  stage: {
    boxSizing: "border-box",
    display: "flex",
    justifyContent: "center",
    width: "max-content",
    minWidth: "100%",
  },
  // All of it can be read clear of what floats at the foot.
  clear: (covered: number) => ({
    paddingBlockEnd: `calc(${covered}px + ${space["8"]})`,
  }),
  sheet: { paddingBlock: space["8"], paddingInline: `${beside}px` },
  zoomed: (zoom: number) => ({ zoom }),
});

/** docx-preview, as its module gives it. */
type DocxPreview = typeof DocxPreviewModule;

/** docx-preview, loaded once it is needed. */
const loadDocxPreview = async (): Promise<DocxPreview> =>
  await import("docx-preview");

/** A computed length, "96px", as its number. */
const pixels = (length: string): number => Number(length.replace("px", ""));

/** Takes the page off `page`, one of docx-preview's: its words stay as wide as they print. */
const withoutPage = (page: HTMLElement): void => {
  const { paddingLeft, paddingRight } = getComputedStyle(page);
  const width = page.offsetWidth - pixels(paddingLeft) - pixels(paddingRight);
  Object.assign(page.style, {
    width: `${width}px`,
    minHeight: "0",
    margin: "0",
    padding: "0",
    background: "transparent",
    boxShadow: "none",
    // A first title is taller than its line.
    overflow: "visible",
  });
};

/**
 * Lays the Word file in `bytes` out as one column in `into`, its styles
 * with it, its links held for `onLink`: true once drawn. Outside the
 * component: the React Compiler doesn't compile `try`.
 */
const drawDocx = async (
  bytes: ArrayBuffer,
  into: HTMLElement,
  onLink: (href: string) => void
): Promise<boolean> => {
  try {
    const { renderAsync } = await loadDocxPreview();
    await renderAsync(bytes, into, into, {
      inWrapper: true,
      ignoreWidth: false,
      // What stands at the top and the foot of each page says nothing without pages.
      breakPages: false,
      renderHeaders: false,
      renderFooters: false,
      // The policy shows pictures from `data:`, never `blob:`, and loads no font of a file's.
      useBase64URL: true,
      ignoreFonts: true,
      renderComments: false,
      renderChanges: false,
      // A page of HTML inside a file is never drawn.
      renderAltChunks: false,
    });
    for (const wrapper of into.querySelectorAll<HTMLElement>(".docx-wrapper")) {
      wrapper.style.background = "transparent";
      wrapper.style.padding = "0";
      // A list's numbers, which it draws in no font of their own: Word's.
      wrapper.style.fontFamily = nearFonts("Calibri");
      wrapper.style.fontSize = "11pt";
    }
    for (const page of into.querySelectorAll<HTMLElement>("section")) {
      withoutPage(page);
    }
    for (const style of into.querySelectorAll("style")) {
      style.textContent = alignedLists(
        unbroken(inTheDark(withNearFonts(style.textContent)))
      );
    }
    for (const words of into.querySelectorAll<HTMLElement>("[style]")) {
      const own = words.style.cssText;
      const dark = inTheDark(own);
      if (dark !== own) {
        words.style.cssText = dark;
      }
    }
    // A quote's line stands clear of its words, as in Word.
    for (const quoted of into.querySelectorAll<HTMLElement>(
      'p[style*="border-left"]'
    )) {
      quoted.style.paddingInlineStart = "0.6em";
    }
    // Drawn for paper, maybe with nothing behind it.
    for (const picture of into.querySelectorAll<HTMLElement>("img")) {
      picture.style.backgroundColor = "light-dark(transparent, white)";
      picture.style.borderRadius = radius.sm;
    }
    for (const words of into.querySelectorAll<HTMLElement>(
      '[style*="font-family"]'
    )) {
      words.style.fontFamily = nearFonts(words.style.fontFamily);
    }
    holdLinks(into, onLink);
    return true;
  } catch {
    return false;
  }
};

/** The view's width, followed as it changes. */
const useViewWidth = (target: RefObject<HTMLElement | null>): number => {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = target.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return holdNothing;
    }
    const watcher = new ResizeObserver(() => {
      setWidth(element.clientWidth);
    });
    watcher.observe(element);
    return () => {
      watcher.disconnect();
    };
  }, [target]);
  return width;
};

/** A Word file as one column (see the file's head). */
export const DocxViewer = ({
  bytes,
  title,
  onLink,
}: {
  bytes: ArrayBuffer;
  title: string;
  /** A link in it pressed: where it leads, which the page asks about first. */
  onLink: (href: string) => void;
}) => {
  const { t } = useLingui();
  const { covered } = use(AroundViewer);
  const pressed = useEffectEvent(onLink);
  const [drawn, setDrawn] = useState<{
    of: ArrayBuffer;
    ok: boolean;
    width: number;
  }>();
  const [manual, setManual] = useState<number>();
  const scroller = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const viewWidth = useViewWidth(scroller);
  useEffect(() => {
    // A mount of its own each time: a draw that is overtaken ends in one that is gone.
    const into = document.createElement("div");
    // Laid out, as its words are measured, but neither seen nor pressed until they are whole.
    into.style.visibility = "hidden";
    column.current?.append(into);
    let gone = false;
    void (async () => {
      const ok = await drawDocx(bytes, into, (href) => {
        pressed(href);
      });
      if (!gone) {
        into.style.visibility = "";
        const sections = into.querySelectorAll<HTMLElement>("section");
        setDrawn({
          of: bytes,
          ok,
          width: Math.max(
            0,
            ...[...sections].map((section) => section.offsetWidth)
          ),
        });
      }
    })();
    return () => {
      gone = true;
      into.remove();
    };
  }, [bytes]);
  const shown = drawn?.of === bytes ? drawn : undefined;
  // As wide as is read well at first, or as the view is.
  const fitted =
    shown === undefined || shown.width === 0 || viewWidth === 0
      ? 1
      : clampZoom(
          Math.min(columnWidth, viewWidth - 2 * beside) / shown.width,
          0.2,
          maxZoom
        );
  const zoom = manual ?? fitted;
  // As far out as it is fitted, where the view is narrow.
  const least = Math.min(minZoom, fitted);
  const zoomTo = (next: number) => {
    setManual(clampZoom(next, least, maxZoom));
  };
  const zoomIn = () => {
    zoomTo(zoomStepOf(zoom, 1, least, maxZoom));
  };
  const zoomOut = () => {
    zoomTo(zoomStepOf(zoom, -1, least, maxZoom));
  };
  useZoomKeys({
    zoomIn,
    zoomOut,
    reset: () => {
      setManual(undefined);
    },
  });
  useWheelZoom(scroller, (factor) => {
    zoomTo(zoom * factor);
  });
  if (shown?.ok === false) {
    return (
      <ViewerRoot kind="docx" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="docx" label={title}>
      <ViewerScroller label={title} ref={scroller}>
        {shown === undefined ? (
          <ViewerLoading label={t`Opening the document`} />
        ) : null}
        <div {...stylex.props(styles.stage, styles.clear(covered))}>
          <div {...stylex.props(shown !== undefined && styles.sheet)}>
            {/* docx-preview draws the words here, outside React's own tree. */}
            <div ref={column} {...stylex.props(styles.zoomed(zoom))} />
          </div>
        </div>
      </ViewerScroller>
    </ViewerRoot>
  );
};
