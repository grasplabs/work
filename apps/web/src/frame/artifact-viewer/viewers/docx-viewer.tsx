import { Button } from "@grasp-os/ui/components/button";
import { Icon, ScanIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type * as DocxPreviewModule from "docx-preview";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { layPages } from "./docx-pages.ts";
import { nearFonts } from "./near-fonts.ts";
import {
  clampZoom,
  ControlBar,
  ControlRule,
  ControlWords,
  holdLinks,
  holdNothing,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ViewerScroller,
  withNearFonts,
  ZoomButtons,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A Word file laid out as its pages by docx-preview (loaded only with a
// Word file), on the canvas's muted ground as they would print, at the
// view's width at first, zoomed from 50% to 200% (⌘+, ⌘−, ⌘0, or ⌘ or Ctrl
// with the wheel). Its pictures come as `data:` addresses and no font of a
// file's own is loaded, as the page's policy allows nothing else.

const minZoom = 0.5;
const maxZoom = 2;

const styles = stylex.create({
  // The pages, centred while narrower than the view, scrolled to either edge once wider.
  stage: {
    boxSizing: "border-box",
    width: "max-content",
    minWidth: "100%",
    paddingBlockEnd: space["16"],
  },
  zoomed: (zoom: number) => ({ zoom }),
});

/** docx-preview, as its module gives it. */
type DocxPreview = typeof DocxPreviewModule;

/** docx-preview, loaded once it is needed. */
const loadDocxPreview = async (): Promise<DocxPreview> =>
  await import("docx-preview");

/**
 * Lays the Word file in `bytes` out as pages in `into`, its styles with
 * them, its links held for `onLink`: true once drawn. Outside the component: the React Compiler doesn't
 * compile `try`.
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
      breakPages: true,
      // The policy shows pictures from `data:`, never `blob:`, and loads no font of a file's.
      useBase64URL: true,
      ignoreFonts: true,
      renderComments: false,
      renderChanges: false,
      // A page of HTML inside a file is never drawn.
      renderAltChunks: false,
    });
    // The pages stand on the canvas's own ground, not docx-preview's grey.
    for (const wrapper of into.querySelectorAll<HTMLElement>(".docx-wrapper")) {
      wrapper.style.background = "transparent";
      // A list's numbers, which it draws in no font of their own: Word's.
      wrapper.style.fontFamily = nearFonts("Calibri");
      wrapper.style.fontSize = "11pt";
    }
    for (const page of into.querySelectorAll<HTMLElement>("section")) {
      page.style.boxShadow = "var(--damsko-shadow-md)";
    }
    for (const style of into.querySelectorAll("style")) {
      style.textContent = withNearFonts(style.textContent);
    }
    for (const words of into.querySelectorAll<HTMLElement>(
      '[style*="font-family"]'
    )) {
      words.style.fontFamily = nearFonts(words.style.fontFamily);
    }
    layPages(into);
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

/** A Word file as its pages (see the file's head). */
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
  const pressed = useEffectEvent(onLink);
  const [drawn, setDrawn] = useState<{
    of: ArrayBuffer;
    ok: boolean;
    width: number;
    pages: number;
  }>();
  const [manual, setManual] = useState<number>();
  const scroller = useRef<HTMLElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const viewWidth = useViewWidth(scroller);
  useEffect(() => {
    // A mount of its own each time: a draw that is overtaken ends in one that is gone.
    const into = document.createElement("div");
    // Laid out, as its pages are measured, but neither seen nor pressed until they are whole.
    into.style.visibility = "hidden";
    pages.current?.append(into);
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
          pages: sections.length,
        });
      }
    })();
    return () => {
      gone = true;
      into.remove();
    };
  }, [bytes]);
  const shown = drawn?.of === bytes ? drawn : undefined;
  // Fitted to the view's width at first, never past its own size.
  const fitted =
    shown === undefined || shown.width === 0 || viewWidth === 0
      ? 1
      : clampZoom(
          Math.min(1, (viewWidth - 32) / (shown.width + 60)),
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
  const pageCount = shown?.pages ?? 0;
  if (shown?.ok === false) {
    return (
      <ViewerRoot kind="docx" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="docx" label={title}>
      <ViewerScroller label={t`Pages of ${title}`} ref={scroller}>
        {shown === undefined ? (
          <ViewerLoading label={t`Opening the document`} />
        ) : null}
        {/* docx-preview draws the pages here, outside React's own tree. */}
        <div ref={pages} {...stylex.props(styles.stage, styles.zoomed(zoom))} />
      </ViewerScroller>
      {shown === undefined ? null : (
        <ControlBar label={t`Word file controls`}>
          <ControlWords>
            {t`${plural(pageCount, { one: "# page", other: "# pages" })}`}
          </ControlWords>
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
        </ControlBar>
      )}
    </ViewerRoot>
  );
};
