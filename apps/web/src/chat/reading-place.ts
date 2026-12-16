import { useMessageScroller } from "@grasp-os/ui/components/message-scroller";
import { useEffect, useLayoutEffect, useRef } from "react";

// Where the person was reading in each chat, kept for the tab, as T3 Code
// keeps it: gone to another chat or page and back, they find the same row
// at the same height, not the chat's end. A chat left at its end opens at
// its end. An unread answer opens at its turn instead.

/** A row of the thread, and how far its top stood under the view's (over it, below zero). */
interface Place {
  row: string;
  under: number;
}

/** The chats a tab keeps a place in, the last ones read. */
const placesKept = 100;

const places = new Map<string, Place>();

/** A cached thread uses the ordinary opening, including its saved place. */
export const openingPosition = (openedUnread: boolean | undefined) =>
  openedUnread === true ? "last-anchor" : "end";

const keepPlace = (chatId: string, place: Place | undefined): void => {
  places.delete(chatId);
  if (place === undefined) {
    return;
  }
  places.set(chatId, place);
  const [oldest] = places.keys();
  if (places.size > placesKept && oldest !== undefined) {
    places.delete(oldest);
  }
};

const rowsIn = (log: HTMLElement): HTMLElement[] => [
  ...log.querySelectorAll<HTMLElement>("[data-message-id]"),
];

const lastAnchor = (rows: readonly HTMLElement[]) =>
  rows.findLast(({ dataset }) => dataset.scrollAnchor === "true");

/** The first row in view, where the log is away from its end; none at its end. */
const placeIn = (log: HTMLElement): Place | undefined => {
  if (log.dataset.scrollable?.includes("end") !== true) {
    return undefined;
  }
  const { top } = log.getBoundingClientRect();
  for (const row of rowsIn(log)) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top && row.dataset.messageId !== undefined) {
      return { row: row.dataset.messageId, under: box.top - top };
    }
  }
  return undefined;
};

/**
 * Restore the saved row before paint, unless an unread turn takes
 * precedence. Runs inside the thread's MessageScrollerProvider.
 */
export const KeepReadingPlace = ({
  chatId,
  logId,
  openedUnread,
}: {
  chatId: string;
  logId: string;
  openedUnread: boolean | undefined;
}): null => {
  const { scrollToMessage } = useMessageScroller();
  // Once it stands where it opens, it is where the person has it.
  const stage = useRef<"waiting" | "placing" | "open">("placing");
  const scrollTo = useRef(scrollToMessage);
  useLayoutEffect(() => {
    scrollTo.current = scrollToMessage;
  });
  useLayoutEffect(() => {
    const log = document.querySelector<HTMLElement>(`#${CSS.escape(logId)}`);
    const none = () => {
      // Nothing to go back to.
    };
    if (stage.current === "open" || log === null) {
      return none;
    }
    const unread = openedUnread === true;
    if (unread) {
      places.delete(chatId);
    }
    const rows = rowsIn(log);
    const saved = places.get(chatId);
    const row = unread
      ? lastAnchor(rows)
      : rows.find(({ dataset }) => dataset.messageId === saved?.row);
    const id = row?.dataset.messageId;
    if (row === undefined || id === undefined) {
      // A partial snapshot may not have reached the saved row. If the
      // person scrolls first, carry their new place into the final frame.
      stage.current = openedUnread === undefined ? "waiting" : "open";
      return none;
    }
    stage.current = "placing";
    // A skipped answer initially looks short enough to fit. Measure the
    // whole unread turn, or just the saved row when restoring a place.
    const measured = unread ? rows.slice(rows.indexOf(row)) : [row];
    const visibility = (value: string) => {
      for (const item of measured) {
        item.style.contentVisibility = value;
      }
    };
    visibility("visible");
    const margin =
      saved?.under ??
      Number(getComputedStyle(log).scrollPaddingTop.replace("px", ""));
    let placedAt: number | undefined;
    const go = () => {
      if (unread) {
        if (
          stage.current === "open" &&
          (placedAt !== log.scrollTop || lastAnchor(rowsIn(log)) !== row)
        ) {
          return false;
        }
        const top =
          row.getBoundingClientRect().top -
          log.getBoundingClientRect().top +
          log.scrollTop;
        if (log.scrollHeight - top <= log.clientHeight) {
          return false;
        }
      }
      scrollTo.current(id, { scrollMargin: margin });
      placedAt = log.scrollTop;
      return true;
    };
    // Place it again once surrounding rows have their real heights. On a
    // cold open Markdown can replace plain text above the unread turn
    // later still. Hold the question only until the reader scrolls.
    let frame = 0;
    const laidOut = new ResizeObserver(() => {
      if (stage.current === "open") {
        if (!go()) {
          laidOut.disconnect();
        }
        return;
      }
      go();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!go() || !unread) {
          laidOut.disconnect();
        }
        visibility("");
        stage.current = "open";
      });
    });
    laidOut.observe(unread ? (row.parentElement ?? row) : row);
    return () => {
      cancelAnimationFrame(frame);
      laidOut.disconnect();
      visibility("");
    };
  }, [chatId, logId, openedUnread]);
  useEffect(() => {
    const log = document.querySelector<HTMLElement>(`#${CSS.escape(logId)}`);
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (log === null || stage.current === "placing") {
          return;
        }
        const place = placeIn(log);
        // The scroller opens at the end on its own. Don't let that erase
        // a saved row that hasn't arrived yet.
        if (stage.current === "open" || place !== undefined) {
          keepPlace(chatId, place);
        }
      });
    };
    log?.addEventListener("scroll", read, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      log?.removeEventListener("scroll", read);
    };
  }, [chatId, logId]);
  return null;
};
