import { useMessageScroller } from "@grasp-os/ui/components/message-scroller";
import { useEffect, useLayoutEffect, useRef } from "react";

// Where the person was reading in each chat, kept for the tab, as T3 Code
// keeps it: gone to another chat or page and back, they find the same row
// at the same height, not the chat's end. A chat left at its end opens at
// its end, with what came since. One with something unread opens as ever,
// at its New line (unread.ts): that is what they come for.

/** A row of the thread, and how far its top stood under the view's (over it, below zero). */
interface Place {
  row: string;
  under: number;
}

/** The chats a tab keeps a place in, the last ones read. */
const placesKept = 100;

const places = new Map<string, Place>();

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
  ...log.querySelectorAll<HTMLElement>("[data-message-id]:not([data-aside])"),
];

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
 * Keeps where the person reads in chat `chatId`, shown in the log
 * `logId`, and goes back there as the chat opens, its rows there
 * (`loaded`) and nothing of it unread (`read`, and no New line): before
 * the page is painted, so the end never shows first. Inside the thread's
 * MessageScrollerProvider.
 */
export const KeepReadingPlace = ({
  chatId,
  logId,
  loaded,
  read: allRead,
  line,
}: {
  chatId: string;
  logId: string;
  loaded: boolean;
  read: boolean | undefined;
  /** The answer the New line goes over, if there is one. */
  line: number | undefined;
}): null => {
  const opens = loaded && allRead === true && line === undefined;
  const { scrollToMessage } = useMessageScroller();
  // Once it stands where it opens, it is where the person has it.
  const opened = useRef(false);
  const scrollTo = useRef(scrollToMessage);
  useLayoutEffect(() => {
    scrollTo.current = scrollToMessage;
  });
  useLayoutEffect(() => {
    const log = document.querySelector<HTMLElement>(`#${CSS.escape(logId)}`);
    const none = () => {
      // Nothing to go back to.
    };
    if (!opens || opened.current || log === null) {
      return none;
    }
    const place = places.get(chatId);
    const row = rowsIn(log).find(
      ({ dataset }) => dataset.messageId === place?.row
    );
    if (place === undefined || row === undefined) {
      opened.current = true;
      return none;
    }
    // Laid out at its own height now, not a skipped row's stand-in, so a
    // place far down a long answer is there to go to.
    row.style.contentVisibility = "visible";
    const go = () => {
      scrollTo.current(place.row, { scrollMargin: place.under });
    };
    // The log stands at its end as it opens, now and in the frame after:
    // this comes once its rows are laid out, past that and before the
    // frame is painted. Once more a frame later, the rows round it drawn.
    let frame = 0;
    const laidOut = new ResizeObserver(() => {
      go();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        laidOut.disconnect();
        go();
        row.style.contentVisibility = "";
        opened.current = true;
      });
    });
    laidOut.observe(row);
    return () => {
      cancelAnimationFrame(frame);
      laidOut.disconnect();
      row.style.contentVisibility = "";
    };
  }, [chatId, logId, opens]);
  useEffect(() => {
    const log = document.querySelector<HTMLElement>(`#${CSS.escape(logId)}`);
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (log !== null && opened.current) {
          keepPlace(chatId, placeIn(log));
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
