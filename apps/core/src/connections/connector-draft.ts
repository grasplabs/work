import { SubjectDraftObject } from "../apps/drafts/subject-draft-object.ts";
import { connectorKind } from "./client-connectors.ts";

/**
 * A client connector's draft object, named `connector:<id>`
 * (apps/drafts/subject-draft-object.ts): its draft, written as an App's is, and
 * the pages that follow it.
 */
export class ConnectorDraft extends SubjectDraftObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      kind: "connector",
      versions: (objectEnv, id) => ({
        files: async (version) =>
          await connectorKind.versionFiles(objectEnv, id, version),
        definition: async (version) =>
          await connectorKind.versionDefinition(objectEnv, id, version),
      }),
      gone: "The connector is gone.",
    });
  }
}
