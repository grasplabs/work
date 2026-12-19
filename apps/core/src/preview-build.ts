import type { PreviewRefresh } from "@grasp-os/shared/chat";
import { buildFailed as codeBuildFailed } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";

import { versionPages } from "./builds.ts";
import type { BuiltPage } from "./builds.ts";
import { withReferencesText } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import { forgetManifests } from "./packages/build.ts";
import { PackageFileGoneError } from "./packages/files.ts";
import {
  packageAssetNames,
  packageFileNames,
  pageCss,
  previewFrame,
  previewPackageFiles,
  stageFrame,
} from "./page-frame.ts";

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
 * its import map names, its packages' files by the name its import map
 * points each at (`packages`), its CSS with its packages' stylesheets
 * (`css`), both as `stagedPreview` answers them, its pages' addresses,
 * whether its calls read sample data (`readsSamples`), and the App's
 * version it is of, when it shows one (`PreviewRefresh.appVersion`).
 */
export const refreshOf = (
  revision: number,
  { code, pages }: Pick<BuiltPage, "code" | "pages">,
  appVersion: number | undefined,
  {
    packages,
    css,
    sampleData,
  }: {
    packages: Readonly<Record<string, string>>;
    css: string;
    sampleData: boolean;
  }
): PreviewRefresh => ({
  revision,
  entry: code.addresses[code.entry] ?? "",
  modules: Object.fromEntries(
    Object.entries(code.modules).map(([name, text]) => [
      code.addresses[name] ?? "",
      encoder.encode(text).byteLength,
    ])
  ),
  css,
  // Every file of the kit, each the hash of its bytes: a release of the
  // kit changes what a name holds, and a frame's import map, fixed once it
  // loaded, holds the old.
  kit: [...new Set(Object.values(code.kit))],
  kitOpened: Object.keys(code.kitCode).filter(
    (file) => !code.lazyKit.includes(file)
  ).length,
  // Each file of the App's packages by the name the frame's import map
  // points its address at, which carries its SHA-256, the map's integrity
  // for it (page-frame.ts `pageFrameResponse`).
  packages: { ...packages },
  pages: [...pages],
  sampleData,
  ...(appVersion === undefined ? {} : { appVersion }),
});

/** Whether `error` says code didn't build, by its code (`codeBuildFailed`). */
export const buildFailed = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  codeBuildFailed(error.code);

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
 * (`previewFrame`, `stageFrame`): its frame's artifact, whether it was
 * staged now, as none before had, the name each of its package files
 * is served under (`packageFileNames`), named once for both, and its CSS
 * as its frame puts it in place (`pageCss`). Only the
 * draft as it is now takes updates (`updates`), and only its frame's
 * policy allows them: one opened read-only stays as it was, staged apart
 * from the draft's writes. One that takes them is told to `staging`
 * first, with its App modules' addresses and its package files' marks
 * (`packageAssetNames`), so the App's object names whatever of it gets
 * staged.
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
): Promise<{
  artifact: string;
  staged: boolean;
  packages: Record<string, string>;
  css: string;
}> => {
  const { scope, artifact } = await previewFrame(id, built.artifact, {
    updates,
  });
  const named = await previewPackageFiles(env, built.code, id, scope);
  staging?.(artifact, [
    ...Object.keys(built.code.modules).map(
      (name) => built.code.addresses[name] ?? ""
    ),
    ...packageAssetNames(built.code.packages),
  ]);
  const staged = await stageFrame(env, artifact, built.code, {
    app: id,
    scope,
    packagesManifest: built.packagesManifest,
    named,
  });
  return {
    artifact,
    staged,
    packages: packageFileNames(named, built.code.packageGraph),
    css: pageCss(named, scope, built.code.css),
  };
};

/**
 * What `attempt` (a build of a preview, whose references inspect its
 * server code, which loads the App's packages' files; its staging names
 * them and reads none) answers, made once more where a file of the App's
 * packages was gone as it was read (`PackageFileGoneError`): the
 * manifest that named it forgotten first (packages/build.ts
 * `forgetManifests`), so the build asks the builder again, which puts the
 * file again. A file gone again is thrown as it is, its manifest
 * forgotten too: the preview couldn't be built now, which is never the
 * App's own doing.
 */
export const withPackageFileRetry = async <T>(
  env: Env,
  attempt: () => Promise<T>
): Promise<T> => {
  for (let tries = 1; ; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- once more at most, after the first failed
      return await attempt();
    } catch (error) {
      if (!(error instanceof PackageFileGoneError)) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      await forgetManifests(env, error.manifests);
      if (tries === 2) {
        throw error;
      }
    }
  }
};
