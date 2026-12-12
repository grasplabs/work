import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { useRef, useState } from "react";

import { CoreDroppedError, changeFailureText } from "../core-dropped-error.ts";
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
 * Why the last change didn't go through: written meanwhile, refused, or
 * the step it changes is gone from the draft. `retry` says whether it can
 * be made again on the draft as it now is: never an undo or a redo, whose
 * text was the draft's before someone else wrote it.
 */
export type EditFailure =
  | { kind: "conflict"; change: DraftChange; retry: boolean }
  | { kind: "failed"; text: string; change: DraftChange; retry: boolean }
  | { kind: "gone"; change: DraftChange; retry: false };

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
const later = (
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
 * `change` made from `source`, or none when it can't be (the step it
 * changes is no longer there). Outside the hook, as the React Compiler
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
  const [failure, setFailure] = useState<EditFailure | null>(null);
  const [history, setHistory] = useState<History>(none);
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
      : later(saved, draft);
  // Someone else wrote it since the page's own last change: its history
  // would undo theirs.
  const own = history.at === current.revision;

  /** Saves `source` over `from`; whether it went through. */
  const save = async (
    from: WorkflowDraft,
    source: string,
    change: DraftChange,
    retry = true
  ): Promise<WorkflowDraft | undefined> => {
    if (store === undefined) {
      return undefined;
    }
    const result = await settle(
      async () => await store.edit({ revision: from.revision, source })
    );
    if (result.ok) {
      setFailure(null);
      setSaved((before) => later(before, result.value));
      return result.value;
    }
    setFailure(
      isConflict(result.error)
        ? { kind: "conflict", change, retry }
        : {
            kind: "failed",
            text: changeFailureText(result.error),
            change,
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
    change: DraftChange
  ): Promise<Made> => {
    const next = attempt(change, from.source);
    if (next === undefined) {
      // A change of a step no longer there: someone deleted it meanwhile.
      setFailure({ kind: "gone", change, retry: false });
      return { ok: false };
    }
    if (next.source === from.source) {
      setFailure(null);
      return { ok: true };
    }
    const written = await save(from, next.source, change);
    if (written === undefined) {
      return { ok: false };
    }
    setHistory((before) => ({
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
      setFailure((before) =>
        before === null
          ? before
          : {
              kind: "failed",
              text: changeFailureText(result.error),
              change: before.change,
              retry: before.retry,
            }
      );
      return undefined;
    }
    setSaved((before) => later(before, result.value));
    return later(current, result.value);
  };

  /** Steps through the page's own changes: back (`undo`) or on (`redo`). */
  const step = async (way: "undo" | "redo"): Promise<void> => {
    const from = current;
    const target = way === "undo" ? history.past.at(-1) : history.future.at(-1);
    if (!own || target === undefined) {
      return;
    }
    const back: DraftChange = () => ({ source: target });
    const written = await save(from, target, back, false);
    if (written === undefined) {
      return;
    }
    setHistory((before) =>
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
    canUndo: own && history.past.length > 0,
    canRedo: own && history.future.length > 0,
    /** Makes `change` from the draft as it is: whether it went through, and the step it made. */
    change: async (change: DraftChange): Promise<Made> =>
      await only({ ok: false }, async () => await make(current, change)),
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
          : await make(fresh, held.change);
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
     * Drops the change that didn't go through, and shows the draft as it
     * now is: the page's undo and redo are stale on it.
     */
    refresh: async () => {
      await only(undefined, async () => {
        const fresh = await reread();
        if (fresh !== undefined) {
          setFailure(null);
          setHistory(none);
        }
      });
    },
  };
};

export type WorkflowEditing = ReturnType<typeof useWorkflowEditing>;
