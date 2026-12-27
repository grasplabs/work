import type { HomeApi, HomePrepared } from "@grasp-os/shared/home-preferences";
import { useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { codeText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { giveToCore } from "./give-core.ts";
import { pickedOf } from "./home-mail-stack.ts";
import type { MailReply } from "./home-mail-stack.ts";
import { caretAfterUndo, typed } from "./home-rewrite-history.ts";
import type { Writing } from "./home-rewrite-history.ts";
import { meantSpan } from "./home-words-picked.ts";
import type { Span } from "./home-words-picked.ts";

type Instruction = Parameters<HomeApi["rewriteDraft"]>[0]["instruction"];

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
export const useHomeRewrite = (
  itemId: string,
  prepared: HomePrepared,
  { work, onWork }: MailReply,
  enabled: boolean
) => {
  const core = useCore();
  const { t } = useLingui();
  const { revision } = prepared;
  const { choice, text: body } = pickedOf(prepared, work);
  // Textarea offsets treat CRLF as one character.
  const text = body.replaceAll(/\r\n?/gu, "\n");
  const kept = work.texts[choice];
  const { steps, undone } =
    kept?.revision === revision ? kept : { steps: [], undone: [] };
  const keep = (writing: Omit<Writing, "revision">) => {
    onWork({
      choice,
      revision,
      texts: { ...work.texts, [choice]: { ...writing, revision } },
    });
  };
  const request = useRef<object | undefined>(undefined);
  const [busy, setBusy] = useState<Instruction["tone"]>();
  // Keep the field mounted across refreshes. Only an answer for this
  // exact edit of the currently enabled revision can change its text.
  const [scope, setScope] = useState({ revision, enabled });
  const live = useRef(scope);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      request.current = undefined;
    };
  }, [scope]);
  const cancel = () => {
    request.current = undefined;
    setBusy(undefined);
  };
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
  if (scope.revision !== revision || scope.enabled !== enabled) {
    setScope({ revision, enabled });
    setBusy(undefined);
    setPicked(undefined);
    setPrior(undefined);
    setDropped(undefined);
    setPlacing(undefined);
    setNote(undefined);
    setAsked("");
    setTelling(false);
  }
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
    cancel();
    setPicked(next);
    setNote(undefined);
    setAsked("");
    setTelling(false);
  };
  const onPick = useEffectEvent((settled: boolean) => {
    const from = field.current;
    if (!enabled || from === null || document.activeElement !== from) {
      return;
    }
    const raw = { start: from.selectionStart, end: from.selectionEnd };
    if (isSame(raw, dropped)) {
      return;
    }
    const next = meantSpan(text, raw);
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
    busy,
    enabled,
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
      cancel();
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
      const all = meantSpan(text, { start: 0, end: text.length });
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
      keep({ text: next, steps: typed(steps, text, next), undone: [] });
    },
    apply: async (instruction: Instruction) => {
      if (!enabled || picked === undefined || request.current !== undefined) {
        return;
      }
      const token = {};
      request.current = token;
      setBusy(instruction.tone);
      setNote(undefined);
      const selection =
        picked.start === 0 && picked.end === text.length ? null : picked;
      const given = await giveToCore(
        core,
        async (session) =>
          await session.home.rewriteDraft({
            itemId,
            revision,
            body: text,
            selection,
            instruction,
          })
      );
      if (
        request.current !== token ||
        live.current.revision !== revision ||
        !live.current.enabled
      ) {
        return;
      }
      cancel();
      if (!given.went) {
        if (given.code === undefined) {
          setNote(t`Grasp can't be reached right now. Try again in a moment.`);
          return;
        }
        // The Soul that wrote it is gone, or somebody else's now.
        const name = prepared.writer?.name;
        setNote(
          name !== undefined && given.code.startsWith("teammate.")
            ? t`${name} can’t rewrite this any more. You can still change it yourself.`
            : codeText(given.code, codeText("home.rewrite_failed", ""), "own")
        );
        return;
      }
      const words = given.value.replacement.replaceAll(/\r\n?/gu, "\n");
      const placed = { start: picked.start, end: picked.start + words.length };
      keep({
        text: text.slice(0, picked.start) + words + text.slice(picked.end),
        steps: [...steps, { kind: "rewritten", before: text, picked, placed }],
        undone: [],
      });
      pick(placed);
      setPrior(undefined);
      place(placed, false);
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
      keep({
        text: last.before,
        steps: steps.slice(0, -1),
        undone: [...undone, { text, step: last }],
      });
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
        keep({
          text: next.text,
          steps: [...steps, next.step],
          undone: undone.slice(0, -1),
        });
        pick();
        const caret = caretAfterUndo(next.text, text);
        place({ start: caret, end: caret }, true);
      }
    },
  };
};

export type Rewriting = ReturnType<typeof useHomeRewrite>;
