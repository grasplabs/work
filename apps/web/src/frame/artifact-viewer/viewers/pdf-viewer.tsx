import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  Icon,
  PanelLeftIcon,
  ScanIcon,
  SearchIcon,
  XIcon,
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
import type * as PdfjsModule from "pdfjs-dist";
import type {
  PDFDocumentProxy,
  PageViewport,
  RenderTask,
  TextLayer,
} from "pdfjs-dist";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { highlights, matchesIn } from "../find.ts";
import type { ViewerHandle } from "./viewer-handle.ts";
import {
  clampZoom,
  ControlBar,
  ControlRule,
  ControlWords,
  holdNothing,
  pngOf,
  useDocumentKeys,
  useFileBytes,
  usePan,
  useSpaceHeld,
  useWheelZoom,
  useZoomKeys,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
  ViewerScroller,
  ZoomButtons,
  zoomStepOf,
} from "./viewer-parts.tsx";

// A PDF as it came, in the Artifact workspace (a contract of many pages, an
// A3 floor plan from a drawing program): drawn by pdf.js, built into the
// app, its engine a file of its own loaded only with a PDF. The policy the
// frontend runs under starts no worker (`worker-src 'none'`), so pdf.js's
// worker runs as a module in the page, its own file too: nothing is
// fetched from anywhere but Grasp. Page 1 is drawn first, sharp at the
// screen's density; the rest as they scroll near. Its words lie over each
// page as text, so they can be selected and copied, and found (⌘F) across
// every page. Its controls float at the canvas's foot: the thumbnails
// (closed at first), the page of how many, the zoom (50% to 400%, the
// width or the whole page fitted; ⌘+, ⌘−, ⌘0, and ⌘ or Ctrl with the
// wheel), and find. Larger than the view, it pans by dragging the page
// outside its words, or anywhere with Space held.

/** CSS pixels to a PDF point: a page at 100% is its printed size. */
const cssPerPoint = 96 / 72;

/** The zoom's bounds. */
const minZoom = 0.5;
const maxZoom = 4;

/** A canvas's most pixels: past this a deep zoom is drawn softer, never refused. */
const maxCanvasPixels = 2 ** 25;

/** The width a thumbnail is drawn at, in CSS pixels. */
const thumbWidth = 112;

/** The highlights find draws, by their names in the view's styles. */
const MATCHES = "pdf-viewer-match";
const CURRENT = "pdf-viewer-match-current";

/**
 * The text layer pdf.js lays over each page, as its own viewer styles it
 * (`pdf_viewer.css`): its runs placed by pdf.js, transparent until
 * selected. Its runs are pdf.js's, never the page's elements, so this
 * one stylesheet, scoped to the layer, is adopted once rather than
 * written with StyleX.
 */
const textLayerCss = `
[data-pdf-text] {
  position: absolute; inset: 0; overflow: clip; line-height: 1;
  text-align: initial; letter-spacing: normal; word-spacing: normal;
  text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0;
  z-index: 0; caret-color: CanvasText;
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
[data-pdf-text] :is(span, br) {
  color: transparent; position: absolute; white-space: pre; cursor: text;
  transform-origin: 0% 0%; user-select: text;
}
[data-pdf-text] > :not(.markedContent),
[data-pdf-text] .markedContent span:not(.markedContent) {
  z-index: 1; --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1; --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
[data-pdf-text] .markedContent { display: contents; }
[data-pdf-text] ::selection { background: color-mix(in srgb, Highlight 35%, transparent); }
`;

/** Whether the text layer's stylesheet is adopted yet. */
let textLayerAdopted = false;

/** Adopts the text layer's stylesheet, once. */
const adoptTextLayer = (): void => {
  if (textLayerAdopted || typeof CSSStyleSheet === "undefined") {
    return;
  }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(textLayerCss);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  textLayerAdopted = true;
};

const styles = stylex.create({
  body: { display: "flex", flexGrow: 1, minWidth: 0, minHeight: 0 },
  // The pages, one under another, centred while narrower than the view
  // and scrolled to either edge once wider.
  pages: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    boxSizing: "border-box",
    width: "max-content",
    minWidth: "100%",
    paddingBlockStart: space["6"],
    paddingBlockEnd: space["20"],
    paddingInline: space["6"],
  },
  page: {
    position: "relative",
    flexShrink: 0,
    overflow: "hidden",
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  },
  pageSize: (width: number, height: number, scale: number) => ({
    width: `${width}px`,
    height: `${height}px`,
    "--total-scale-factor": scale,
  }),
  drawn: { position: "absolute", inset: 0 },
  canvas: { display: "block", width: "100%", height: "100%" },
  // The pages' matches as find marks them.
  marked: {
    "::highlight(pdf-viewer-match)": {
      backgroundColor: `color-mix(in oklch, ${colors.warning} 30%, transparent)`,
    },
    "::highlight(pdf-viewer-match-current)": {
      backgroundColor: `color-mix(in oklch, ${colors.warning} 65%, transparent)`,
    },
  },
  // The thumbnails, down the left, while open.
  rail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    flexShrink: 0,
    width: "10rem",
    overflowY: "auto",
    boxSizing: "border-box",
    paddingBlock: space["4"],
    paddingBlockEnd: space["20"],
    backgroundColor: colors.card,
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  thumb: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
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
  thumbPage: {
    position: "relative",
    overflow: "hidden",
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    outlineOffset: "2px",
  },
  thumbPageShown: { outline: `2px solid ${colors.ring}` },
  // Find, floating at the top of the canvas's end.
  find: {
    position: "absolute",
    insetBlockStart: space["3"],
    insetInlineEnd: space["4"],
    zIndex: 2,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["1"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.md,
  },
  findField: { width: "12rem" },
});

/** pdf.js, as its module gives it. */
type Pdfjs = typeof PdfjsModule;

/** pdf.js and its worker, loaded once, the worker made the page's own. */
let engine: Promise<Pdfjs> | undefined;

/** pdf.js, ready: its worker set to run in the page, which the frontend's policy keeps workers out of. */
const loadPdfjs = async (): Promise<Pdfjs> => {
  engine ??= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs"),
    ]);
    Object.assign(globalThis, { pdfjsWorker: worker });
    return pdfjs;
  })();
  try {
    return await engine;
  } catch (error) {
    engine = undefined;
    throw error;
  }
};

/** Loads pdf.js and its worker, for a card's hover: nothing is drawn. */
export const warmPdfEngine = async (): Promise<void> => {
  await loadPdfjs();
};

/** A page's size in PDF points, at 100%. */
interface PageSize {
  width: number;
  height: number;
}

/** The document opened: pdf.js, the document, its first page's size, and its close. */
interface Opened {
  pdfjs: Pdfjs;
  doc: PDFDocumentProxy;
  first: PageSize;
  close: () => Promise<void>;
}

/** A document's close, before one was opened. */
const closeNothing = async () => {
  // Nothing was opened.
};

/** Opens the PDF in `bytes` (a copy: pdf.js takes what it is given). Outside the component: the React Compiler doesn't compile `try`. */
const openPdf = async (bytes: ArrayBuffer): Promise<Opened | undefined> => {
  let close = closeNothing;
  try {
    const pdfjs = await loadPdfjs();
    const task = pdfjs.getDocument({
      data: new Uint8Array(structuredClone(bytes)),
    });
    close = async () => {
      await task.destroy();
    };
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    return { pdfjs, doc, first: { width, height }, close };
  } catch {
    await close();
    return undefined;
  }
};

/** Every page's size, in order: pages pdf.js couldn't read take the first's. */
const sizesOf = async (
  doc: PDFDocumentProxy,
  first: PageSize
): Promise<PageSize[]> =>
  await Promise.all(
    Array.from({ length: doc.numPages }, async (_, at) => {
      try {
        const page = await doc.getPage(at + 1);
        const { width, height } = page.getViewport({ scale: 1 });
        return { width, height };
      } catch {
        return first;
      }
    })
  );

/** The density a page is drawn at: the screen's, less where the canvas would be too large. */
const densityFor = (viewport: PageViewport, wanted: number): number =>
  Math.min(
    wanted,
    Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height))
  );

/** A drawing of a page under way: what it comes to (drawn or not), and its stop. */
interface Drawing {
  done: Promise<boolean>;
  cancel: () => void;
}

/** The class StyleX gives a page's canvas, which pdf.js's canvas is drawn in. */
const canvasClass = (): string => stylex.props(styles.canvas).className ?? "";

/**
 * Draws page `number` at `scale` (100% is 1) into a canvas of its own, put
 * in `host` once drawn so the page never blanks while it is drawn again;
 * then its words, when `text` is given, as pdf.js lays them.
 */
const drawPage = ({
  opened,
  number,
  scale,
  host,
  text,
}: {
  opened: Opened;
  number: number;
  scale: number;
  host: HTMLElement;
  text: HTMLElement | null;
}): Drawing => {
  let cancelled = false;
  let task: RenderTask | undefined;
  let layer: TextLayer | undefined;
  const done = (async () => {
    try {
      const page = await opened.doc.getPage(number);
      if (cancelled) {
        return false;
      }
      const viewport = page.getViewport({ scale: scale * cssPerPoint });
      const density = densityFor(viewport, globalThis.devicePixelRatio || 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * density));
      canvas.height = Math.max(1, Math.floor(viewport.height * density));
      canvas.className = canvasClass();
      task = page.render({
        canvas,
        viewport,
        transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
      });
      await task.promise;
      if (cancelled) {
        return false;
      }
      host.replaceChildren(canvas);
      if (text !== null) {
        const words = await page.getTextContent();
        if (cancelled) {
          return false;
        }
        text.replaceChildren();
        layer = new opened.pdfjs.TextLayer({
          textContentSource: words,
          container: text,
          viewport,
        });
        await layer.render();
      }
      return !cancelled;
    } catch {
      return false;
    }
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
      task?.cancel();
      layer?.cancel();
    },
  };
};

/** Page `number` drawn as a PNG at twice its printed size. */
const pagePng = async (opened: Opened, number: number): Promise<Blob> => {
  const page = await opened.doc.getPage(number);
  const viewport = page.getViewport({ scale: 2 * cssPerPoint });
  const density = densityFor(viewport, 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * density);
  canvas.height = Math.floor(viewport.height * density);
  await page.render({
    canvas,
    viewport,
    transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
  }).promise;
  return await pngOf(canvas);
};

/** Each page's words, as its text layer runs them together: what find searches. */
const wordsOf = async (doc: PDFDocumentProxy): Promise<string[]> =>
  await Promise.all(
    Array.from({ length: doc.numPages }, async (_, at) => {
      try {
        const page = await doc.getPage(at + 1);
        const content = await page.getTextContent();
        return content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join("");
      } catch {
        return "";
      }
    })
  );

/** What a regular expression would read as its own syntax. */
const special = /[.*+?^${}()|[\]\\]/gu;

/** A match of find: its page, and which of that page's it is. */
interface Match {
  page: number;
  nth: number;
}

/** Every match of `query` in the pages' `words`, page by page. */
const matchesOf = (words: readonly string[], query: string): Match[] => {
  const needle = query.trim();
  if (needle === "") {
    return [];
  }
  const pattern = new RegExp(needle.replaceAll(special, "\\$&"), "giu");
  return words.flatMap((text, at) =>
    [...text.matchAll(pattern)].map((_, nth) => ({ page: at + 1, nth }))
  );
};

/**
 * Calls `onNear` once `target` comes within reach of the view
 * (`scroller`'s), a screen or so ahead, so a page is drawn before it shows.
 */
const useNear = (
  target: RefObject<HTMLElement | null>,
  scroller: RefObject<HTMLElement | null>,
  initially: boolean
): boolean => {
  const [near, setNear] = useState(initially);
  useEffect(() => {
    const element = target.current;
    if (
      near ||
      element === null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return holdNothing;
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
        }
      },
      { root: scroller.current, rootMargin: "1200px 600px" }
    );
    watcher.observe(element);
    return () => {
      watcher.disconnect();
    };
  }, [near, target, scroller]);
  return near;
};

/** One page: its box at the zoom's size, drawn once near the view, its words over it. */
const PdfPage = ({
  opened,
  number,
  pageSize,
  scale,
  scroller,
  onDrawn,
}: {
  opened: Opened;
  number: number;
  pageSize: PageSize;
  scale: number;
  scroller: RefObject<HTMLElement | null>;
  /** The page's words are laid over it, for find's marks. */
  onDrawn: () => void;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const drawn = useRef(onDrawn);
  const near = useNear(box, scroller, number === 1);
  useEffect(() => {
    drawn.current = onDrawn;
  });
  useEffect(() => {
    if (!near || host.current === null) {
      return holdNothing;
    }
    const drawing = drawPage({
      opened,
      number,
      scale,
      host: host.current,
      text: text.current,
    });
    void (async () => {
      if (await drawing.done) {
        drawn.current();
      }
    })();
    return () => {
      drawing.cancel();
    };
  }, [near, opened, number, scale]);
  const css = scale * cssPerPoint;
  return (
    <div
      data-page={number}
      ref={box}
      {...stylex.props(
        styles.page,
        styles.pageSize(pageSize.width * css, pageSize.height * css, css)
      )}
    >
      <div ref={host} {...stylex.props(styles.drawn)} />
      <div data-pdf-text="" ref={text} />
    </div>
  );
};

/** A page's thumbnail in the rail: drawn once near, a press goes to its page. */
const PdfThumb = ({
  opened,
  number,
  pageSize,
  shown,
  rail,
  onGo,
}: {
  opened: Opened;
  number: number;
  pageSize: PageSize;
  shown: boolean;
  rail: RefObject<HTMLElement | null>;
  onGo: (page: number) => void;
}) => {
  const { t } = useLingui();
  const box = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const near = useNear(box, rail, number <= 6);
  const scale = thumbWidth / (pageSize.width * cssPerPoint);
  useEffect(() => {
    if (!near || host.current === null) {
      return holdNothing;
    }
    const drawing = drawPage({
      opened,
      number,
      scale,
      host: host.current,
      text: null,
    });
    return () => {
      drawing.cancel();
    };
  }, [near, opened, number, scale]);
  const css = scale * cssPerPoint;
  return (
    <button
      aria-current={shown ? "page" : undefined}
      aria-label={t`Page ${number}`}
      onClick={() => {
        onGo(number);
      }}
      ref={box}
      type="button"
      {...stylex.props(styles.thumb, shown && styles.thumbShown)}
    >
      <span
        {...stylex.props(
          styles.thumbPage,
          styles.pageSize(pageSize.width * css, pageSize.height * css, css),
          shown && styles.thumbPageShown
        )}
      >
        <span ref={host} {...stylex.props(styles.drawn)} />
      </span>
      {number}
    </button>
  );
};

/** Find over the pages: the words, which match of how many, the way between them, and close. */
const FindPanel = ({
  query,
  count,
  current,
  onQuery,
  onMove,
  onClose,
}: {
  query: string;
  count: number;
  current: number;
  onQuery: (query: string) => void;
  onMove: (direction: 1 | -1) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const shown = current + 1;
  let counted = "";
  if (query.trim() !== "") {
    counted = count === 0 ? t`No matches` : t`${shown} / ${count}`;
  }
  return (
    <search {...stylex.props(styles.find)}>
      <Input
        aria-label={t`Find in the PDF`}
        // Find opens to be typed in, by ⌘F.
        autoFocus
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onMove(event.shiftKey ? -1 : 1);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onValueChange={onQuery}
        placeholder={t`Find in the PDF`}
        size="sm"
        style={styles.findField}
        type="search"
        value={query}
      />
      <ControlWords>{counted}</ControlWords>
      <Button
        aria-label={t`Previous match`}
        disabled={count === 0}
        onClick={() => {
          onMove(-1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next match`}
        disabled={count === 0}
        onClick={() => {
          onMove(1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
      <Button
        aria-label={t`Close find`}
        onClick={onClose}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </search>
  );
};

/** How the zoom stands: a step chosen, or the page's width or whole page fitted to the view. */
type Fit = "width" | "page" | null;

/** The zoom that fits `page` to `view` by `fit`, within the zoom's bounds. */
const fittedZoom = (
  fit: "width" | "page",
  page: PageSize,
  view: { width: number; height: number }
): number => {
  // The room round the pages (pages' padding), in CSS pixels.
  const across = (view.width - 48) / (page.width * cssPerPoint);
  const down = (view.height - 48) / (page.height * cssPerPoint);
  return clampZoom(
    fit === "width" ? across : Math.min(across, down),
    0.1,
    maxZoom
  );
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

/** The page most in view of `scroller`: the last whose top is above a third of the way down. */
const pageInView = (scroller: HTMLElement): number => {
  const line = scroller.scrollTop + scroller.clientHeight / 3;
  let found = 1;
  for (const element of scroller.querySelectorAll<HTMLElement>("[data-page]")) {
    if (element.offsetTop <= line) {
      found = Number(element.dataset.page);
    } else {
      break;
    }
  }
  return found;
};

/** Marks find's matches in the pages drawn, `current` among them, and clears them as find closes. */
const useFindMarks = ({
  scroller,
  query,
  matches,
  current,
  drawnCount,
}: {
  scroller: RefObject<HTMLElement | null>;
  query: string;
  matches: readonly Match[];
  current: number;
  /** How many times a page's words were laid: marks are found again after each. */
  drawnCount: number;
}) => {
  useEffect(() => {
    const registry = highlights();
    const element = scroller.current;
    // Nothing to mark until a page's text is drawn.
    if (registry === undefined || element === null || drawnCount === 0) {
      return holdNothing;
    }
    const all: Range[] = [];
    let shown: Range | undefined;
    const wanted = matches[current];
    for (const layer of element.querySelectorAll<HTMLElement>(
      "[data-page] [data-pdf-text]"
    )) {
      const page = Number(
        layer.closest<HTMLElement>("[data-page]")?.dataset.page
      );
      const ranges = matchesIn(layer, query);
      all.push(...ranges);
      if (wanted?.page === page) {
        shown = ranges[wanted.nth];
      }
    }
    registry.set(MATCHES, new Highlight(...all));
    registry.set(
      CURRENT,
      shown === undefined ? new Highlight() : new Highlight(shown)
    );
    return () => {
      registry.delete(MATCHES);
      registry.delete(CURRENT);
    };
  }, [scroller, query, matches, current, drawnCount]);
};

/** Follows the page most in view as `scroller` scrolls, saying it by `onPage`. */
const PageFollower = ({
  scroller,
  onPage,
}: {
  scroller: RefObject<HTMLElement | null>;
  onPage: (page: number) => void;
}) => {
  const said = useRef(onPage);
  useEffect(() => {
    said.current = onPage;
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return holdNothing;
    }
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        said.current(pageInView(element));
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", onScroll);
    };
  }, [scroller]);
  return null;
};

/**
 * The PDF at `url`, opened once its bytes are read and closed as the
 * viewer goes; `failed` where it couldn't be fetched or read.
 */
const usePdfDocument = (url: string) => {
  const bytes = useFileBytes(url);
  const ready = bytes.state === "ready" ? bytes.bytes : undefined;
  const [opened, setOpened] = useState<{
    of: ArrayBuffer;
    pdf: Opened | undefined;
  }>();
  useEffect(() => {
    if (ready === undefined) {
      return holdNothing;
    }
    let gone = false;
    let open: Opened | undefined;
    void (async () => {
      const pdf = await openPdf(ready);
      open = pdf;
      if (gone) {
        void open?.close();
      } else {
        setOpened({ of: ready, pdf });
      }
    })();
    return () => {
      gone = true;
      void open?.close();
    };
  }, [ready]);
  const shown = opened !== undefined && opened.of === ready;
  return {
    pdf: shown ? opened.pdf : undefined,
    failed: bytes.state === "failed" || (shown && opened.pdf === undefined),
  };
};

/** A PDF as it came (see the file's head). */
export const PdfViewer = ({
  url,
  title,
  handle,
}: {
  url: string;
  title: string;
  handle: ViewerHandle;
}) => {
  const { t } = useLingui();
  const { pdf, failed } = usePdfDocument(url);
  const [sizes, setSizes] = useState<PageSize[]>();
  const [manual, setManual] = useState(1);
  const [fit, setFit] = useState<Fit>("width");
  const [page, setPage] = useState(1);
  const [thumbs, setThumbs] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [words, setWords] = useState<string[]>();
  const [current, setCurrent] = useState(0);
  const [drawnCount, setDrawnCount] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  // Where the view's middle was, kept until the zoom it was taken for is drawn.
  const anchor = useRef<{ x: number; y: number; zoom: number }>(null);
  const shownPage = useRef(1);
  const view = useViewSize(scroller);
  const spaceHeld = useSpaceHeld();
  useEffect(() => {
    adoptTextLayer();
  }, []);
  // Every page's size, after page 1 is drawn: until then each takes page 1's.
  useEffect(() => {
    if (pdf === undefined) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const all = await sizesOf(pdf.doc, pdf.first);
      if (!gone) {
        setSizes(all);
      }
    })();
    return () => {
      gone = true;
    };
  }, [pdf]);
  const count = pdf?.doc.numPages ?? 0;
  const first = pdf?.first ?? { width: 595, height: 842 };
  const zoom =
    fit === null || view.width === 0 ? manual : fittedZoom(fit, first, view);
  const zoomTo = (next: number) => {
    const element = scroller.current;
    anchor.current =
      element === null || element.scrollWidth === 0
        ? null
        : {
            x:
              (element.scrollLeft + element.clientWidth / 2) /
              element.scrollWidth,
            y:
              (element.scrollTop + element.clientHeight / 2) /
              element.scrollHeight,
            zoom: clampZoom(next, minZoom, maxZoom),
          };
    setManual(clampZoom(next, minZoom, maxZoom));
    setFit(null);
  };
  // The point in the middle of the view stays there as the zoom changes.
  useLayoutEffect(() => {
    const element = scroller.current;
    const at = anchor.current;
    if (element === null || at === null || at.zoom !== zoom) {
      return;
    }
    element.scrollLeft = at.x * element.scrollWidth - element.clientWidth / 2;
    element.scrollTop = at.y * element.scrollHeight - element.clientHeight / 2;
    anchor.current = null;
  }, [zoom]);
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
      zoomTo(1);
    },
  });
  useWheelZoom(scroller, (factor) => {
    zoomTo(zoom * factor);
  });
  const goTo = (number: number) => {
    const target = Math.min(count, Math.max(1, number));
    scroller.current
      ?.querySelector(`[data-page="${target}"]`)
      ?.scrollIntoView({ block: "start" });
    setPage(target);
  };
  // Find: the pages' words read once it is first asked.
  const matches = words === undefined ? [] : matchesOf(words, query);
  useEffect(() => {
    if (!findOpen || words !== undefined || pdf === undefined) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const read = await wordsOf(pdf.doc);
      if (!gone) {
        setWords(read);
      }
    })();
    return () => {
      gone = true;
    };
  }, [findOpen, words, pdf]);
  useFindMarks({
    scroller,
    query: findOpen ? query : "",
    matches,
    current,
    drawnCount,
  });
  const showMatch = (at: number) => {
    setCurrent(at);
    const match = matches[at];
    if (match !== undefined) {
      goTo(match.page);
    }
  };
  // ⌘F finds in every page, not only those drawn: the browser's own find
  // and the workspace's see only the pages near the view.
  useDocumentKeys((event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      setFindOpen(true);
    }
  });
  // The page shown, for Export's picture of it.
  useEffect(() => {
    shownPage.current = page;
  }, [page]);
  useEffect(() => {
    const owner = {};
    if (pdf !== undefined) {
      handle.attach(owner, {
        snapshot: async () => await pagePng(pdf, shownPage.current),
      });
    }
    return () => {
      handle.detach(owner);
    };
  }, [handle, pdf]);
  const pan = usePan(
    (event) =>
      spaceHeld ||
      !(event.target instanceof Element) ||
      event.target.closest("[data-pdf-text] span") === null
  );
  if (failed) {
    return (
      <ViewerRoot kind="pdf" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="pdf" label={title}>
      {pdf === undefined ? (
        <ViewerLoading label={t`Opening the PDF`} />
      ) : (
        <div {...stylex.props(styles.body)}>
          {thumbs ? (
            <nav
              aria-label={t`Pages`}
              ref={rail}
              {...stylex.props(styles.rail)}
            >
              {Array.from({ length: count }, (_, at) => (
                <PdfThumb
                  key={at + 1}
                  number={at + 1}
                  onGo={goTo}
                  opened={pdf}
                  pageSize={sizes?.[at] ?? first}
                  rail={rail}
                  shown={page === at + 1}
                />
              ))}
            </nav>
          ) : null}
          <ViewerScroller
            grab={spaceHeld}
            grabbing={pan.panning}
            handlers={pan.handlers}
            label={t`Pages of ${title}`}
            ref={scroller}
          >
            <div {...stylex.props(styles.pages, styles.marked)}>
              {Array.from({ length: count }, (_, at) => (
                <PdfPage
                  key={at + 1}
                  number={at + 1}
                  onDrawn={() => {
                    setDrawnCount((before) => before + 1);
                  }}
                  opened={pdf}
                  pageSize={sizes?.[at] ?? first}
                  scale={zoom}
                  scroller={scroller}
                />
              ))}
            </div>
          </ViewerScroller>
          <PageFollower onPage={setPage} scroller={scroller} />
        </div>
      )}
      {findOpen && pdf !== undefined ? (
        <FindPanel
          count={matches.length}
          current={current}
          onClose={() => {
            setFindOpen(false);
            setQuery("");
            setCurrent(0);
          }}
          onMove={(direction) => {
            if (matches.length > 0) {
              showMatch(
                (current + direction + matches.length) % matches.length
              );
            }
          }}
          onQuery={(next) => {
            setQuery(next);
            setCurrent(0);
          }}
          query={query}
        />
      ) : null}
      {pdf === undefined ? null : (
        <ControlBar label={t`PDF controls`}>
          <Button
            aria-label={t`Thumbnails`}
            aria-pressed={thumbs}
            onClick={() => {
              setThumbs(!thumbs);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={PanelLeftIcon} />
          </Button>
          <ControlRule />
          <Button
            aria-label={t`Previous page`}
            disabled={page <= 1}
            onClick={() => {
              goTo(page - 1);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ChevronLeftIcon} />
          </Button>
          <ControlWords>{t`Page ${page} / ${count}`}</ControlWords>
          <Button
            aria-label={t`Next page`}
            disabled={page >= count}
            onClick={() => {
              goTo(page + 1);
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
            aria-label={t`Fit width`}
            aria-pressed={fit === "width"}
            onClick={() => {
              setFit("width");
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ArrowLeftRightIcon} />
          </Button>
          <Button
            aria-label={t`Fit page`}
            aria-pressed={fit === "page"}
            onClick={() => {
              setFit("page");
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ScanIcon} />
          </Button>
          <ControlRule />
          <Button
            aria-label={t`Find in the PDF`}
            aria-pressed={findOpen}
            onClick={() => {
              setFindOpen(!findOpen);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={SearchIcon} />
          </Button>
        </ControlBar>
      )}
    </ViewerRoot>
  );
};
