import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, Ref } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import { stepTitle } from "./canvas/step-words.ts";
import { firstPathOf } from "./choice-paths.ts";
import { documentOf, stepRecordsOf } from "./draft-document.ts";
import { pressOver } from "./press.ts";
import { holdsUnfinished } from "./typed-number.ts";
import { useLeaveUnsaved } from "./use-leave-unsaved.ts";

// How a panel of the canvas keeps what is typed in it: one way for every
// panel. It saves by itself, as a field is left, on Enter, as a choice is
// made, and as the panel closes or another opens; the canvas's Undo takes a
// save back. So there is no Save to forget, nor a Discard whose own press
// would leave the field and save it first.
//
// What couldn't be saved stays typed, and says so: only then is there
// something to throw away, and leaving a field doesn't try the same again,
// so throwing it away is what it says. It is kept while another step is
// open, and is there again when this one is. Where someone else changed the
// same field meanwhile, theirs shows, as it is the draft's, and what was
// typed is offered back: neither is lost, and nothing is chosen for anyone.
//
// A step someone else takes out goes with its panel; what was typed in it
// that the draft never had stays, of no step any more, to copy or dismiss
// (`RemovedText`): it holds up nothing, and no step takes it again.
//
// The editor hears what isn't in the draft yet, by panel (`HeldPlace`), so
// nothing publishes or tests the draft without it, and so it draws a closed
// panel once more, out of sight, for what was still to save as it closed.

type Texts = Readonly<Record<string, string>>;

/** What a panel holds that the draft doesn't. */
interface Typed {
  /** What is typed, by field. */
  edits: Texts;
  /** Why a field can't be saved as it is typed. */
  invalid: Texts;
  /** What was typed in a field someone else changed meanwhile. */
  overtaken: Texts;
  /** What this panel saved last, until its field changes in the draft: where that then holds this, nobody else changed it. */
  sent: Texts;
  /** The last save of `edits` as they are didn't go through. */
  failed: boolean;
  /** The last save of `edits` waits for a yes. */
  asking: boolean;
  /** A save was asked for while nothing could be: it is made once it can. */
  waiting: boolean;
}

const nothing: Typed = {
  edits: {},
  invalid: {},
  overtaken: {},
  sent: {},
  failed: false,
  asking: false,
  waiting: false,
};

const isEmpty = (texts: Texts): boolean => Object.keys(texts).length === 0;

/** `texts` but for those `saved` holds as they are. */
const besides = (texts: Texts, saved: Texts): Texts =>
  Object.fromEntries(
    Object.entries(texts).filter(([key, text]) => saved[key] !== text)
  );

/** The panels that aren't a step's: what starts the workflow, and what it gives back. */
export const panelPlaces = ["/args", "/result"] as const;

/** The place of a step's panel, by its kind and its ID: no other step's, now or later. */
export const stepPlace = (
  step: Readonly<Record<string, unknown>>,
  /** What the panel is opened by, where that isn't the step's ID (`firstPathOf`). */
  open = String(step.id)
): string => `${String(step.type)}:${open}`;

/** The places of all of a step's panels: a choice between named paths has one of its own, and one for its first path. */
export const stepPlacesOf = (
  step: Readonly<Record<string, unknown>>
): string[] => [
  stepPlace(step),
  ...(typeof step.case === "string"
    ? [stepPlace(step, firstPathOf(String(step.id)))]
    : []),
];

/** The places of the steps `source` holds, each with its step's name; none known while it doesn't read. */
const stepPlaces = (source: string): [string, string][] | undefined => {
  try {
    return stepRecordsOf(documentOf(source)).flatMap((step) => {
      const name = stepTitle(
        String(step.id),
        typeof step.title === "string" ? step.title : null
      );
      return stepPlacesOf(step).map((place): [string, string] => [place, name]);
    });
  } catch {
    return undefined;
  }
};

/** What came of asking to save: written, not written, or why its fields can't be. */
export type Outcome = "saved" | "failed" | "asking" | { invalid: Texts };

/** The words a person wrote in the text of field `key`, as its control shows them: none of a rule, a list or a pick. */
type WordsIn = (key: string, text: string) => readonly string[];

const noWords: WordsIn = () => [];

/** What is typed on over a save reads as it was typed. */
const asTyped = (_key: string, text: string): string => text;

/** What a panel still holds, with what its fields held in the draft then. */
interface Held {
  typed: Typed;
  held: Texts;
  wordsIn: WordsIn;
}

/**
 * A panel with something the draft doesn't hold: still being typed
 * (`typing`), on its way (`saving`), to be saved once it can (`waiting`),
 * or for its builder to save or throw away (`stuck`).
 */
export interface HeldPlace {
  place: string;
  state: "typing" | "saving" | "waiting" | "stuck";
}

/** Whether what is typed can't be saved as it is, or wasn't: saving it again by itself gets nowhere. */
const isStuck = ({ failed, asking, invalid }: Typed): boolean =>
  failed || asking || !isEmpty(invalid);

/** What of `typed` the draft doesn't hold yet, by field. */
const stillToSave = ({ overtaken, edits }: Typed): Texts => ({
  ...overtaken,
  ...edits,
});

/**
 * A change beside a panel's fields, asked for with `left` still to save in
 * them: made once the draft holds that, and dropped (`drop`) once it won't.
 */
interface Following {
  place: string;
  left: Texts;
  action: () => void;
}

/** The words that were still to save in the panel of a step the draft has no more. */
interface Removed {
  id: string;
  /** What the step was called. */
  name: string;
  text: string;
}

/** What the panels of one open editor hold that the draft doesn't, by their place. */
const createKept = () => {
  const places = new Map<string, Held>();
  const listeners = new Set<() => void>();
  /** The places there are, each with its step's name. */
  let still: ReadonlyMap<string, string> | undefined;
  let removed: readonly Removed[] = [];
  /** The places whose steps their own builder is deleting. */
  let deleting: ReadonlySet<string> = new Set();
  let saving: string | undefined;
  let list: readonly HeldPlace[] = [];
  /** The changes asked for beside the fields, in order. */
  let after: Following[] = [];
  /**
   * Whether it is time for one: its place holds nothing more, or only what
   * was typed since and can't be saved, which holds up its own save alone.
   */
  const isDue = ({ place, left }: Following): boolean => {
    const typed = places.get(place)?.typed;
    return (
      typed === undefined ||
      (isEmpty(left) && isStuck(typed) && isEmpty(typed.overtaken))
    );
  };
  const stateOf = (place: string, { typed }: Held): HeldPlace["state"] => {
    if (place === saving) {
      return "saving";
    }
    if (isStuck(typed) || !isEmpty(typed.overtaken)) {
      return "stuck";
    }
    return typed.waiting ? "waiting" : "typing";
  };
  /** Tells who follows, once what is held stands otherwise (`always`: whatever is held). */
  const tell = (always = false): void => {
    const now = [...places].map(([place, held]) => ({
      place,
      state: stateOf(place, held),
    }));
    const same =
      now.length === list.length &&
      now.every(
        ({ place, state }, index) =>
          list[index]?.place === place && list[index].state === state
      );
    if (!same) {
      list = now;
    }
    if (!same || always) {
      for (const listener of listeners) {
        listener();
      }
    }
    const due = saving === undefined ? after.filter(isDue) : [];
    if (due.length > 0) {
      after = after.filter((each) => !due.includes(each));
      for (const { action } of due) {
        action();
      }
    }
  };
  /** Keeps what `place` holds that the draft doesn't, if anything. */
  const keep = (place: string, held: Held): void => {
    if (
      still?.has(place) === false ||
      (isEmpty(held.typed.edits) && isEmpty(held.typed.overtaken))
    ) {
      places.delete(place);
    } else {
      places.set(place, held);
    }
    tell();
  };
  /** Drops what was asked for at `place` with something still to save: that is thrown away, or anew. */
  const drop = (place: string): void => {
    after = after.filter((each) => each.place !== place || isEmpty(each.left));
  };
  /** Does `action` once the draft holds `left`, typed at `place`: now, or later, its panel open or closed since. */
  const add = (place: string, left: Texts, action: () => void): void => {
    if (saving === undefined && !places.has(place)) {
      action();
    } else {
      after.push({ place, left, action });
    }
  };
  return {
    at: (place: string): Held | undefined => places.get(place),
    drop,
    keep,
    /** The same list until it stands otherwise. */
    list: (): readonly HeldPlace[] => list,
    /** Whether a panel's save is on its way: one at a time, open or closed since. */
    busy: (): boolean => saving !== undefined,
    /** A save of `place` starts, of what it then holds. */
    start: (place: string, held: Held): void => {
      saving = place;
      keep(place, held);
    },
    /** It ended, of `edits`, with `outcome`: `place` holds what `ended` leaves of what it held. */
    end: (
      place: string,
      edits: Texts,
      outcome: Outcome,
      ended: (typed: Typed) => Typed
    ): void => {
      saving = undefined;
      if (outcome === "saved") {
        after = after.map((each) =>
          each.place === place
            ? { ...each, left: besides(each.left, edits) }
            : each
        );
      } else if (typeof outcome === "object") {
        drop(place);
      }
      const now = places.get(place);
      if (now !== undefined) {
        const typed = ended(now.typed);
        keep(place, { ...now, typed });
      }
      tell(true);
    },
    after: add,
    /**
     * `after` for a change asked for outside the panel at `place`, of all it
     * holds: false where that waits for its builder, who has something to
     * put right in the panel first. What can't be saved as it is never
     * brings the change along, as in the panel (`handleAfter`).
     */
    ask: (place: string, action: () => void): boolean => {
      const held = places.get(place);
      if (held === undefined) {
        add(place, {}, action);
        return true;
      }
      const { typed } = held;
      const stuck = stateOf(place, held) === "stuck";
      if (stuck) {
        drop(place);
      }
      if (isEmpty(typed.invalid)) {
        add(place, stillToSave(typed), action);
      }
      return !stuck;
    },
    /** Whether the step of `place` is gone: nothing of it can be saved. */
    gone: (place: string): boolean => still?.has(place) === false,
    /** Its builder deletes the steps at `now`, or no longer does (none): what those held goes with them. */
    deletes: (now: Iterable<string>): void => {
      deleting = new Set(now);
    },
    /** Its builder deleted what `place` was of, which another may be from here on, as the next path a choice's first: nothing it held goes there. */
    forget: (place: string): void => {
      places.delete(place);
      deleting = new Set([...deleting].filter((each) => each !== place));
      after = after.filter((each) => each.place !== place);
      tell(true);
    },
    /** Drops every place but these, and takes no other from here on: the words one held are `removed`. */
    only: (now: ReadonlyMap<string, string>): void => {
      const names = still;
      still = now;
      const gone = [...places].filter(([place]) => !now.has(place));
      const left = gone.flatMap(([place, { typed, held, wordsIn }]) => {
        const texts = Object.entries(besides(stillToSave(typed), held)).flatMap(
          ([key, text]) => {
            const before = wordsIn(key, held[key] ?? "");
            return wordsIn(key, text).filter(
              (each) => each.trim() !== "" && !before.includes(each)
            );
          }
        );
        return deleting.has(place) || texts.length === 0
          ? []
          : [
              {
                id: crypto.randomUUID(),
                name: names?.get(place) ?? place,
                text: texts.join("\n\n"),
              },
            ];
      });
      for (const [place] of gone) {
        places.delete(place);
      }
      // Done: one of its name, back since, is anyone's to take out.
      deleting = new Set([...deleting].filter((place) => now.has(place)));
      if (left.length > 0) {
        removed = [...removed, ...left];
      }
      after = after.filter(({ place }) => now.has(place));
      tell(left.length > 0);
    },
    /** The same list until another is, or one is dismissed. */
    removed: (): readonly Removed[] => removed,
    handleDismiss: (id: string): void => {
      removed = removed.filter((each) => each.id !== id);
      tell(true);
    },
    follow: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** The panels' keeper, as the editor round them reaches it. */
export type Keeper = Pick<
  ReturnType<typeof createKept>,
  "ask" | "deletes" | "forget"
>;

const KeptContext = createContext<ReturnType<typeof createKept> | null>(null);

/**
 * Keeps what the panels inside couldn't save while another of them is open,
 * for as long as the editor is: gone with it, so nothing typed outlives the
 * page or is there for whoever comes next. What was typed in a step the
 * draft (`source`) has no more is no step's from then on (`RemovedText`), so
 * a new one of its name starts clean; a step is its kind and its ID
 * (`stepPlace`). `onHeld` hears what the panels hold, each time it stands
 * otherwise; `ref` is for a change of a step made outside its panel (`ask`,
 * `deletes`, `forget`).
 */
export const KeepUnsaved = ({
  ref,
  source,
  onHeld,
  children,
}: {
  ref?: Ref<Keeper>;
  source: string;
  onHeld?: (held: readonly HeldPlace[]) => void;
  children: ReactNode;
}) => {
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [kept] = useState(createKept);
  useImperativeHandle(ref, () => kept, [kept]);
  useEffect(() => {
    const places = stepPlaces(source);
    if (places !== undefined) {
      kept.only(
        new Map([
          ...panelPlaces.map((place) => [place, place] as const),
          ...places,
        ])
      );
    }
  }, [kept, source]);
  const onList = useEffectEvent(() => {
    onHeld?.(kept.list());
  });
  useEffect(() => {
    onList();
    return kept.follow(() => {
      onList();
    });
  }, [kept]);
  return <KeptContext value={kept}>{children}</KeptContext>;
};

const styles = stylex.create({
  // One quiet line: what is wrong stands at each field.
  unfinished: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // The start of what was typed, enough to know it by.
  typed: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflow: "hidden",
    overflowWrap: "anywhere",
  },
  // Under the words that say what it is.
  text: { marginBlockStart: space["2"] },
});

/** Each of `removed`, asked about as the page is left: it is nowhere else. */
const RemovedNotes = ({
  removed,
  style,
  onDismiss,
}: {
  removed: readonly Removed[];
  style: LayoutStyle;
  onDismiss: (id: string) => void;
}) => {
  const { t } = useLingui();
  const leave = useLeaveUnsaved({
    state: "stuck",
    onShow: () => {
      // It shows already, over the canvas.
    },
  });
  return (
    <>
      {removed.map(({ id, name, text }) => (
        <Alert key={id} style={style} variant="warning">
          <AlertTitle>{t`“${name}” was removed`}</AlertTitle>
          <AlertDescription>
            {t`What you typed in it isn't in the workflow. Copy it if you still need it.`}
            <Textarea
              aria-label={t`What you typed in “${name}”`}
              readOnly
              rows={2}
              style={styles.text}
              value={text}
            />
          </AlertDescription>
          <AlertAction>
            <CopyButton size="xs" value={text}>{t`Copy`}</CopyButton>
            <Button
              onClick={() => {
                onDismiss(id);
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              {t`Dismiss`}
            </Button>
          </AlertAction>
        </Alert>
      ))}
      <LeaveConfirmDialog {...leave} />
    </>
  );
};

/** What was typed in steps that are gone, to copy until it is dismissed; nothing while there is none. */
export const RemovedText = ({ style }: { style: LayoutStyle }) => {
  // oxlint-disable-next-line react/hook-use-state -- made once, never set: with no editor round it, nothing is
  const [alone] = useState(createKept);
  const kept = use(KeptContext) ?? alone;
  const removed = useSyncExternalStore(kept.follow, kept.removed);
  return removed.length === 0 ? null : (
    <RemovedNotes
      onDismiss={kept.handleDismiss}
      removed={removed}
      style={style}
    />
  );
};

const without = (texts: Texts, keys: readonly string[]): Texts =>
  Object.fromEntries(
    Object.entries(texts).filter(([key]) => !keys.includes(key))
  );

/** `typed` with `texts` written in its fields: anything typed there before is no longer offered back. */
const written = (typed: Typed, texts: Texts): Typed => ({
  ...typed,
  edits: { ...typed.edits, ...texts },
  overtaken: without(typed.overtaken, Object.keys(texts)),
});

/**
 * `typed` over a draft whose fields now hold `held` where they held `was`:
 * what is typed in a field nobody changed stays; in one that changed, it is
 * done where the draft now has it (`has`), else offered back.
 */
const over = (
  typed: Typed,
  was: Texts,
  held: Texts,
  has: (key: string, text: string) => boolean
): Typed => {
  const edits: Record<string, string> = {};
  const overtaken: Record<string, string> = {};
  for (const [key, text] of Object.entries(typed.edits)) {
    if (held[key] === was[key]) {
      edits[key] = text;
      continue;
    }
    if (has(key, text)) {
      continue;
    }
    // Typed on over this panel's own save, which came through: still typed.
    const { [key]: sent } = typed.sent;
    if (sent !== undefined && has(key, sent)) {
      edits[key] = text;
    } else {
      overtaken[key] = text;
    }
  }
  for (const [key, text] of Object.entries(typed.overtaken)) {
    if (!Object.hasOwn(overtaken, key) && !has(key, text)) {
      overtaken[key] = text;
    }
  }
  const stays = Object.keys(typed.edits).every((key) =>
    Object.hasOwn(edits, key)
  );
  return {
    edits,
    overtaken,
    // Known by it once: the same again later is someone else's.
    sent: Object.fromEntries(
      Object.entries(typed.sent).filter(([key]) => held[key] === was[key])
    ),
    invalid: Object.fromEntries(
      Object.entries(typed.invalid).filter(([key]) => Object.hasOwn(edits, key))
    ),
    failed: stays && typed.failed && !isEmpty(edits),
    asking: stays && typed.asking && !isEmpty(edits),
    waiting: typed.waiting && !isEmpty(edits),
  };
};

/** `texts`, typed on while `saved` was on its way, as they read once that went through (`onward`). */
const typedOn = (
  texts: Texts,
  saved: Texts,
  onward: (key: string, text: string, saved: string) => string
): Texts =>
  Object.fromEntries(
    Object.entries(texts).map(([key, text]) => {
      const before = saved[key];
      return [key, before === undefined ? text : onward(key, text, before)];
    })
  );

/**
 * `typed` as a panel opens on it again: what only has still to be saved, or
 * asked about, is, by itself; what couldn't be stays for its builder.
 */
const reopened = (typed: Typed): Typed => ({
  ...typed,
  asking: false,
  waiting: !isEmpty(typed.edits) && !typed.failed && isEmpty(typed.invalid),
});

/**
 * What is typed in a panel over `held`, what its fields hold in the draft at
 * `at`, and its saving: `write` writes these texts, `has` says whether the
 * draft already holds one. `place` names the panel among the editor's
 * (`KeepUnsaved`), for what it still holds as it closes.
 */
export const useAutosave = ({
  at,
  held,
  locked,
  place,
  has,
  wordsIn = noWords,
  onward = asTyped,
  write,
}: {
  at: number | string;
  held: Texts;
  locked: boolean;
  place: string;
  has: (key: string, text: string) => boolean;
  /** For a panel whose step someone else may take out: what is then offered back of it. */
  wordsIn?: WordsIn;
  /** What `text`, typed on in field `key` while `saved` was on its way, reads as once that went through: what it meant then may mean something else over the draft that has it. */
  onward?: (key: string, text: string, saved: string) => string;
  write: (edits: Texts, anyway: boolean) => Promise<Outcome>;
}) => {
  // oxlint-disable-next-line react/hook-use-state -- made once, never set: a panel with no editor round it
  const [alone] = useState(createKept);
  const kept = use(KeptContext) ?? alone;
  const [typed, setTyped] = useState<Typed>(() => {
    const before = kept.at(place);
    return before === undefined
      ? nothing
      : reopened(over(before.typed, before.held, held, has));
  });
  const [seen, setSeen] = useState({ at, held });
  if (seen.at !== at) {
    setSeen({ at, held });
    setTyped(over(typed, seen.held, held, has));
  }

  // One save at a time (`kept.busy`): what is asked meanwhile goes after it.
  const [turn, setTurn] = useState(0);
  // The panel's own save locks the draft too: its controls stay in reach,
  // so the press that left a field, and saved it, still does what it says.
  const [saving, setSaving] = useState(false);

  /** Saves `edits`, and holds what came of it. */
  const commit = async (edits: Texts, anyway: boolean): Promise<void> => {
    setSaving(true);
    // Known before the draft can come back with it, and by the editor too:
    // the panel may close before this ends.
    kept.start(place, {
      typed: { ...written(typed, edits), sent: edits, waiting: false },
      held,
      wordsIn,
    });
    setTyped((now) => ({
      ...now,
      // Held as it goes: what is overtaken or thrown away meanwhile is then
      // no longer among them, whatever comes of this save.
      edits: { ...edits, ...now.edits },
      overtaken: without(now.overtaken, Object.keys(edits)),
      sent: edits,
      // What waited goes now: what is typed from here on waits to be left.
      waiting: false,
    }));
    await Promise.resolve();
    if (kept.gone(place)) {
      // It closed as its step went, which the editor knows only by now.
      setSaving(false);
      kept.end(place, edits, "failed", (now) => now);
      return;
    }
    // A number still to put right says so itself, where it is typed.
    const unfinished = Object.keys(edits).filter((key) =>
      holdsUnfinished(edits[key] ?? "")
    );
    const outcome =
      unfinished.length > 0
        ? { invalid: Object.fromEntries(unfinished.map((key) => [key, ""])) }
        : await write(edits, anyway);
    if (outcome !== "saved") {
      // What says so makes the panel taller: not under a press going on.
      await pressOver();
    }
    const ended = (now: Typed): Typed => {
      if (outcome === "saved") {
        // Typed or chosen since: still to save, over the draft that holds
        // what was just saved.
        const since = typedOn(besides(now.edits, edits), edits, onward);
        return {
          ...nothing,
          overtaken: now.overtaken,
          // Still to be known by, unless the draft came back with it already.
          sent: now.sent,
          edits: since,
          waiting: now.waiting && !isEmpty(since),
        };
      }
      // Never saved here: the draft with it since is someone else's.
      const sent = without(now.sent, Object.keys(edits));
      // Overtaken, thrown away or typed anew since: this says nothing of
      // those, which are saved as ever.
      const since = Object.keys(besides(edits, now.edits));
      const invalid =
        typeof outcome === "object" ? without(outcome.invalid, since) : {};
      const stands =
        typeof outcome === "object"
          ? !isEmpty(invalid)
          : since.length < Object.keys(edits).length;
      return stands
        ? {
            ...now,
            sent,
            invalid,
            failed: outcome === "failed",
            asking: outcome === "asking",
            waiting: false,
          }
        : { ...now, sent };
    };
    setSaving(false);
    setTyped(ended);
    // Closed meanwhile, what it still holds is saved or said from there.
    kept.end(place, edits, outcome, ended);
  };

  /** Drops what follows once `texts` are written over what it waits for: what couldn't be saved, or other text than was overtaken. */
  const writeAnew = (texts: Texts): void => {
    if (
      isStuck(typed) ||
      !isEmpty(besides(typed.overtaken, { ...typed.overtaken, ...texts }))
    ) {
      kept.drop(place);
    }
  };

  /** Writes `texts` in their fields, as typed. */
  const type = (texts: Texts): void => {
    writeAnew(texts);
    setTyped((now) => ({
      ...written(now, texts),
      // Typed anew, it may read and may go through: leaving it saves
      // again, so nothing offers to throw it away meanwhile.
      invalid: without(now.invalid, Object.keys(texts)),
      failed: false,
      asking: false,
    }));
  };

  const save = async (also: Texts = {}, anyway = false): Promise<void> => {
    const { edits } = written(typed, also);
    if (!isEmpty(also)) {
      writeAnew(also);
    }
    if (isEmpty(edits)) {
      return;
    }
    if (locked || kept.busy()) {
      // Another change is on its way, or Grasp's: this one goes after it.
      setTyped((now) => ({ ...written(now, edits), waiting: true }));
      return;
    }
    await commit(edits, anyway);
  };

  /** Leaving a field, or the panel: saves, unless this very text just couldn't be. */
  const handleLeave = (): void => {
    if (!typed.failed) {
      void save();
    }
  };

  /**
   * Does `action`, a change of the draft beside the fields, once what is
   * typed is saved: by itself, by Try again or as Use what I typed. Thrown
   * away, written anew or not to be saved as it is, it never comes, so
   * nothing changes long after it was asked for. Asked for again meanwhile,
   * it comes once. Kept by the editor, it comes though the panel closes
   * first, and so hands its change on (workflow-flow.tsx `later`) rather
   * than make it itself. `also` is written in its fields first, over what
   * was typed there.
   */
  const handleAfter = (action: () => void, also: Texts = {}): void => {
    if (isStuck(typed) || !isEmpty(typed.overtaken)) {
      kept.drop(place);
    }
    if (!isEmpty(also)) {
      // Written over what was typed there, as if typed: what was wrong with
      // that, or didn't go through, is no more, and the save that ends
      // keeps `also`, not what it replaced.
      type(also);
    }
    void save(also);
    kept.after(place, stillToSave(written(typed, also)), action);
  };

  // What waited goes once it can, one after another.
  const onFree = useEffectEvent(() => {
    if (locked || kept.busy()) {
      return;
    }
    if (typed.waiting && !isEmpty(typed.edits)) {
      void commit(typed.edits, false);
    }
  });
  useEffect(() => {
    let there = true;
    const look = async (): Promise<void> => {
      await Promise.resolve();
      if (there) {
        onFree();
      }
    };
    void look();
    return () => {
      there = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- both say when to look again
  }, [locked, turn]);
  useEffect(
    () =>
      kept.follow(() => {
        setTurn((before) => before + 1);
      }),
    [kept]
  );

  // What the panel holds as it closes, however it does: taken down, its
  // field is never left. The editor hears it in the same turn as it is typed:
  // told later, it draws again as the next key comes, and a key in an emptied
  // field is lost to that (React writes the empty value back before UI SDK's
  // input has read the key).
  useLayoutEffect(() => {
    kept.keep(place, { typed, held, wordsIn });
  });
  const onClosed = useEffectEvent(() => {
    // As the editor has it: a save that just ended may close the panel
    // before it draws again, and what it saved is never saved twice.
    const left = kept.at(place)?.typed;
    if (
      left !== undefined &&
      !isStuck(left) &&
      !locked &&
      !kept.busy() &&
      !isEmpty(left.edits)
    ) {
      void commit(left.edits, false);
    }
  });
  useEffect(
    () => () => {
      onClosed();
    },
    []
  );

  return {
    edits: typed.edits,
    invalid: typed.invalid,
    overtaken: typed.overtaken,
    /** What is typed can't be saved as it is, or wasn't. */
    unsaved: typed.failed || !isEmpty(typed.invalid),
    failed: typed.failed,
    type,
    save,
    handleLeave,
    handleAfter,
    /** Someone else's change holds the draft, not this panel's own save. */
    held: locked && !saving,
    /** Throws away what couldn't be saved, of these fields or of all: the draft's shows again. */
    discard: (keys?: readonly string[]) => {
      kept.drop(place);
      setTyped((now) => {
        const edits = keys === undefined ? {} : without(now.edits, keys);
        return {
          ...nothing,
          overtaken: now.overtaken,
          edits,
          waiting: !isEmpty(edits),
        };
      });
      setTurn((before) => before + 1);
    },
    /** Puts `mine`, typed before in one field, over what someone else wrote there. */
    handleMine: (mine: Texts) => {
      void save(mine);
    },
    handleTheirs: (key: string) => {
      kept.drop(place);
      setTyped((now) => ({ ...now, overtaken: without(now.overtaken, [key]) }));
    },
  };
};

export type Autosave = ReturnType<typeof useAutosave>;

/** What isn't saved, and what to do with it; nothing while all is. */
export const Unsaved = ({
  autosave,
  locked,
  nameOf,
  typedIn,
}: {
  autosave: Autosave;
  locked: boolean;
  /** A field, as its panel names it. */
  nameOf: (key: string) => string;
  /** What `text`, typed in a field someone else changed, says in place of the newest: none where that isn't said in a few plain words. */
  typedIn?: (key: string, text: string) => string | undefined;
}) => {
  const { t } = useLingui();
  const { overtaken, unsaved, failed } = autosave;
  const discard = (
    <Button
      onClick={() => {
        autosave.discard();
      }}
      size="xs"
      type="button"
      variant="outline"
    >
      {t`Discard`}
    </Button>
  );
  return (
    <>
      {Object.entries(overtaken).map(([key, text]) => {
        const field = nameOf(key);
        const typed = typedIn?.(key, text);
        return (
          <Alert key={key} variant="warning">
            <AlertTitle>{t`“${field}” changed while you were typing`}</AlertTitle>
            <AlertDescription>
              {typed === undefined ? (
                t`It shows the newest version. What you typed is still here.`
              ) : (
                <span {...stylex.props(styles.typed)}>
                  {t`You typed “${typed}”.`}
                </span>
              )}
            </AlertDescription>
            <AlertAction>
              <Button
                disabled={locked}
                onClick={() => {
                  autosave.handleMine({ [key]: text });
                }}
                size="xs"
                type="button"
              >
                {t`Use what I typed`}
              </Button>
              <Button
                onClick={() => {
                  autosave.handleTheirs(key);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {t`Keep the newest`}
              </Button>
            </AlertAction>
          </Alert>
        );
      })}
      {failed ? (
        <Alert variant="destructive">
          <AlertTitle>{t`Not saved yet`}</AlertTitle>
          <AlertDescription>
            {t`Your change didn't go through. What you typed is still here.`}
          </AlertDescription>
          <AlertAction>
            <Button
              disabled={locked}
              onClick={() => {
                void autosave.save();
              }}
              size="xs"
              type="button"
            >
              {t`Try again`}
            </Button>
            {discard}
          </AlertAction>
        </Alert>
      ) : null}
      {/* Each field says what is wrong with it, where it is. */}
      {unsaved && !failed ? (
        <div {...stylex.props(styles.unfinished)}>
          <ErrorText>{t`Not saved yet`}</ErrorText>
          {discard}
        </div>
      ) : null}
    </>
  );
};
