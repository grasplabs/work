import type { PreviewRefresh } from "@grasp-os/shared/chat";
import { draftSealFailures } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";

import { withReferencesText } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import { forgetManifests } from "./packages/build.ts";
import { PackageFileGoneError } from "./packages/files.ts";
import {
  packageFileNames,
  previewFrame,
  previewPackageFiles,
  stageFrame,
} from "./page-frame.ts";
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
 * its import map names, its packages' files by the name its import map
 * points each at (`packages`, as `stagedPreview` answers them), and the
 * App's version it is of, when it shows one (`PreviewRefresh.appVersion`).
 */
export const refreshOf = (
  revision: number,
  { code }: Pick<BuiltPage, "code">,
  appVersion: number | undefined,
  packages: Readonly<Record<string, string>>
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
  // Each file of the App's packages by the name the frame's import map
  // points its address at, which carries its SHA-256, the map's integrity
  // for it (page-frame.ts `pageFrameResponse`).
  packages: { ...packages },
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
 * What the App's object tells a build of its preview as it stages it: the
 * round of its recovery from a package file found gone
 * (app-preview.ts `packageFilesGone`), which its frame and its package
 * files' names carry (page-frame.ts `recoveryPlace`), and whom to tell its
 * frame's artifact and its App modules' addresses first, so the object
 * names whatever of it gets staged.
 */
export interface Staging {
  round: number;
  note: (artifact: string, modules: readonly string[]) => void;
}

/**
 * `built`, a build of App `id`'s preview, staged where its frame loads it
 * (`previewFrame`, `stageFrame`): its frame's artifact, whether it was
 * staged now, as none before had, and the name each of its package files
 * is served under (`packageFileNames`), named once for both. Only the
 * draft as it is now takes updates (`updates`), and only its frame's
 * policy allows them: one opened read-only stays as it was, staged apart
 * from the draft's writes. One that takes them is staged as `staging`
 * says (`Staging`).
 */
export const stagedPreview = async (
  env: Env,
  id: AppId,
  built: BuiltPage,
  { updates, staging }: { updates: boolean; staging?: Staging }
): Promise<{
  artifact: string;
  staged: boolean;
  packages: Record<string, string>;
}> => {
  const round = staging?.round ?? 0;
  const { scope, artifact } = await previewFrame(id, built.artifact, {
    updates,
    round,
  });
  staging?.note(
    artifact,
    Object.keys(built.code.modules).map(
      (name) => built.code.addresses[name] ?? ""
    )
  );
  const named = await previewPackageFiles(env, built.code, id, {
    scope,
    round,
  });
  const staged = await stageFrame(env, artifact, built.code, {
    app: id,
    preview: true,
    scope,
    packagesManifest: built.packagesManifest,
    named,
  });
  return {
    artifact,
    staged,
    packages: packageFileNames(named, built.code.packageGraph),
  };
};

/**
 * What `attempt` (a build of a preview, whose references inspect its
 * server code, which loads the App's packages' files, and its staging)
 * answers, made once more where a file of the App's packages was gone as
 * it was read (`PackageFileGoneError`): the manifest that named it
 * forgotten first (packages/build.ts `forgetManifests`), so the build
 * asks the builder again, which puts the file again. A file gone again is
 * thrown as it is, its manifest forgotten too: the preview couldn't be
 * built now, which is never the App's own doing.
 */
export const withPackageFilesAgain = async <T>(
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
