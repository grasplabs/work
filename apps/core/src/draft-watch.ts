import { SubjectDraftObject } from "./apps/drafts/subject-draft-object.ts";
import { workflowKind } from "./workflow-versions.ts";

/**
 * A workflow's draft object, named `workflow:<id>`. Its class keeps its
 * old name: renaming a Durable Object class takes a migration
 * (`renamed_classes` in wrangler.jsonc) that moves every object's storage.
 */
export class DraftWatch extends SubjectDraftObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      kind: "workflow",
      versions: (objectEnv, id) => ({
        files: async (version) =>
          await workflowKind.versionFiles(objectEnv, id, version),
        definition: async (version) =>
          await workflowKind.versionDefinition(objectEnv, id, version),
      }),
      gone: "The workflow is gone.",
    });
  }
}
