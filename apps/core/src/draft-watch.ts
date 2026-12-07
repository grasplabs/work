import { SubjectDraftObject } from "./subject-draft-object.ts";
import { workflowKind } from "./workflow-resources.ts";

/** A workflow's draft object, named `workflow:<id>`. */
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
