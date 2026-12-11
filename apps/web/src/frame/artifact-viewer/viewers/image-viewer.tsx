import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, LayoutGridIcon, ScanIcon } from "@grasp-os/ui/lib/icons";
import { colors, shadow, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  clampZoom,
  ControlBar,
  ControlRule,
  holdNothing,
  useFileBytes,
  usePan,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ViewerScroller,
  ZoomButtons,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A picture as it came (a PNG, a JPEG, a WebP, a GIF), in the Artifact
// workspace: fitted to the view at first, zoomed from 25% to 500% (⌘+,
// ⌘−, ⌘0, or ⌘ or Ctrl with the wheel), dragged to pan once larger than
// the view, on a checkerboard while asked (to see a logo's or a
// diagram's transparency), its size in pixels beside the zoom. Its bytes
// are drawn from a `data:` address: the frontend's policy shows pictures
// from Grasp and `data:` alone, never a `blob:`.

const minZoom = 0.25;
const maxZoom = 5;

const styles = stylex.create({
  // The picture, centred while smaller than the view, scrolled to any edge once larger.
  stage: {
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: "max-content",
    height: "max-content",
    minWidth: "100%",
    minHeight: "100%",
    padding: space["6"],
    paddingBlockEnd: space["20"],
  },
  picture: {
    display: "block",
    maxWidth: "none",
    boxShadow: shadow.sm,
    userSelect: "none",
    // The picture's own pixels, crisp when zoomed past its size.
    imageRendering: "auto",
  },
  sized: (width: number, height: number) => ({
    width: `${width}px`,
    height: `${height}px`,
  }),
  crisp: { imageRendering: "pixelated" },
  // A checkerboard under it, to see where it is transparent.
  checkered: {
    backgroundColor: colors.card,
    backgroundImage: `conic-gradient(${colors.border} 25%, transparent 0 50%, ${colors.border} 0 75%, transparent 0)`,
    backgroundSize: "16px 16px",
  },
});

/** A picture's address where none could be made. */
const nothing: string | undefined = undefined;

/** `bytes` as a `data:` address of `mediaType`. */
const dataUrlOf = async (
  bytes: ArrayBuffer,
  mediaType: string
): Promise<string | undefined> => {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  const reader = new FileReader();
  reader.addEventListener("load", () => {
    resolve(typeof reader.result === "string" ? reader.result : undefined);
  });
  reader.addEventListener("error", () => {
    // Nothing read: the viewer says it couldn't open the picture.
    resolve(nothing);
  });
  reader.readAsDataURL(new Blob([bytes], { type: mediaType }));
  return await promise;
};

/** The view's size, followed as it changes. */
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

/** The picture's size in pixels, beside the zoom. */
const Dimensions = ({ width, height }: { width: number; height: number }) => {
  const { t } = useLingui();
  return (
    <Badge variant="secondary">
      {t({
        message: `${width} × ${height}`,
        context: "a picture's width and height in pixels",
      })}
    </Badge>
  );
};

/** A picture as it came (see the file's head). */
export const ImageViewer = ({
  url,
  title,
  mediaType,
}: {
  url: string;
  title: string;
  mediaType: string;
}) => {
  const { t } = useLingui();
  const bytes = useFileBytes(url);
  const ready = bytes.state === "ready" ? bytes.bytes : undefined;
  const [source, setSource] = useState<{
    of: ArrayBuffer;
    url: string | undefined;
  }>();
  const [natural, setNatural] = useState<{ width: number; height: number }>();
  const [manual, setManual] = useState<number>();
  const [checkered, setCheckered] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const view = useViewSize(scroller);
  useEffect(() => {
    if (ready === undefined) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const made = await dataUrlOf(ready, mediaType);
      if (!gone) {
        setSource({ of: ready, url: made });
      }
    })();
    return () => {
      gone = true;
    };
  }, [ready, mediaType]);
  const shown = source?.of === ready ? source?.url : undefined;
  // Fitted, at most its own size, until a zoom is chosen.
  const fitted =
    natural === undefined || view.width === 0
      ? 1
      : clampZoom(
          Math.min(
            1,
            (view.width - 48) / natural.width,
            (view.height - 112) / natural.height
          ),
          0.01,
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
  const pan = usePan(() => true);
  if (
    bytes.state === "failed" ||
    (source !== undefined && source.of === ready && source.url === undefined)
  ) {
    return (
      <ViewerRoot kind="image" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="image" label={title}>
      {shown === undefined ? (
        <ViewerLoading label={t`Opening the picture`} />
      ) : (
        <ViewerScroller
          grab
          grabbing={pan.panning}
          handlers={pan.handlers}
          label={t`Picture ${title}`}
          ref={scroller}
        >
          <div {...stylex.props(styles.stage)}>
            <img
              alt={title}
              draggable={false}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget;
                setNatural({ width: naturalWidth, height: naturalHeight });
              }}
              src={shown}
              {...stylex.props(
                styles.picture,
                natural !== undefined &&
                  styles.sized(natural.width * zoom, natural.height * zoom),
                zoom > 2 && styles.crisp,
                checkered && styles.checkered
              )}
            />
          </div>
        </ViewerScroller>
      )}
      {shown === undefined ? null : (
        <ControlBar label={t`Picture controls`}>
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
          <Button
            aria-label={t`Show transparency`}
            aria-pressed={checkered}
            onClick={() => {
              setCheckered(!checkered);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={LayoutGridIcon} />
          </Button>
          {natural === undefined ? null : (
            <Dimensions height={natural.height} width={natural.width} />
          )}
        </ControlBar>
      )}
    </ViewerRoot>
  );
};
