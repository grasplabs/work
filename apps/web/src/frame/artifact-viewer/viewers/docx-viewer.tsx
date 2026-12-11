import { Button } from "@grasp-os/ui/components/button";
import { Icon, ScanIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type * as DocxPreviewModule from "docx-preview";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  clampZoom,
  ControlBar,
  ControlRule,
  ControlWords,
  holdNothing,
  useFileBytes,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ViewerScroller,
  ZoomButtons,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A Word file as it came, in the Artifact workspace: laid out as its
// pages by docx-preview (built into the app, loaded only with a Word
// file), each page on the canvas's muted ground as it would print, at the
// view's width at first, zoomed from 50% to 200% (⌘+, ⌘−, ⌘0, or ⌘ or Ctrl
// with the wheel). Its pictures come as `data:` addresses and its own
// fonts are left to the page's, as the frontend's policy allows nothing
// else. The page's bar offers Edit as Grasp Doc, which reads the same file
// with Mammoth into the document editor (source-artifact.tsx).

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

/** Loads docx-preview, for a card's hover: nothing is drawn. */
export const warmDocxEngine = async (): Promise<void> => {
  await loadDocxPreview();
};

/**
 * Lays the Word file in `bytes` out as pages in `into`, its styles with
 * them: true once drawn. Outside the component: the React Compiler doesn't
 * compile `try`.
 */
const drawDocx = async (
  bytes: ArrayBuffer,
  into: HTMLElement
): Promise<boolean> => {
  try {
    const { renderAsync } = await loadDocxPreview();
    into.replaceChildren();
    await renderAsync(bytes, into, into, {
      inWrapper: true,
      ignoreWidth: false,
      breakPages: true,
      // The policy shows pictures from `data:`, never `blob:`, and loads no font of a file's.
      useBase64URL: true,
      ignoreFonts: true,
      renderComments: false,
      renderChanges: false,
    });
    // The pages stand on the canvas's own ground, not docx-preview's grey.
    for (const wrapper of into.querySelectorAll<HTMLElement>(".docx-wrapper")) {
      wrapper.style.background = "transparent";
    }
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

/** A Word file as it came (see the file's head). */
export const DocxViewer = ({ url, title }: { url: string; title: string }) => {
  const { t } = useLingui();
  const bytes = useFileBytes(url);
  const ready = bytes.state === "ready" ? bytes.bytes : undefined;
  const [drawn, setDrawn] = useState<{
    of: ArrayBuffer;
    ok: boolean;
    width: number;
    pages: number;
  }>();
  const [manual, setManual] = useState<number>();
  const scroller = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const viewWidth = useViewWidth(scroller);
  useEffect(() => {
    const into = pages.current;
    if (ready === undefined || into === null) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const ok = await drawDocx(ready, into);
      if (!gone) {
        const sections = into.querySelectorAll<HTMLElement>("section");
        setDrawn({
          of: ready,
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
    };
  }, [ready]);
  const shown = drawn?.of === ready ? drawn : undefined;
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
  useWheelZoom(scroller, (factor) => {
    zoomTo(zoom * factor);
  });
  const pageCount = shown?.pages ?? 0;
  if (bytes.state === "failed" || shown?.ok === false) {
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
          <ViewerLoading label={t`Opening the Word file`} />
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
