import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { Look, Rewrite, Span } from "./look-state.ts";
import { rewrite, understands } from "./rewriting.ts";
import type { Tone } from "./rewriting.ts";

/**
 * The part meant by a pick made by hand: without the spaces at its ends,
 * each word at its edges whole, and the full stop too of a sentence picked
 * from its start. Nothing when only spaces were picked.
 */
const meant = (text: string, { start, end }: Span): Span | undefined => {
  const part = text.slice(start, end);
  const inner = part.trim();
  if (inner === "") {
    return undefined;
  }
  const from = start + part.indexOf(inner);
  const to = from + inner.length;
  const before = /[\p{L}\p{N}'’]*$/u.exec(text.slice(0, from))?.[0] ?? "";
  const after = /^[\p{L}\p{N}'’]*/u.exec(text.slice(to))?.[0] ?? "";
  const whole = {
    start: /^[\p{L}\p{N}]/u.test(inner) ? from - before.length : from,
    end: /[\p{L}\p{N}]$/u.test(inner) ? to + after.length : to,
  };
  const begins = /(?:^|\n|[.!?][”"’)]?\s)$/u.test(text.slice(0, whole.start));
  const stop = /^[.!?][”"’)]?/u.exec(text.slice(whole.end))?.[0] ?? "";
  return begins ? { ...whole, end: whole.end + stop.length } : whole;
};

/** What the part picked read before each rewrite of it, the latest first. */
const origins = (done: readonly Rewrite[], picked: Span): string[] => {
  const words: string[] = [];
  let at = picked;
  for (const { before, picked: from, placed } of done.toReversed()) {
    if (placed.start !== at.start || placed.end !== at.end) {
      break;
    }
    words.push(before.slice(from.start, from.end));
    at = from;
  }
  return words;
};

/**
 * Rewriting a text where it is written: what is picked in its field, and
 * what a press on a tone or an instruction makes of that part alone. The
 * part that took its place is picked in turn, so a second press goes on
 * from it, and each can be undone until something is typed.
 */
export const useRewrite = (look: Look, key: string, text: string) => {
  const field = useRef<HTMLTextAreaElement>(null);
  const [picked, setPicked] = useState<Span>();
  /** What the field is to pick once its new words are in it. */
  const [placing, setPlacing] = useState<Span>();
  const [note, setNote] = useState<string>();
  useLayoutEffect(() => {
    if (placing !== undefined) {
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(placing.start, placing.end);
    }
  }, [placing]);
  const done = look.state.rewrites[key] ?? [];
  const last = done.at(-1);
  const onPick = useEffectEvent(() => {
    const from = field.current;
    if (from === null || document.activeElement !== from) {
      return;
    }
    const next = meant(text, {
      start: from.selectionStart,
      end: from.selectionEnd,
    });
    if (next?.start !== picked?.start || next?.end !== picked?.end) {
      setPicked(next);
      setNote(undefined);
    }
  });
  // The browser's own event, as React's `onSelect` misses the handles a
  // phone's selection is dragged by. A mouse's drag counts once let go.
  useEffect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    let dragging = false;
    const settle = () => {
      dragging = false;
      onPick();
    };
    document.addEventListener(
      "pointerdown",
      ({ pointerType }) => {
        dragging = pointerType === "mouse";
      },
      { signal }
    );
    document.addEventListener("pointerup", settle, { signal });
    document.addEventListener("pointercancel", settle, { signal });
    document.addEventListener(
      "selectionchange",
      () => {
        if (!dragging) {
          onPick();
        }
      },
      { signal }
    );
    return () => {
      listening.abort();
    };
  }, []);
  const place = (span: Span) => {
    setPicked(span.start === span.end ? undefined : span);
    setPlacing({ ...span });
    setNote(undefined);
  };
  return {
    field,
    text,
    picked,
    /** What was just rewritten, for as long as it can be undone. */
    placed: last?.placed,
    /** Why the last press changed nothing. */
    note,
    /** Puts the bar away: the field was left, or is typed in. */
    close: () => {
      setPicked(undefined);
    },
    /** Lets go of the part picked: the caret goes to its end. */
    drop: () => {
      if (picked !== undefined) {
        place({ start: picked.end, end: picked.end });
      }
    },
    /** Picks all of it. */
    pickAll: () => {
      place(
        meant(text, { start: 0, end: text.length }) ?? { start: 0, end: 0 }
      );
    },
    /** Writes the part picked again; gives whether that changed it. */
    apply: (ask: { tone: Tone } | { instruction: string }): boolean => {
      if (picked === undefined) {
        return false;
      }
      const was = text.slice(picked.start, picked.end);
      // Already rewritten, it may have nothing left for this tone: then the
      // words it came from are tried, the latest first.
      const said = [was, ...origins(done, picked)]
        .map((words) => ({ words, said: rewrite(words, ask) }))
        .find((each) => each.said !== each.words && each.said !== was)?.said;
      if (said === undefined) {
        setNote(
          "tone" in ask || understands(ask.instruction)
            ? "It already reads that way."
            : "Try “shorter”, “add that …” or “change … to …”."
        );
        return false;
      }
      const placed = { start: picked.start, end: picked.start + said.length };
      look.change({
        do: "rewrite",
        key,
        text: `${text.slice(0, picked.start)}${said}${text.slice(picked.end)}`,
        from: { before: text, picked, placed },
      });
      place(placed);
      return true;
    },
    /** Puts the words back and picks them again, to try something else. */
    undo: () => {
      if (last !== undefined) {
        look.change({ do: "unrewrite", key });
        place(last.picked);
      }
    },
  };
};

export type Rewriting = ReturnType<typeof useRewrite>;
