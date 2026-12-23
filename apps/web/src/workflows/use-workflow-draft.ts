import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { useEffect, useState } from "react";

import { isTransient, retrying } from "../core.ts";
import type { Worked } from "../drafts/publish-review.ts";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";

// A workflow's draft as its page shows it, for its builders
// (`workflowResources.draft`: its text, what keeps it from publishing, its
// diagram): one copy, at the latest revision any read brought. The page's
// own read, and a read again each time the shared draft moves past it
// (drafts/use-draft.ts, which core tells of each write: Grasp's chat
// writes it), so the Flow draws the latest. What a save on the page got back
// is that draft already (`hold`), and is never read again for it. A read
// that fails is made again a few times; then the page says it is behind
// (`failed`), and reads again once asked (`again`) or at the next write.

/** The pauses before a read of the draft that failed is made again. */
const againMs = [1000, 2000, 4000] as const;

/** Of `held` and `next`, the one at the later revision. */
const later = (
  held: WorkflowDraft | undefined,
  next: WorkflowDraft
): WorkflowDraft =>
  held !== undefined && held.revision > next.revision ? held : next;

/**
 * Workflow `workflow`'s draft: the page's read (`loaded`), or a later one,
 * read again once the shared draft is at `revision` past it.
 */
const useWorkflowDraft = (
  workflow: string,
  loaded: Loaded<WorkflowDraft> | undefined,
  revision: number | undefined
): {
  draft: WorkflowDraft | undefined;
  /** Takes the draft as core gave it for a save or a read of the page's own. */
  hold: (draft: WorkflowDraft) => void;
  /** The shared draft is past this one, which couldn't be read again. */
  failed: boolean;
  /** Reads it again, if it failed. */
  again: () => void;
} => {
  const core = useCore();
  const [held, setHeld] = useState<WorkflowDraft>();
  /** The revision it couldn't be read for, until it is asked again. */
  const [missed, setMissed] = useState<number>();
  const read = loaded?.state === "ready" ? loaded.data : undefined;
  const draft = read === undefined ? held : later(held, read);
  const at = draft?.revision;
  const behind = revision !== undefined && (at === undefined || revision > at);
  const failed = behind && missed === revision;
  useEffect(() => {
    if (!behind || failed) {
      return () => {
        // Nothing to read: the page holds this revision already, or
        // couldn't read it.
      };
    }
    let left = false;
    const reread = async (): Promise<void> => {
      try {
        const next = await retrying(
          async () =>
            await core.withSession(
              async (session) =>
                await session.workflowResources.draft(workflow),
              undefined,
              { repeatable: true }
            ),
          againMs,
          (error) => !left && isTransient(error)
        );
        if (!left) {
          setHeld((before) => later(before, next));
          setMissed(next.revision < revision ? revision : undefined);
        }
      } catch {
        if (!left) {
          setMissed(revision);
        }
      }
    };
    void reread();
    return () => {
      left = true;
    };
  }, [core, workflow, revision, behind, failed]);
  return {
    draft,
    hold: (next) => {
      setHeld((before) => later(before, next));
    },
    failed,
    again: () => {
      setMissed(undefined);
    },
  };
};

/**
 * The draft on the canvas, the latest the page has, with how it stands
 * against the one Publish takes (`worked`): `onFlow` shows the canvas, where
 * what isn't saved yet was typed.
 */
export const useCanvasDraft = (
  workflow: string,
  loaded: Loaded<WorkflowDraft> | undefined,
  revision: number | undefined,
  onFlow: () => void
) => {
  const {
    draft: latest,
    hold,
    failed,
    again: readLatest,
  } = useWorkflowDraft(workflow, loaded, revision);
  const [unsaved, setUnsaved] = useState<Unsaved>();
  const worked: Worked = {
    revision: latest?.revision,
    failed,
    unsaved:
      unsaved === undefined
        ? undefined
        : {
            state: unsaved.state,
            onShow: () => {
              onFlow();
              unsaved.onShow();
            },
          },
  };
  return { latest, hold, readLatest, worked, handleUnsaved: setUnsaved };
};
