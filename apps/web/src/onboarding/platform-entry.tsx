import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { speak } from "../voice/voice.ts";
import { entryNow, entryOver, subscribeEntry } from "./entry-store.ts";
import type { Entry } from "./entry-store.ts";

// The way from the setup into the platform: the story's last picture
// becomes the platform (Ruben: "go towards the animated visual and then
// morph that visual into the platform"). The story's words fade, leaving
// its pixel picture; that picture is held, still drifting closer as the
// story's camera did, while the platform's first page is built and painted
// under it. Then the picture comes apart block by block, from the middle
// out along a ragged edge, each block lighting up in mint as it goes, and
// the platform is what was under it all along. One canvas moves, drawn a
// frame at a time; the page is built before anything moves over it. Kept
// by the root, so it lives on while the page under it changes. Under
// reduced motion the page simply changes (entry-store.ts).

/** How long the story's words take to fade before the picture is taken over. */
const WORDS_MS = 420;
/** How long the picture stands, at least, before it comes apart. */
const HOLD_MS = 500;
/** How long the picture takes to come apart. */
const DISSOLVE_MS = 1300;
/** How far ahead of the passing edge a block lights up, as a share of the way. */
const EDGE = 0.07;
/** A block's side, in CSS pixels: a few of the story's own pixels to a block. */
const BLOCK = 12;
/** How much closer the picture drifts while it is held and comes apart. */
const DRIFT = 0.05;
/** How long the platform's page is given to be there and settle before it goes on anyway. */
const PATIENCE_MS = 4000;

const styles = stylex.create({
  // Over everything, and taking every press, while it plays: see-through until the picture is taken over.
  layer: {
    position: "fixed",
    inset: 0,
    zIndex: 2_147_483_000,
    pointerEvents: "auto",
    overflow: "hidden",
    contain: "strict",
  },
  picture: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
  },
});

/** The page is there: its question is on it. */
const landed = (): boolean => document.querySelector("#new-chat") !== null;

const wait = async (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  window.setTimeout(() => {
    resolve(true);
  }, ms);
  await promise;
};

/**
 * Runs `run` once the browser has room to spare, by `timeout` at the
 * latest; where it can't tell (Safari has no idle callback), on the next
 * turn. What it returns stops the wait.
 */
const whenIdle = (run: () => void, timeout: number): (() => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const idle = window.requestIdleCallback(run, { timeout });
    return () => {
      window.cancelIdleCallback(idle);
    };
  }
  const timer = window.setTimeout(run, 0);
  return () => {
    window.clearTimeout(timer);
  };
};

const frame = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<number>();
  requestAnimationFrame(resolve);
  await promise;
};

/**
 * Until the platform's page is there and the browser has room to spare:
 * it is built, laid out and painted under the picture, before anything
 * moves over it. Not longer than PATIENCE_MS.
 */
const settled = async (since: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const look = () => {
    if (landed() || performance.now() - since >= PATIENCE_MS) {
      resolve(true);
      return;
    }
    window.setTimeout(look, 50);
  };
  look();
  await promise;
  const idle = Promise.withResolvers<boolean>();
  const stop = whenIdle(
    () => {
      idle.resolve(true);
    },
    Math.max(PATIENCE_MS - (performance.now() - since), 200)
  );
  try {
    await idle.promise;
  } finally {
    stop();
  }
  await frame();
  await frame();
};

/** Readies the platform's page; failing that, `go` fetches what it needs itself. */
const readyQuietly = async (entry: Entry): Promise<void> => {
  try {
    await entry.ready?.();
  } catch {
    // Fetched again as the page opens.
  }
};

/** Changes the page under the picture, once it is ready; failing that, whatever page is there is shown. */
const goQuietly = async (
  entry: Entry,
  readying: Promise<void>
): Promise<void> => {
  await readying;
  try {
    await entry.go();
  } catch {
    // Nothing else to show.
  }
};

const easeInOut = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/**
 * When each block of a `columns` by `rows` grid goes, 0 to 1: from the
 * middle out, along a ragged edge, so it reads as the picture opening up,
 * not as a wipe.
 */
const turnsOf = (columns: number, rows: number): Float32Array => {
  const turns = new Float32Array(columns * rows);
  const most = Math.hypot(columns / 2, rows / 2);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const out = Math.hypot(x + 0.5 - columns / 2, y + 0.5 - rows / 2) / most;
      turns[y * columns + x] = Math.min(1, out * 0.72 + Math.random() * 0.28);
    }
  }
  return turns;
};

/** The story's picture as it stands now, at `width` by `height`, its pixels kept square; the night without one. */
const takePicture = (width: number, height: number): HTMLCanvasElement => {
  const still = document.createElement("canvas");
  still.width = width;
  still.height = height;
  const context = still.getContext("2d");
  if (context === null) {
    return still;
  }
  context.imageSmoothingEnabled = false;
  const story = document.querySelector<HTMLCanvasElement>(
    "[data-story-picture]"
  );
  if (story === null) {
    context.fillStyle =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--damsko-brand-night")
        .trim() || "black";
    context.fillRect(0, 0, width, height);
  } else {
    context.drawImage(story, 0, 0, width, height);
    // Copied now, not when the canvas is next drawn: the browser may put the copy off, and by
    // then the story, and its picture, are gone from the page.
    context.getImageData(0, 0, 1, 1);
  }
  return still;
};

/**
 * Plays it: the words fade, the picture is held while the page is built, and the picture opens
 * onto the page. Its layer is its own, made here and taken away at the end, so nothing the page
 * draws anew meanwhile (the route, the language's catalog) touches it.
 */
const play = async (entry: Entry, onDone: () => void): Promise<void> => {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.className = stylex.props(styles.layer).className ?? "";
  const canvas = document.createElement("canvas");
  canvas.className = stylex.props(styles.picture).className ?? "";
  layer.append(canvas);
  document.body.append(layer);
  const done = () => {
    layer.remove();
    onDone();
  };
  const context = canvas.getContext("2d");
  // While the words fade and the picture stands, the page's data and code are fetched.
  const readying = readyQuietly(entry);
  await wait(WORDS_MS);
  if (context === null) {
    await goQuietly(entry, readying);
    done();
    return;
  }
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(window.innerWidth * ratio);
  const height = Math.round(window.innerHeight * ratio);
  canvas.width = width;
  canvas.height = height;
  const still = takePicture(width, height);
  const mint =
    getComputedStyle(document.documentElement)
      .getPropertyValue("--damsko-brand-mint")
      .trim() || "white";
  const block = BLOCK * ratio;
  const columns = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const turns = turnsOf(columns, rows);
  const startedAt = performance.now();
  let openedAt: number | null = null;
  let running = true;
  /** Draws the picture, a little closer by now, open as far as it has come. */
  const draw = (now: number) => {
    const t =
      openedAt === null
        ? 0
        : easeInOut(Math.min(1, (now - openedAt) / DISSOLVE_MS));
    // Closer the whole time it is on the screen, as the story's camera was.
    const zoom =
      1 + DRIFT * Math.min(1, (now - startedAt) / (HOLD_MS + DISSOLVE_MS * 2));
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, width, height);
    context.save();
    context.translate(width / 2, height / 2);
    context.scale(zoom, zoom);
    context.translate(-width / 2, -height / 2);
    context.drawImage(still, 0, 0);
    context.restore();
    if (t <= 0) {
      return;
    }
    // Blocks gone show the page; blocks about to go light up in mint, brightest at the edge.
    context.fillStyle = mint;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const left = (turns[y * columns + x] ?? 1) - t * (1 + EDGE);
        if (left <= 0) {
          context.clearRect(x * block, y * block, block, block);
        } else if (left < EDGE) {
          context.globalAlpha = 1 - left / EDGE;
          context.fillRect(x * block, y * block, block, block);
          context.globalAlpha = 1;
        }
      }
    }
  };
  const loop = (now: number) => {
    if (!running) {
      return;
    }
    draw(now);
    requestAnimationFrame(loop);
  };
  draw(performance.now());
  requestAnimationFrame(loop);
  // Only now does the page change under the picture: building it is the heaviest moment.
  const since = performance.now();
  await Promise.all([goQuietly(entry, readying), wait(HOLD_MS)]);
  await settled(since);
  openedAt = performance.now();
  await wait(DISSOLVE_MS + 40);
  running = false;
  done();
};

/** The entries played: each once, however often what holds it is drawn anew. */
const played = new WeakSet<Entry>();

const Playing = ({ entry }: { entry: Entry }) => {
  const { t } = useLingui();
  const line = useRef(t`Let’s start exploring Grasp.`);
  useEffect(() => {
    if (played.has(entry)) {
      return;
    }
    played.add(entry);
    speak(line.current);
    void play(entry, entryOver);
  }, [entry]);
  return null;
};

/** Kept by the root: plays the way in when the setup asks for it. */
export const PlatformEntry = () => {
  const entry = useSyncExternalStore(subscribeEntry, entryNow, () => null);
  return entry === null ? null : <Playing entry={entry} />;
};
