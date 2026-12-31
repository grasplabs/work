import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { sourceOf } from "@ui-sdk/core";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { corners } from "../corners.stylex.ts";
import type { canvasBehaviour, CardPlace } from "./canvas-behaviour.ts";
import { END_ID, START_ID } from "./canvas-layout.ts";
import type { Box, CanvasLayout } from "./canvas-layout.ts";
import { ROOM_ABOVE } from "./canvas-tools.tsx";
import { place } from "./canvas.styles.ts";

// Where an open step's panel stands: under its block where that hides
// nothing, else beside its card, and under it where the frame is narrow. And
// where a window that a tool on the canvas opens stands: under the whole
// drawing (`useUnderFlow`).

/** An open step's panel: how wide it is, its gap to the card (clear of a `+` on the block's edge), and the least room round it. */
const PANEL_W = 360;
const PANEL_GAP = 24;
const PANEL_ROOM = 12;
/** What a panel never covers: what floats over the canvas's top, and the bar at its foot. */
const PANEL_TOP = 64;
const PANEL_FOOT = 72;
/** The least height worth standing it in under its block, and the most it takes. */
const PANEL_LEAST = 320;
const PANEL_MOST = 640;
/** Where it stands under its card: how wide, if the frame is, and how much of the canvas's height it takes at most. */
const PANEL_UNDER_W = 400;
const PANEL_UNDER_SHARE = 0.55;

/** The least width for placing a tool's window under the flow. */
const BESIDE_W = 580;

const styles = stylex.create({
  // An open step's panel, beside its card: as tall as what it holds, which
  // scrolls once the canvas has no more room.
  stepPanel: {
    position: "absolute",
    zIndex: 20,
    width: PANEL_W,
    maxWidth: `calc(100% - 2 * ${space["3"]})`,
    maxHeight: `min(40rem, calc(100% - ${String(PANEL_TOP + PANEL_FOOT)}px))`,
    display: "flex",
    flexDirection: "column",
    borderRadius: corners.panel,
    userSelect: "text",
    // Its ring, for the panel in it that takes focus as it opens (`panelIn`).
    outline: {
      default: "none",
      ":has(> :focus-visible)": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  // Under its card, across the canvas, where the two have no room beside each other.
  stepSheet: {
    width: PANEL_UNDER_W,
    // `PANEL_UNDER_SHARE`.
    maxHeight: `min(55%, calc(100% - ${String(PANEL_TOP + PANEL_FOOT)}px))`,
  },
});

/** A placed box as the canvas behaviour's rect. */
export const boxOf = ({ x, y, width, height }: Box) => ({
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});

/**
 * The rects the arrow keys move between: what starts it, each step, one that
 * branches with its ways (a choice without its paths, each its own), its End.
 */
export const rectsOf = (layout: CanvasLayout, start: boolean, end: boolean) =>
  new Map([
    ...(start ? [[START_ID, boxOf(layout.start)] as const] : []),
    ...layout.cards.map(({ task, ...box }) => [task.id, boxOf(box)] as const),
    ...layout.groups.map(({ step, ...box }) => {
      const first = layout.branches.find(
        ({ step: holder, rule }) => holder === step && rule !== null
      );
      return [
        step,
        { ...boxOf(box), ...(first === undefined ? {} : { bottom: first.y }) },
      ] as const;
    }),
    ...layout.rules.map((rule) => [rule.key, boxOf(rule)] as const),
    ...(end && layout.end !== undefined
      ? [[END_ID, boxOf(layout.end)] as const]
      : []),
  ]);

/** Whether the frame has no room for a panel beside `card`, wherever that stands. */
const tooNarrow = ({ left, right, frame }: CardPlace): boolean =>
  frame.width < right - left + PANEL_W + PANEL_GAP + 2 * PANEL_ROOM;

/** The open panel in `box`, to take focus itself: said by its name, its first control the next Tab. */
export const panelIn = (box: HTMLElement | null): HTMLElement | null => {
  const panel = box?.firstElementChild;
  if (!(panel instanceof HTMLElement)) {
    return null;
  }
  panel.tabIndex = -1;
  return panel;
};

/** The lowest that anything drawn reaches between `left` and `right`: a block, a card of its own or a line. */
const footBetween = (
  { start, end, stages, loops, lines }: CanvasLayout,
  left: number,
  right: number
): number => {
  // A line only runs level, up or down between the ends of its stretches.
  const stretches = lines.flatMap(({ d }) => {
    const ends = [
      ...d.matchAll(/(?<x>-?[\d.]+) (?<y>-?[\d.]+)(?= [A-Z]|$)/gu),
    ].map(({ groups }) => ({ x: Number(groups?.x), y: Number(groups?.y) }));
    return ends.slice(1).map((to, index) => {
      const from = ends[index] ?? to;
      return { left: from.x, right: to.x, bottom: Math.max(from.y, to.y) };
    });
  });
  return Math.max(
    ...[
      ...[start, ...(end === undefined ? [] : [end]), ...stages, ...loops].map(
        boxOf
      ),
      ...stretches,
    ]
      .filter((each) => each.left < right && each.right > left)
      .map(({ bottom }) => bottom)
  );
};

/**
 * Where the panel of step `id` stands under its block, clear of all that is
 * drawn there, with its card at `card` in the frame and `at` on the drawing;
 * and how tall it can be with its whole block still in view over it, which
 * is the same wherever the view stands.
 */
const belowBlock = (
  layout: CanvasLayout,
  id: string,
  at: ReturnType<typeof boxOf>,
  card: CardPlace
): { x: number; y: number; room: number } => {
  const { width, height } = card.frame;
  const wide = card.right - card.left;
  const zoom = wide / (at.right - at.left);
  // In the middle under its card, which the view brings whole into the frame.
  const left = Math.max(
    PANEL_ROOM,
    Math.min(width - PANEL_ROOM - wide, card.left)
  );
  const x = Math.max(
    PANEL_ROOM,
    Math.min(width - PANEL_ROOM - PANEL_W, left + (wide - PANEL_W) / 2)
  );
  const from = at.left + (x - left) / zoom;
  const foot = footBetween(layout, from, from + PANEL_W / zoom);
  const on = (
    layout.rules.find(({ key }) => key === id) ??
    layout.cards.find(({ task }) => task.id === id)
  )?.stage;
  const top = layout.stages.find((stage) => stage.id === on)?.y ?? at.top;
  return {
    x,
    y: card.top + (foot - at.top) * zoom + PANEL_GAP,
    room: height - ROOM_ABOVE - (foot - top) * zoom - PANEL_GAP - PANEL_FOOT,
  };
};

/** How far down past `at`, a choice's own card or a path's row on it, the rest of the choice goes on; nothing for any other step. */
const pathsBelow = (
  { branches, groups, rules }: CanvasLayout,
  id: string,
  at: ReturnType<typeof boxOf>
): number => {
  const row = rules.find(({ key }) => key === id);
  const holder =
    row === undefined
      ? id
      : branches.find(({ rule }) => rule === row.task)?.step;
  const group = groups.find(({ step }) => step === holder);
  return group === undefined
    ? 0
    : Math.max(0, group.y + group.height - at.bottom);
};

/** How tall `panel` is with all it holds, not as where the last one stood let it be. */
const wholeHeight = (panel: HTMLElement): number => {
  panel.style.maxHeight = "none";
  const { offsetHeight } = panel;
  panel.style.maxHeight = "";
  return offsetHeight;
};

/** Where an open step's panel stands: beside its card, across a narrow frame under it (`under`), or under its block, as tall as `most`. */
interface PanelPlace {
  under: boolean;
  x: number;
  y: number;
  most?: number;
}

/** An open step's panel where it stands. */
export const panelLook = ({ under, x, y, most }: PanelPlace) => [
  styles.stepPanel,
  under && styles.stepSheet,
  place.at(x, y),
  most !== undefined && place.most(most),
];

/**
 * Keeps the open step's panel (`panel`) by its card in the frame
 * (`canvas`), at the page's own size whatever the zoom: under its block
 * where there is room for it below all that is drawn there, so it hides
 * nothing; else beside its card, at its end or its start; or under its card
 * across a frame too narrow for the two. Which, and the view making room for
 * it, is settled once, as it opens; then the panel follows its card. Under
 * its block it grows down from where it stands, then scrolls: what opens in
 * it never moves it.
 */
export const usePanelPlace = (
  handle: PrimitiveHandle<typeof canvasBehaviour>,
  chosen: string | null,
  layout: CanvasLayout,
  rects: ReturnType<typeof rectsOf>,
  canvas: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLDivElement | null>
): PanelPlace => {
  const [placed, setPlaced] = useState<PanelPlace>({
    under: false,
    x: PANEL_ROOM,
    y: PANEL_TOP,
  });
  // The step the view last made room for, and whether under its block: once
  // each time one opens, so saving a change to it moves nothing.
  const madeFor = useRef<{ id: string; below: boolean } | null>(null);
  // Where it stands on the drawing: another place as steps come and go.
  const at = chosen === null ? undefined : rects.get(chosen);
  useLayoutEffect(() => {
    if (chosen === null) {
      madeFor.current = null;
    }
    const frame = canvas.current;
    const editor = panel.current;
    if (
      frame === null ||
      editor === null ||
      chosen === null ||
      at === undefined
    ) {
      return nothing;
    }
    const { api } = handle;
    // Under a choice or a path of it, clear of all its paths.
    const rest = pathsBelow(layout, chosen, at);
    const restIn = ({ left, right }: CardPlace) =>
      (rest * (right - left)) / (at.right - at.left);
    const position = () => {
      const card = api.placeOf(chosen);
      if (card === undefined) {
        return;
      }
      const { width, height } = card.frame;
      const { offsetHeight } = editor;
      const under = tooNarrow(card);
      if (!under && madeFor.current?.below === true) {
        const { x, y } = belowBlock(layout, chosen, at, card);
        const top = Math.max(
          PANEL_TOP,
          Math.min(y, height - PANEL_FOOT - PANEL_LEAST)
        );
        const most = Math.min(PANEL_MOST, height - PANEL_FOOT - top);
        setPlaced((now) =>
          now.x === x && now.y === top && now.most === most
            ? now
            : { under, x, y: top, most }
        );
        return;
      }
      const wide = under ? PANEL_UNDER_W : PANEL_W;
      const end = card.right + PANEL_GAP;
      const start = card.left - PANEL_GAP - PANEL_W;
      const most = width - wide - PANEL_ROOM;
      // To the pixel: the view was moved for it to just fit.
      const beside = end > most + 1 && start >= PANEL_ROOM ? start : end;
      const middle = (card.left + card.right - wide) / 2;
      const next: PanelPlace = {
        under,
        x: Math.max(PANEL_ROOM, Math.min(most, under ? middle : beside)),
        y: Math.max(
          PANEL_TOP,
          Math.min(
            height - offsetHeight - PANEL_FOOT,
            under ? card.bottom + restIn(card) + PANEL_ROOM : card.top
          )
        ),
      };
      setPlaced((now) =>
        now.under === next.under &&
        now.x === next.x &&
        now.y === next.y &&
        now.most === undefined
          ? now
          : next
      );
    };
    const opens = madeFor.current?.id !== chosen;
    if (opens) {
      api.makeReadable(chosen);
    }
    const card = api.placeOf(chosen);
    if (card !== undefined && opens) {
      const narrow = tooNarrow(card);
      const { y, room } = belowBlock(layout, chosen, at, card);
      const below = !narrow && room >= PANEL_LEAST;
      madeFor.current = { id: chosen, below };
      // Opened with a key: on into it. Escape gives focus back to its card.
      if (sourceOf() === "keyboard") {
        panelIn(editor)?.focus({ preventScroll: true });
      }
      const tall = wholeHeight(editor);
      if (below) {
        const height = Math.min(room, PANEL_MOST, Math.max(tall, PANEL_LEAST));
        api.makeRoom(chosen, {
          width: 0,
          height: y - card.bottom + height + PANEL_FOOT,
        });
      } else {
        api.makeRoom(
          chosen,
          narrow
            ? {
                width: 0,
                height:
                  Math.min(tall, card.frame.height * PANEL_UNDER_SHARE) +
                  restIn(card) +
                  PANEL_ROOM +
                  PANEL_FOOT,
              }
            : { width: PANEL_W + PANEL_GAP + PANEL_ROOM, height: 0 }
        );
      }
    }
    position();
    // As the frame's or the panel's own size changes, and as the view moves.
    const sizes = new ResizeObserver(position);
    sizes.observe(frame);
    sizes.observe(editor);
    const moves = new MutationObserver(position);
    const world = frame.querySelector('[data-slot="workflow-canvas-world"]');
    if (world !== null) {
      moves.observe(world, { attributes: true, attributeFilter: ["style"] });
    }
    return () => {
      moves.disconnect();
      sizes.disconnect();
    };
  }, [at, canvas, chosen, handle, layout, panel]);
  return placed;
};

/** The canvas a tool stands on, for a window the tool opens (`useUnderFlow`). */
export const CanvasContext = createContext<{
  api: PrimitiveHandle<typeof canvasBehaviour>["api"];
  box: RefObject<HTMLElement | null>;
  layout: CanvasLayout;
} | null>(null);

/**
 * Where a window that a tool on the canvas (`button`) opens stands under the
 * whole drawing, and how tall it may be there, so the two show together: the
 * view makes room for it once, as it opens. Undefined where there is no such
 * room, or on a phone: it then stands at its button. `tall` is how tall it is
 * with all it holds, where that is to show whole: undefined until that is
 * known, when nothing moves yet, and 0 where it may scroll.
 */
export const useUnderFlow = (
  button: RefObject<HTMLElement | null>,
  open: boolean,
  tall: number | undefined
): { x: number; y: number; most: number } | undefined => {
  const canvas = use(CanvasContext);
  // Kept as it closes, so it leaves from where it stood.
  const [placed, setPlaced] = useState<{
    x: number;
    y: number;
    most: number;
  }>();
  useLayoutEffect(() => {
    const frame = canvas?.box.current ?? null;
    if (!open || tall === undefined || canvas === null || frame === null) {
      return nothing;
    }
    const stand = () => {
      const { top, width, height } = frame.getBoundingClientRect();
      const clear = PANEL_FOOT + PANEL_ROOM;
      const tallest = Math.max(PANEL_MOST, tall);
      const foot =
        width < BESIDE_W
          ? undefined
          : canvas.api.makeRoomUnder({
              least: Math.max(PANEL_LEAST, tall),
              most: tallest,
              clear,
            });
      const x = button.current?.getBoundingClientRect().left;
      if (foot === undefined || x === undefined) {
        setPlaced(undefined);
        return;
      }
      const y = top + foot;
      const most = Math.min(tallest, height - clear - foot);
      setPlaced((now) =>
        now?.x === x && now.y === y && now.most === most ? now : { x, y, most }
      );
    };
    stand();
    // As the frame changes its size, and once it first has one.
    const sizes = new ResizeObserver(stand);
    sizes.observe(frame);
    return () => {
      sizes.disconnect();
    };
  }, [button, canvas, open, tall]);
  return placed;
};
