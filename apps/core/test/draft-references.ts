import { symbolicModules } from "@grasp-os/runtime/host";
import type { AppId } from "@grasp-os/shared/ids";

import {
  inspectDraft,
  pageModulesOf,
  withReferencesFrom,
  withReferencesText,
} from "../src/draft-references.ts";

/**
 * `files` with the references their own server code generates, from its
 * inspection, as a test builds a draft's pages outside its App's gate
 * (app-gate.ts, which builds against the draft's seal); while that server
 * code doesn't register, with the stand-ins inspection loads, and
 * `standIn` says so.
 */
export const withDraftReferences = async (
  env: Env,
  app: AppId,
  files: Record<string, string>
): Promise<{ files: Record<string, string>; standIn: boolean }> => {
  const inspected = await inspectDraft(env, app, files, { profile: "preview" });
  if ("manifest" in inspected) {
    return {
      files: await withReferencesFrom(
        files,
        async () => await Promise.resolve(inspected.manifest)
      ),
      standIn: false,
    };
  }
  return {
    files: await withReferencesText(
      files,
      async () => await Promise.resolve(pageModulesOf(symbolicModules()))
    ),
    standIn: true,
  };
};
