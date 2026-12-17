import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { caretAfterUndo } from "./history.ts";
import { writingOf } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { rewrite } from "./rewriting.ts";
import type { Tone } from "./rewriting.ts";
import { meant } from "./words-picked.ts";
import type { Span } from "./words-picked.ts";

const isSame = (one: Span | undefined, other: Span | undefined): boolean =>
  one?.start === other?.start && one?.end === other?.end;

/** Selects part of a field, the way it was selected, without giving it focus. */
const select = (
  field: HTMLTextAreaElement | null,
  { start, end }: Span
): void => {
  if (
    field !== null &&
    (field.selectionStart !== start || field.selectionEnd !== end)
  ) {
    field.setSelectionRange(start, end, field.selectionDirection);
  }
};

/**
 * Rewriting a text where it is written: what is picked in its field, and
 * what a press on a tone or an instruction makes of that part alone, as it
 * reads now. The part that took its place is picked in turn, so a second
 * press goes on from it. Undo takes back whatever came last, a rewrite or
 * a word typed.
 */
export const useRewrite = (look: Look, key: string, ready: string) => {
  const { text, steps, undone } = writingOf(look, key, ready);
  const field = useRef<HTMLTextAreaElement>(null);
  /** The part the controls are about; with none, they are away. */
  const [picked, setPicked] = useState<Span>();
  /** What was put away by hand: the same selection doesn't bring the controls back. */
  const [dropped, setDropped] = useState<Span>();
  /** What was selected before all of it was picked by a press on Rewrite. */
  const [prior, setPrior] = useState<Span>();
  const [asked, setAsked] = useState("");
  /** Whether the controls are the line to say how in, rather than the ways ready to press. */
  const [telling, setTelling] = useState(false);
  /** What the field is to select once its new words are in it, and whether it takes focus. */
  const [placing, setPlacing] = useState<Span & { focus: boolean }>();
  /** Why the last press changed nothing. */
  const [note, setNote] = useState<string>();
  useLayoutEffect(() => {
    if (placing !== undefined) {
      if (placing.focus) {
        field.current?.focus({ preventScroll: true });
      }
      select(field.current, placing);
    }
  }, [placing]);
  const last = steps.at(-1);
  /** The controls are about this now: an instruction typed for another part goes. */
  const pick = (next?: Span) => {
    setPicked(next);
    setNote(undefined);
    setAsked("");
    setTelling(false);
  };
  const onPick = useEffectEvent((settled: boolean) => {
    const from = field.current;
    if (from === null || document.activeElement !== from) {
      return;
    }
    const raw = { start: from.selectionStart, end: from.selectionEnd };
    if (isSame(raw, dropped)) {
      return;
    }
    const next = meant(text, raw);
    if (!isSame(next, picked)) {
      pick(next);
      setDropped(undefined);
      setPrior(undefined);
    }
    // Let go of, the selection is the part lit: whole words.
    if (settled && next !== undefined) {
      select(from, next);
    }
  });
  // The browser's own event, as React's `onSelect` misses the handles a
  // phone's selection is dragged by. A mouse's drag counts once let go.
  useEffect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    let dragging = false;
    const settle = ({ target }: PointerEvent) => {
      if (dragging || target === field.current) {
        onPick(dragging);
      }
      dragging = false;
    };
    document.addEventListener(
      "pointerdown",
      ({ pointerType, target }) => {
        dragging = pointerType === "mouse" && target === field.current;
      },
      { signal }
    );
    document.addEventListener("pointerup", settle, { signal });
    document.addEventListener("pointercancel", settle, { signal });
    document.addEventListener(
      "selectionchange",
      () => {
        if (!dragging) {
          onPick(false);
        }
      },
      { signal }
    );
    return () => {
      listening.abort();
    };
  }, []);
  const place = (span: Span, focus: boolean) => {
    setPlacing({ ...span, focus });
  };
  return {
    field,
    text,
    picked,
    /** Whether all of it is picked. */
    whole:
      picked !== undefined &&
      text.trim() === text.slice(picked.start, picked.end),
    /** Whether Rewrite was pressed, and focus belongs to the controls. */
    asking: prior !== undefined,
    /** What was just rewritten, for as long as nothing came after it. */
    placed: last?.kind === "rewritten" ? last.placed : undefined,
    note,
    asked,
    telling,
    /** Opens the line to say how in, empty, or goes back from it to the ways ready to press. */
    tell: (next: boolean) => {
      setTelling(next);
      setNote(undefined);
      setAsked("");
    },
    ask: (next: string) => {
      setAsked(next);
      setNote(undefined);
    },
    /** Focus goes from the field into the controls: what is selected there is what is lit. */
    hold: () => {
      if (picked !== undefined) {
        select(field.current, picked);
      }
    },
    /** Puts the controls away: the field was left, or is typed in. */
    close: () => {
      pick();
      setPrior(undefined);
    },
    /** Puts the controls away by hand: the caret goes back to the field, with what was selected there. */
    drop: () => {
      const back = prior ?? picked;
      pick();
      setPrior(undefined);
      if (back !== undefined) {
        setDropped(back);
        place(back, true);
      }
    },
    /** Picks all of it. */
    pickAll: () => {
      const from = field.current;
      const all = meant(text, { start: 0, end: text.length });
      if (from !== null && all !== undefined) {
        setPrior({ start: from.selectionStart, end: from.selectionEnd });
        setDropped(undefined);
        pick(all);
        place(all, false);
      }
    },
    write: (next: string) => {
      pick();
      setDropped(undefined);
      setPrior(undefined);
      look.change({ do: "write", key, from: text, text: next });
    },
    /** Writes the part picked again, as it reads now; gives whether that changed it. */
    apply: (ask: { tone: Tone } | { instruction: string }): boolean => {
      if (picked === undefined) {
        return false;
      }
      const said = rewrite(text.slice(picked.start, picked.end), ask);
      if ("why" in said) {
        setNote(said.why);
        return false;
      }
      const placed = {
        start: picked.start,
        end: picked.start + said.words.length,
      };
      look.change({
        do: "rewrite",
        key,
        from: text,
        text: `${text.slice(0, picked.start)}${said.words}${text.slice(picked.end)}`,
        picked,
        placed,
      });
      pick(placed);
      setPrior(undefined);
      place(placed, false);
      return true;
    },
    /**
     * Takes back what came last. Among the controls, the part a rewrite was
     * made of is picked again, to try something else; else the caret goes
     * where the words came back.
     */
    undo: () => {
      if (last === undefined) {
        return;
      }
      look.change({ do: "undo", key });
      const again = last.kind === "rewritten" && picked !== undefined;
      pick(again ? last.picked : undefined);
      const caret = caretAfterUndo(last.before, text);
      const back = again ? last.picked : { start: caret, end: caret };
      setDropped(undefined);
      place(back, true);
    },
    /** Does again what was just taken back. */
    redo: () => {
      const next = undone.at(-1);
      if (next !== undefined) {
        look.change({ do: "redo", key });
        pick();
        const caret = caretAfterUndo(next.text, text);
        place({ start: caret, end: caret }, true);
      }
    },
  };
};

export type Rewriting = ReturnType<typeof useRewrite>;
