import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import type { PanelPlacement } from "../frame/panels/float-window.tsx";
import type { PanelPosition } from "../frame/panels/floating.ts";

// How Grasp's one chat is laid out beside a page (global-chat.tsx), as
// the frame's panels take it (frame/panels): open or closed, docked
// beside the page or floating over it, where the person last moved the
// window and how tall they made it, as wide as they made it (docked and
// floating share it), and whether it covers the page, full screen. A chat
// as a whole page is its own page (chat-page.tsx), not a layout. Kept in
// this browser (local storage), so a reload or a new tab finds it the same.

/** Where the chat stands beside a page: docked, or floating over it. */
export type ChatPlacement = PanelPlacement;

interface ChatLayout {
  open: boolean;
  placement: ChatPlacement;
  /** Where the floating chat was moved, once it was (the panels' `position`). */
  position: PanelPosition | null;
  /** How tall the floating chat was made, once it was. */
  height: number | null;
  /** How wide the chat is, in pixels. */
  width: number;
  /** Whether it covers the page, full screen. */
  expanded: boolean;
}

/** How wide the docked chat is at first, and at least and most, in pixels. */
export const chatWidth = { initial: 416, min: 340, max: 720 } as const;

const storageKey = "grasp.chat.layout";

const initialLayout: ChatLayout = {
  open: false,
  placement: "docked",
  position: null,
  height: null,
  width: chatWidth.initial,
  expanded: false,
};

/** A place the chat is kept in: docked or floating. */
const isKeptPlacement = (value: unknown): value is ChatPlacement =>
  value === "docked" || value === "floating";

const isPosition = (value: unknown): value is PanelPosition =>
  typeof value === "object" &&
  value !== null &&
  "x" in value &&
  "y" in value &&
  typeof value.x === "number" &&
  typeof value.y === "number";

const read = (): ChatLayout => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (typeof raw !== "object" || raw === null) {
      return initialLayout;
    }
    const kept = (field: keyof ChatLayout): unknown => Reflect.get(raw, field);
    const placement = kept("placement");
    const position = kept("position");
    const height = kept("height");
    const width = kept("width");
    return {
      open: kept("open") === true,
      placement: isKeptPlacement(placement) ? placement : "docked",
      position: isPosition(position) ? position : null,
      height: typeof height === "number" ? height : null,
      width:
        typeof width === "number"
          ? Math.min(chatWidth.max, Math.max(chatWidth.min, width))
          : chatWidth.initial,
      expanded: kept("expanded") === true,
    };
  } catch {
    // A private window may refuse storage, or what was kept is unreadable.
    return initialLayout;
  }
};

let layout: ChatLayout | undefined;

const current = (): ChatLayout => {
  layout ??= read();
  return layout;
};

const listeners = new Set<() => void>();

const tell = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const update = (changes: Partial<ChatLayout>): void => {
  layout = { ...current(), ...changes };
  try {
    localStorage.setItem(storageKey, JSON.stringify(layout));
  } catch {
    // See `read`: it lasts until the page reloads.
  }
  tell();
};

/**
 * Whether the chat is going full screen or back in its own view
 * transition now (`expandChat`): never kept, as nothing of it outlasts
 * the move.
 */
let morphing = false;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Where the chat was last put, outside React (an opener's choice). */
export const chatPlacement = (): ChatPlacement => current().placement;

/** The chat's layout now. */
export const useChatLayout = (): ChatLayout =>
  useSyncExternalStore(subscribe, current);

/**
 * Whether the chat's move in or out of full screen is drawn by its own
 * view transition now: the panels then take their new place at once
 * (frame/panels `morph`), and the transition draws the way there.
 */
export const useChatMorphing = (): boolean =>
  useSyncExternalStore(subscribe, () => morphing);

/** Opens the chat `placement`, or where it last was; moves it, when open. */
export const openChat = (placement?: ChatPlacement): void => {
  update({ open: true, placement: placement ?? current().placement });
};

/** Closes the chat; closing from full screen resets width back to normal. */
export const closeChat = (): void => {
  update({
    open: false,
    expanded: false,
    ...(current().expanded ? { width: chatWidth.initial } : {}),
  });
};

/**
 * Open beside a studio on entry, leaving later choices to the person.
 * Read the layout at mount, after the preceding page has given it back.
 * The creation page can otherwise close the new draft's dock on the way out.
 */
export const useStudioChat = (openOnEntry: boolean): void => {
  const initial = useRef(openOnEntry);
  useEffect(() => {
    if (!initial.current || current().open) {
      return nothing;
    }
    openChat();
    return closeChat;
  }, []);
};

/** Narrower than this, a chat docked beside a workflow's canvas leaves no room to see a step and its next. */
export const crowdedQuery = "(max-width: 1199px)";

/**
 * Starts a workflow's page on what it is about where the chat would cover
 * or crowd it (`narrow`), however the chat was left elsewhere: on entry, and
 * as the window narrows. The person opens it from the bar, and it stays.
 * `keep` is a chat the page was opened for.
 */
export const useCanvasFirst = (narrow: boolean, keep: boolean): void => {
  const clear = useEffectEvent(() => {
    if (!keep && current().open) {
      closeChat();
    }
  });
  useEffect(() => {
    if (narrow) {
      clear();
    }
  }, [narrow]);
};

/** Closes a full-screen chat overlay when the person navigates to a page. */
export const leaveExpandedChat = (): void => {
  if (current().expanded) {
    closeChat();
  }
};

/** Keeps where the person moved the floating chat. */
export const moveChat = (position: PanelPosition): void => {
  update({ position });
};

/** Keeps how wide the person made the chat. */
export const resizeChat = (width: number): void => {
  update({ width });
};

/** Keeps how tall the person made the floating chat. */
export const heightenChat = (height: number): void => {
  update({ height });
};

/**
 * Whether this browser draws the chat's move as one view transition of
 * its own type (styles.css `chat-expand`), and motion is wanted: under
 * reduced motion, or in a browser without them, the panels move as they
 * always do, at once where motion is reduced.
 */
const morphs = (): boolean =>
  "startViewTransition" in document &&
  globalThis.CSS?.supports?.("selector(:active-view-transition-type(a))") &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Moves the chat in or out of full screen inside its own view transition. */
const morph = async (expanded: boolean, resetWidth: boolean): Promise<void> => {
  const changes: Partial<ChatLayout> = {
    expanded,
    ...(expanded && resetWidth ? { width: chatWidth.initial } : {}),
  };
  const transition = document.startViewTransition({
    // The new place is drawn at once, inside the transition's update, so
    // it is what the transition moves to.
    update: () => {
      morphing = true;
      flushSync(() => {
        update(changes);
      });
    },
    // Growing, the box shows only its new self, cut round to its width at
    // each moment (styles.css `chat-grow`), never two boxes at once.
    types: expanded ? ["chat-expand", "chat-grow"] : ["chat-expand"],
  });
  try {
    await transition.finished;
  } catch {
    // Skipped (another transition began): the chat stands in its new place all the same.
  } finally {
    morphing = false;
    tell();
  }
};

/**
 * Takes the chat full screen, or back to where it was: as one gesture,
 * the chat's card growing over the page or back beside it and its box
 * gliding between the two places (styles.css `chat-expand`), all in the
 * interface's time.
 */
export const expandChat = (
  expanded: boolean,
  options?: { resetWidth?: boolean }
): void => {
  const resetWidth = options?.resetWidth === true;
  const changes: Partial<ChatLayout> = {
    expanded,
    ...(expanded && resetWidth ? { width: chatWidth.initial } : {}),
  };
  if (expanded === current().expanded || !morphs()) {
    update(changes);
    return;
  }
  void morph(expanded, resetWidth);
};

/** Forgets the layout, as for someone else signing in on this browser. */
export const resetChatLayout = (): void => {
  update(initialLayout);
};
