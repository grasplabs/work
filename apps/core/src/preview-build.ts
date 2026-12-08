import type { PreviewRefresh } from "@grasp-os/shared/chat";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { draftSealFailures } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";

import { withReferencesText } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import { forgetManifests } from "./packages/build.ts";
import { PackageFileGoneError } from "./packages/files.ts";
import { previewFrame, stageFrame } from "./page-frame.ts";
import { versionPages } from "./pages.ts";
import type { BuiltPage } from "./pages.ts";

// A preview's build (GRA-1665): its pages built against the references
// their server code generates, and staged where its frame loads them
// (page-frame.ts). The draft as it is now is built once per change by its
// App's gate, in the App's object, which keeps what passed for every open
// and update (app-gate.ts, app-preview.ts, preview-results.ts); a
// checkpoint or a version opened read-only is built as it is asked
// (app-preview-rpc.ts).

const encoder = new TextEncoder();

/**
 * What the open frame of a preview imports of `built`, a build of its
 * draft at `revision` (@grasp-os/runtime's preview-runtime.ts): its route
 * tree's module, by address, the App's modules it loads, the kit's files
 * its import map names, its packages' files by the SHA-256 it names, and the App's version it is of, when it shows one
 * (`PreviewRefresh.appVersion`).
 */
export const refreshOf = (
  revision: number,
  { code }: Pick<BuiltPage, "code">,
  appVersion: number | undefined
): PreviewRefresh => ({
  revision,
  entry: code.addresses[code.entry] ?? "",
  modules: Object.fromEntries(
    Object.entries(code.modules).map(([name, text]) => [
      code.addresses[name] ?? "",
      encoder.encode(text).byteLength,
    ])
  ),
  css: code.css,
  // Every file of the kit, each the hash of its bytes: a release of the
  // kit changes what a name holds, and a frame's import map, fixed once it
  // loaded, holds the old.
  kit: [...new Set(Object.values(code.kit))],
  kitOpened: Object.keys(code.kitCode).filter(
    (file) => !code.lazyKit.includes(file)
  ).length,
  // Each file of the App's packages by the SHA-256 the frame's import map
  // names as its integrity (page-frame.ts `pageFrameResponse`).
  packages: Object.fromEntries(
    Object.entries(code.packages).map(([address, { sha256 }]) => [
      address,
      sha256,
    ])
  ),
  ...(appVersion === undefined ? {} : { appVersion }),
});

/**
 * Whether `error` says code didn't build: its pages
 * (`page.build_failed`), or its server code (`draftSealFailures`).
 */
export const buildFailed = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  (error.code === "page.build_failed" || draftSealFailures.has(error.code));

/**
 * The pages of a preview's `files`, built for its frame alone, with the
 * references `references` reads (`draftReferences`) when they import
 * them: every import boundary held, without the class checks and the
 * type check, which the draft's gate has (app-gate.ts), and without
 * anything of the gate's records. What a checkpoint or a version opened
 * read-only shows, as it was whatever today's checks say of it.
 * `page.not_found` for files with no pages.
 */
export const previewBuild = async (
  env: Env,
  id: AppId,
  {
    files,
    references,
  }: {
    files: Map<string, string>;
    references: () => Promise<PageModules | null>;
  }
): Promise<BuiltPage> =>
  await versionPages(
    env,
    await withReferencesText(
      Object.fromEntries(files),
      async () => (await references()) ?? undefined
    ),
    null,
    id,
    "preview"
  );

/**
 * `built`, a build of App `id`'s preview, staged where its frame loads it
 * (`previewFrame`, `stageFrame`): its frame's artifact, and whether it
 * was staged now, as none before had. Only the draft as it is now takes
 * updates (`updates`), and only its frame's policy allows them: one
 * opened read-only stays as it was, staged apart from the draft's writes.
 * One that takes them is told to `staging` first, with its App modules'
 * addresses, so the App's object names whatever of it gets staged.
 */
export const stagedPreview = async (
  env: Env,
  id: AppId,
  built: BuiltPage,
  {
    updates,
    staging,
  }: {
    updates: boolean;
    staging?: (artifact: string, modules: readonly string[]) => void;
  }
): Promise<{ artifact: string; staged: boolean }> => {
  const { scope, artifact } = await previewFrame(id, built.artifact, {
    updates,
  });
  staging?.(artifact, [
    ...Object.keys(built.code.modules).map(
      (name) => built.code.addresses[name] ?? ""
    ),
    // Its packages' files, staged beside its modules in its scope.
    ...Object.keys(built.code.packages),
  ]);
  try {
    const staged = await stageFrame(env, artifact, built.code, {
      app: id,
      preview: true,
      scope,
    });
    return { artifact, staged };
  } catch (error) {
    if (!(error instanceof PackageFileGoneError)) {
      throw error;
    }
    // A file of its packages gone from where core keeps them: the manifest
    // its build read it by goes too, so the next build asks the builder
    // again, which puts it again. Not staged now.
    await forgetManifests(env, [built.packagesManifest]);
    throw dependencyErrors.create("dependency.unchecked");
  }
};
