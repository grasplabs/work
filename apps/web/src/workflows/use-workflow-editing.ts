import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { useRef, useState } from "react";

import {
  CoreDroppedError,
  changeFailureText,
} from "../core/core-dropped-error.ts";
import { isConflict } from "../drafts/publish-errors.ts";
import type { Settled } from "../drafts/publish-errors.ts";

// A builder's own changes to a workflow's draft, from its canvas and its
// step's panel: each a change of the draft's whole text
// (workflow-edit.ts), saved as the draft's next revision over the one it
// was made from (`workflowResources.edit`), one at a time, so no change
// is ever made from a text that is no longer the draft's. When someone
// (Grasp's chat) wrote it meanwhile, core refuses (`draft.conflict`): the
// change is kept, to make again from the draft as it now is, or dropped.
// Undo and redo step back and forth through this page's own changes,
// while nobody else has written it since.

/** A change of the draft's text: the next text from `source`, and the step it made, if one. */
export type DraftChange = (source: string) => {
  source: string;
  made?: string;
};

/**
 * What a change is of, where another of it takes its place: one made again
 * by hand, or put right, leaves nothing of the first to try again.
 */
export interface ChangeOf {
  /** A panel's place (autosave.tsx), or a name of its own. */
  what: string;
  /** Its panel keeps what was typed, to save again or throw away there. */
  inPanel: boolean;
}

/**
 * Why a change didn't go through: written meanwhile, refused, or
 * its target changed in the draft. `retry` says whether it can
 * be made again on the draft as it now is: never an undo or a redo, whose
 * text was the draft's before someone else wrote it.
 */
export type EditFailure = {
  change: DraftChange;
  of?: ChangeOf | undefined;
} & (
  | { kind: "conflict"; retry: boolean }
  | { kind: "failed"; text: string; retry: boolean }
  | { kind: "changed"; retry: false }
);

/** Whether `next` takes the place of the change `failure` is of: that one again, or another of the same. */
const replaces = (
  { change, of }: EditFailure,
  next: Pick<EditFailure, "change" | "of">
): boolean =>
  change === next.change ||
  (of !== undefined &&
    of.what === next.of?.what &&
    of.inPanel === next.of.inPanel);

/** Whether `failure` still says something, with only the panels at `places` holding what was typed. */
const isKept = (
  { of, retry }: EditFailure,
  places: ReadonlySet<string>
): boolean => !retry || of?.inPanel !== true || places.has(of.what);

/** An undo or a redo: the next takes its place. */
const history: ChangeOf = { what: "history", inPanel: false };

/**
 * Where the draft is kept: core's `workflowResources.edit` and `draft`
 * for the workflow, as the page reaches them.
 */
export interface DraftStore {
  /** Saves `source` over `revision`; `draft.conflict` once it moved. */
  edit: (input: { revision: number; source: string }) => Promise<WorkflowDraft>;
  /** The draft as it now is. */
  read: () => Promise<WorkflowDraft>;
}

/** `run`'s answer, or why it failed. Outside the hook, as the React Compiler can't compile `try`. */
const settle = async <T>(run: () => Promise<T>): Promise<Settled<T>> => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
};

/** What a change came to: whether it went through, and the step it made, if one. */
export interface Made {
  ok: boolean;
  made?: string;
}

/**
 * `run`, unless one is running already (`flag`): the page saves one change
 * at a time, however fast it is asked. `fallback` answers a refused one.
 * Outside the hook, as the React Compiler can't compile `try`.
 */
const exclusive = async <T>(
  flag: { current: boolean },
  onBusy: (busy: boolean) => void,
  fallback: T,
  run: () => Promise<T>
): Promise<T> => {
  if (flag.current) {
    return fallback;
  }
  flag.current = true;
  onBusy(true);
  try {
    return await run();
  } finally {
    flag.current = false;
    onBusy(false);
  }
};

/** How many of its own changes the page can step back through. */
const HISTORY = 50;

/** Of `held` and `next`, the one at the later revision. */
export const laterDraft = (
  held: WorkflowDraft | undefined,
  next: WorkflowDraft
): WorkflowDraft =>
  held !== undefined && held.revision > next.revision ? held : next;

/** What the page's undo and redo step through: texts, at the revision they hold for. */
interface History {
  /** The revision of the draft the page saved last: a later one is someone else's. */
  at: number;
  past: string[];
  future: string[];
}

const none: History = { at: -1, past: [], future: [] };

/**
 * `change` made from `source`, or none when it can't be (its target
 * has changed or disappeared). Outside the hook, as the React Compiler
 * can't compile `try`.
 */
const attempt = (
  change: DraftChange,
  source: string
): ReturnType<DraftChange> | undefined => {
  try {
    return change(source);
  } catch {
    return undefined;
  }
};

/**
 * A workflow's draft as its builder changes it, in `store`: `draft`, the
 * page's latest, or the one the builder's own change saved, whichever is
 * later; and the ways to change it.
 */
export const useWorkflowEditing = (
  store: DraftStore | undefined,
  draft: WorkflowDraft
) => {
  const [saved, setSaved] = useState<WorkflowDraft>();
  const [saving, setSaving] = useState(false);
  // Every change that didn't go through, oldest first: another that does
  // says nothing of them, so each stays until it is made again, put right,
  // thrown away or dropped by Refresh.
  const [failures, setFailures] = useState<readonly EditFailure[]>([]);
  // The one said: first what can be made again, which Refresh would drop.
  const failure = failures.find(({ retry }) => retry) ?? failures[0] ?? null;
  const [steps, setSteps] = useState<History>(none);
  // Set as a save starts, before React draws it: a second press can't
  // start another from the same revision.
  const inFlight = useRef(false);
  const only = async <T>(fallback: T, run: () => Promise<T>): Promise<T> =>
    await exclusive(inFlight, setSaving, fallback, run);
  // At one revision the text is the same: a check that drew it wins over
  // one that couldn't run, read again by `check`.
  const current =
    saved?.revision === draft.revision &&
    saved.diagram !== null &&
    draft.diagram === null
      ? saved
      : laterDraft(saved, draft);
  // Someone else wrote it since the page's own last change: its history
  // would undo theirs.
  const own = steps.at === current.revision;

  /** `next` went through: nothing is left of it to try again. */
  const went = (next: Pick<EditFailure, "change" | "of">): void => {
    setFailures((before) => before.filter((each) => !replaces(each, next)));
  };
  /** `next` didn't go through: said in the place of the one it replaces, else after the others. */
  const fail = (next: EditFailure): void => {
    setFailures((before) => {
      const at = before.findIndex((each) => replaces(each, next));
      return at === -1 ? [...before, next] : before.with(at, next);
    });
  };

  /** Saves `source` over `from`; whether it went through. */
  const save = async (
    from: WorkflowDraft,
    source: string,
    made: Pick<EditFailure, "change" | "of">,
    retry = true
  ): Promise<WorkflowDraft | undefined> => {
    if (store === undefined) {
      return undefined;
    }
    const result = await settle(
      async () => await store.edit({ revision: from.revision, source })
    );
    if (result.ok) {
      went(made);
      setSaved((before) => laterDraft(before, result.value));
      return result.value;
    }
    fail(
      isConflict(result.error)
        ? { ...made, kind: "conflict", retry }
        : {
            ...made,
            kind: "failed",
            text: changeFailureText(result.error),
            // A dropped connection may have saved it already: made again,
            // an insert or a duplicate would land twice. Refresh shows
            // whether it did.
            retry: retry && !(result.error instanceof CoreDroppedError),
          }
    );
    return undefined;
  };

  /** Makes `change` from `from`, the draft as it is: whether it went through, and the step it made, if one. */
  const make = async (
    from: WorkflowDraft,
    change: DraftChange,
    of?: ChangeOf
  ): Promise<Made> => {
    const next = attempt(change, from.source);
    if (next === undefined) {
      // A fresh edit is needed once the original target has changed.
      fail({ kind: "changed", change, of, retry: false });
      return { ok: false };
    }
    if (next.source === from.source) {
      went({ change, of });
      return { ok: true };
    }
    const written = await save(from, next.source, { change, of });
    if (written === undefined) {
      return { ok: false };
    }
    setSteps((before) => ({
      at: written.revision,
      past: [
        ...(before.at === from.revision ? before.past : []),
        from.source,
      ].slice(-HISTORY),
      future: [],
    }));
    return { ok: true, made: next.made };
  };

  /** The draft as it now is, read again. */
  const reread = async (): Promise<WorkflowDraft | undefined> => {
    if (store === undefined) {
      return undefined;
    }
    const result = await settle(async () => await store.read());
    if (!result.ok) {
      if (failure !== null) {
        fail({
          kind: "failed",
          text: changeFailureText(result.error),
          change: failure.change,
          of: failure.of,
          retry: failure.retry,
        });
      }
      return undefined;
    }
    setSaved((before) => laterDraft(before, result.value));
    return laterDraft(current, result.value);
  };

  /** Steps through the page's own changes: back (`undo`) or on (`redo`). */
  const step = async (way: "undo" | "redo"): Promise<void> => {
    const from = current;
    const target = way === "undo" ? steps.past.at(-1) : steps.future.at(-1);
    if (!own || target === undefined) {
      return;
    }
    const back: DraftChange = () => ({ source: target });
    const written = await save(
      from,
      target,
      { change: back, of: history },
      false
    );
    if (written === undefined) {
      return;
    }
    setSteps((before) =>
      way === "undo"
        ? {
            at: written.revision,
            past: before.past.slice(0, -1),
            future: [...before.future, from.source],
          }
        : {
            at: written.revision,
            past: [...before.past, from.source],
            future: before.future.slice(0, -1),
          }
    );
  };

  return {
    /** The draft, as the builder last saved it or anyone wrote it later. */
    draft: current,
    saving,
    failure,
    failures,
    canUndo: own && steps.past.length > 0,
    canRedo: own && steps.future.length > 0,
    /** Makes `change`, one `of` something or not, from the draft as it is: whether it went through, and the step it made. */
    change: async (change: DraftChange, of?: ChangeOf): Promise<Made> =>
      await only({ ok: false }, async () => await make(current, change, of)),
    /**
     * Forgets what can be tried again of every panel but those at `places`,
     * which still hold what was typed: the others' was thrown away.
     */
    keepPanels: (places: ReadonlySet<string>): void => {
      setFailures((before) =>
        before.every((each) => isKept(each, places))
          ? before
          : before.filter((each) => isKept(each, places))
      );
    },
    undo: async () => {
      await only(undefined, async () => {
        await step("undo");
      });
    },
    redo: async () => {
      await only(undefined, async () => {
        await step("redo");
      });
    },
    /** Makes the change that didn't go through again, from the draft as it now is. */
    retry: async (): Promise<Made> => {
      const held = failure;
      if (held === null || !held.retry) {
        return { ok: false };
      }
      return await only({ ok: false }, async () => {
        const fresh = await reread();
        return fresh === undefined
          ? { ok: false }
          : await make(fresh, held.change, held.of);
      });
    },
    /**
     * Reads the draft again, which core checks at each read: for a draft
     * whose check couldn't run (`uncheckedProblemCode`). Its undo and redo
     * stay.
     */
    check: async () => {
      await only(undefined, async () => {
        await reread();
      });
    },
    /**
     * Drops what didn't go through, and shows the draft as it now is: the
     * page's undo and redo are stale on it. `onFresh` drops, at once with
     * it, what else was asked for on the draft as it was.
     */
    refresh: async (onFresh: () => void) => {
      await only(undefined, async () => {
        const fresh = await reread();
        if (fresh !== undefined) {
          setFailures([]);
          setSteps(none);
          onFresh();
        }
      });
    },
  };
};

export type WorkflowEditing = ReturnType<typeof useWorkflowEditing>;
