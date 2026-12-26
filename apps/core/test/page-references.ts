import { serverFunctionsIn } from "@grasp-os/runtime/definition";
import { generateModules } from "@grasp-os/runtime/host";
import type { AppManifest } from "@grasp-os/runtime/host";

import {
  pageModulesOf,
  withReferencesText,
} from "../src/apps/drafts/references.ts";

// The references an App's pages import as `@server/_generated/api`, for
// tests that build pages themselves: what a seal generates them from
// (apps/versions/releases.ts) and a draft's gate (apps/drafts/gate.ts), from the manifest
// its server code registers.

/**
 * `files` with the references their pages import as
 * `@server/_generated/api`, generated from the manifest `manifestOf`
 * reads (src/apps/drafts/references.ts `withReferencesText`).
 */
export const withReferencesFrom = async (
  files: Record<string, string>,
  manifestOf: () => Promise<AppManifest>
): Promise<Record<string, string>> =>
  await withReferencesText(files, async () =>
    pageModulesOf(
      await generateModules(await manifestOf(), serverFunctionsIn(files))
    )
  );
