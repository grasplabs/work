// The beat of an answer being written: its words one after another, evenly, however unevenly they
// arrive.
"use client";

import { useEffect, useRef, useState } from "react";

import { nothing, useReducedMotion } from "./utils";

/**
 * Scripts written without spaces (Chinese, Japanese, Korean, and their punctuation), as a regular
 * expression's class: each character is a word, as Streamdown animates them.
 */
export const UNSPACED = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}　-〿＀-￯`;

/** One word starts this long after the one before: quick to read along with, and even. */
const BEAT = 40;
/** When more waits than the beat lets out, the words come quicker: all that waits within about this. */
const CATCH_UP = 600;
/** A word this long overdue is late: mostly nothing came for a while, or the tab was away. */
const LATE = 3 * BEAT;
/**
 * Where two drawings in a row take this long, the device is slow: a word at a time would keep it
 * drawing without a pause, each word further behind what has come.
 */
const SLOW = 1.5 * BEAT;
/** How long the word at the end, which may still grow, waits once nothing more comes: a stall shows it. */
const STALL = 250;
/** How long a word takes to come into focus (Markdown's word): until then the answer is still written. */
const FADE = 300;
/** More words than this when an answer is first drawn were written before (a chat opened part way): they show at once. */
const NEWS = 24;

// What one beat lets out: a word and the space after it, with the marks before it that say nothing
// on their own (a list's bullet, a heading's signs, a table's bars). A table's head goes at once,
// with its row of dashes: Markdown draws neither before both are there.
const BEATS = new RegExp(
  String.raw`(?:(?<!.)[ \t]*\|.*\n[ \t]*\|[ \t:|\-]+\n)|(?:[^\s\p{L}\p{N}]+\s+)*(?:[${UNSPACED}]|[^\s${UNSPACED}]+)\s*`,
  "gu"
);
const GROWS = new RegExp(String.raw`[^\s${UNSPACED}]$`, "u");

/** Where each beat of `text` after `from` ends; not the word at its end while that may `grow`. */
const beatsOf = (text: string, from: number, grow: boolean): number[] => {
  const ends = [...text.slice(from).matchAll(BEATS)].map(
    (beat) => from + beat.index + beat[0].length
  );
  return grow && GROWS.test(text) ? ends.slice(0, -1) : ends;
};

/**
 * Calls `then` once the page has drawn what changes now, at the end of its next frame: after React's
 * work, the frame's styles and layout, and whatever else the page did before it. Returns what stops it.
 */
const onceDrawn = (then: () => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(then, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
};

/** Runs `step` once a frame until it says it is done; returns what stops it. */
const untilDone = (step: (now: number) => boolean) => {
  let frame = 0;
  const tick = (now: number) => {
    if (!step(now)) {
      frame = requestAnimationFrame(tick);
    }
  };
  frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
  };
};

/** Whether it can be over: one that is awaited is not before its first word. */
const begun = (text: string, awaited: boolean) => !awaited || text !== "";

/**
 * The text of an answer still being written, let out a word at a time: one each BEAT, and quicker
 * while more waits than that lets out, so all that waits is out within about CATCH_UP. On a
 * device too slow to draw them so (SLOW), the words due come together, and the page rests as long
 * as a drawing takes before the next. Once the stream ends, the words left go on the same way, so
 * the end never lands as a lump of its own. All of it shows at once with reduced motion, and once
 * `cut` (stopped, or failed). Nothing runs while it has caught up. An answer that was `awaited`
 * begins at its first word however much of it comes at once, and also where it comes whole.
 */
export const useWordBeat = (
  text: string,
  streaming: boolean,
  cut: boolean,
  awaited = false
): {
  /** As much of the text as is out. */
  shown: string;
  /** Its words are still coming, or still coming into focus. */
  writing: boolean;
  /** Words are still to come: what follows the answer waits for them. */
  coming: boolean;
} => {
  const reduced = useReducedMotion();
  const [at, setAt] = useState(() =>
    awaited || (streaming && beatsOf(text, 0, false).length <= NEWS)
      ? 0
      : text.length
  );
  // Seen being written: its last words are let out, and come into focus, as the others did.
  const [seen, setSeen] = useState(streaming || awaited);
  if (streaming && !seen) {
    setSeen(true);
  }
  const paced = (seen || streaming) && !reduced && !cut;
  // Not paced, or the text was replaced by a shorter one (an answer written again): in step.
  if ((!paced && at !== text.length) || at > text.length) {
    setAt(text.length);
  }
  const behind = paced && at < text.length;
  // When the next word may come, and since when words have waited (0: none do).
  const next = useRef(0);
  const waiting = useRef(0);
  // When the page last finished drawing words, how many such drawings in a row were late, how long
  // the last took, how long one takes a slow device, and until when it rests after them (0: no rest).
  const drawn = useRef(0);
  const late = useRef(0);
  const before = useRef(0);
  const pace = useRef(0);
  const rest = useRef(0);
  const drawings = useRef<Set<() => void>>(new Set());
  useEffect(
    () => () => {
      for (const cancel of drawings.current) {
        cancel();
      }
      drawings.current.clear();
    },
    []
  );
  useEffect(() => {
    if (!behind) {
      waiting.current = 0;
      return nothing;
    }
    const ends = beatsOf(text, at, streaming);
    if (ends.length === 0) {
      waiting.current = 0;
      const stall = setTimeout(
        () => {
          setAt(text.length);
        },
        streaming ? STALL : 0
      );
      return () => {
        clearTimeout(stall);
      };
    }
    const gap = Math.min(BEAT, CATCH_UP / ends.length);
    // Nothing waited before this, so a pause in the stream leaves no words to make up for. A slow
    // frame does: the words that waited through it come with it. More text leaves it as it is:
    // counted from each piece that comes, the wait before it would be lost, and the words fall behind.
    const since = performance.now();
    if (waiting.current === 0) {
      waiting.current = since;
    }
    return untilDone((now) => {
      const due = Math.max(next.current, rest.current);
      if (now < due) {
        return false;
      }
      // Nothing came for a while, or a single frame hiccuped: on from now without lumping words.
      // After a slow device's rest, what came due in it and in the drawing round it, no more: what
      // waited through a freeze as well comes after it, quicker (CATCH_UP).
      let from = Math.min(now, Math.max(next.current, waiting.current));
      if (rest.current > 0 && now - due <= LATE) {
        from = Math.max(from, now - 3 * pace.current);
      } else if (now - due > LATE && now - since < CATCH_UP) {
        from = now;
      }
      const count = Math.min(ends.length, Math.floor((now - from) / gap) + 1);
      next.current = from + count * gap;
      rest.current = 0;
      const start = performance.now();
      let hid = document.hidden;
      const onHide = () => {
        if (document.hidden) {
          hid = true;
        }
      };
      document.addEventListener("visibilitychange", onHide);
      const pending = drawings.current;
      let stop = nothing;
      const cancel = onceDrawn(() => {
        pending.delete(stop);
        document.removeEventListener("visibilitychange", onHide);
        if (hid || document.hidden) {
          late.current = 0;
          return;
        }
        const end = performance.now();
        // Words let out while others were still being drawn: only their own time.
        const took = end - Math.max(start, drawn.current);
        drawn.current = end;
        late.current = took > SLOW ? late.current + 1 : 0;
        if (late.current > 1) {
          // The shorter of the two: the other may have been a freeze.
          pace.current = Math.min(took, before.current, CATCH_UP);
          rest.current = end + pace.current;
        }
        before.current = took;
      });
      stop = () => {
        document.removeEventListener("visibilitychange", onHide);
        cancel();
      };
      pending.add(stop);
      setAt(
        count === ends.length && !streaming
          ? text.length
          : (ends[count - 1] ?? text.length)
      );
      return true;
    });
  }, [at, behind, streaming, text]);
  // All of it is out: once its last words have come into focus, it is an answer like any other.
  const over = seen && !streaming && !behind && begun(text, awaited);
  useEffect(() => {
    if (!over) {
      return nothing;
    }
    const timer = setTimeout(() => {
      setSeen(false);
    }, FADE);
    return () => {
      clearTimeout(timer);
    };
  }, [over]);
  // The last word of all, whole, not one that Markdown would wait for more of: a line's end after it.
  const end = over && paced ? "\n" : "";
  return {
    shown: paced ? text.slice(0, at) + end : text,
    writing: streaming || seen,
    coming: streaming || behind,
  };
};
