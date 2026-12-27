// @vitest-environment happy-dom
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { documentOf, topSteps } from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { insertAction } from "./insert-action.ts";
import { useWorkflowEditing } from "./use-workflow-editing.ts";
import type { DraftStore, WorkflowEditing } from "./use-workflow-editing.ts";
import { deleteStep } from "./workflow-edit.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("a page's own changes", () => {
  beforeAll(async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    await loadExpressionParser();
  });

  it("undoes a delete whole: the step, and what was declared for it alone", async () => {
    let draft: WorkflowDraft = {
      source: JSON.stringify({ steps: [] }, null, 2),
      revision: 1,
      problems: [],
      diagram: null,
    };
    const store: DraftStore = {
      read: async () => await Promise.resolve(draft),
      edit: async ({ revision, source }) => {
        draft = { ...draft, source, revision: revision + 1 };
        return await Promise.resolve(draft);
      },
    };
    let editing: WorkflowEditing | undefined;
    const Editor = ({
      onEditing,
    }: {
      onEditing: (now: WorkflowEditing) => void;
    }) => {
      onEditing(useWorkflowEditing(store, draft));
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <Editor
          onEditing={(now) => {
            editing = now;
          }}
        />
      );
      await Promise.resolve();
    });
    const does = async (run: (now: WorkflowEditing) => Promise<unknown>) => {
      await act(async () => {
        if (editing !== undefined) {
          await run(editing);
        }
      });
      return draft.source;
    };
    const added = await does(
      async (now) =>
        await now.change((source) => ({
          source: insertAction(
            source,
            { ...topSteps, index: 0 },
            { kind: "decide" },
            i18n
          ).source,
        }))
    );
    const deleted = await does(
      async (now) =>
        await now.change((source) => ({
          source: deleteStep(source, "/steps/0"),
        }))
    );
    const undone = await does(async (now) => {
      await now.undo();
    });
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });

    expect({ deleted: documentOf(deleted), undone }).toStrictEqual({
      deleted: { steps: [] },
      undone: added,
    });
    expect(documentOf(added).bindings).toStrictEqual({
      decisions: { approval: { contract: "grasp/approval" } },
    });
  });
});
