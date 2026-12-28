import { appErrors, fileChangesSchema } from "@grasp-os/shared/apps";
import type { DataModelChange } from "@grasp-os/shared/data-model";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { appKind, editableApp } from "../apps.ts";
import {
  dataModelOf,
  operationDetail,
  refuseGeneratedFiles,
} from "../definition.ts";
import { defineInDraft, saveDraftChanges } from "./changes.ts";
import { draftOf } from "./drafted.ts";
import { filesOf } from "./drafts.ts";

// The writes a builder makes to an App's draft themselves, in the editor:
// its files (`writeAppDraft`) and its definition (`defineDraft`), over the
// revision they read, and refused as a chat's agent's are (changes.ts).

/**
 * Writes `changes` (new content by path, or null to delete a file) into
 * App `app`'s draft for `by`, one of its builders, over `revision`, the
 * one they read (`draft.conflict` otherwise), as their own checkpoint,
 * refused as a chat's agent's write is (changes.ts,
 * `saveDraftChanges`): TypeScript fixed and formatted as the lint does
 * safely (`drafts.write`). Its definition changes only through
 * `defineDraft`: a write of a file generated from it is refused
 * (`app.generated_file`). Answers the draft as saved.
 */
export const writeAppDraft = async (
  env: Env,
  by: Identity,
  app: unknown,
  revision: number,
  input: unknown
): Promise<Draft> => {
  const found = await editableApp(env, by, app);
  const changes = appErrors.parse("app.invalid", fileChangesSchema, input);
  refuseGeneratedFiles(Object.keys(changes));
  const draft = await draftOf(env, found.id);
  if (draft.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  // It waits for its gate as any write does (drafted.ts `saveDraft`);
  // the editor shows what the preview then shows, not what the gate found.
  const { gate: _gate, ...saved } = await saveDraftChanges(
    env,
    { by, detail: { files: Object.keys(changes).length } },
    found,
    { draft, files: await filesOf(env, appKind, found.id, draft), changes }
  );
  return saved;
};

/**
 * Changes the definition in App `app`'s draft by `operation`, by `by`
 * themselves, as a chat's agent's definition tools do (changes.ts,
 * `defineInDraft`), or writes it whole (`setDefinition`), audited as
 * theirs: only while they build the App and it isn't archived, and over
 * `revision`, the one they read (`draft.conflict` otherwise), as
 * `writeAppDraft`. With `preview`, saves nothing: what it would make of
 * the model, and the plan, to show before it is made.
 */
export const defineDraft = async (
  env: Env,
  by: Identity,
  app: unknown,
  revision: unknown,
  operation: unknown,
  preview = false
): Promise<DataModelChange> => {
  const found = await editableApp(env, by, app);
  const read = draftErrors.parse("draft.invalid", z.int().min(0), revision);
  const defined = await defineInDraft(
    env,
    by,
    found,
    operation,
    async (draft, files, changes, definition) => {
      if (preview) {
        return draft.revision;
      }
      const { revision: left } = await saveDraftChanges(
        env,
        { by, detail: operationDetail(operation) },
        found,
        { draft, files, changes, definition }
      );
      return left;
    },
    { revision: read, whole: true }
  );
  return defined.ok
    ? {
        ok: true,
        model: dataModelOf(defined.definition),
        plan: defined.plan,
        change: defined.change,
        revision: defined.saved,
      }
    : defined;
};
