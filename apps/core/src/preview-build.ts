import { graphsOfModules, isAppLayout } from "@grasp-os/compiler";
import type { PreviewRefresh } from "@grasp-os/shared/chat";
import { draftSealFailures } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";

import { appKind, hasPages } from "./apps.ts";
import { withReferencesText } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import { draftReferences } from "./draft-runs.ts";
import type { Sealer } from "./draft-runs.ts";
import { changesAnything, filesOf } from "./drafts.ts";
import type { DraftState } from "./drafts.ts";
import { kitAddress, previewFrame, stageFrame } from "./page-frame.ts";
import { versionPages } from "./pages.ts";
import type { BuiltPage } from "./pages.ts";

// A preview's build (GRA-1665): its pages built against the references
// their server code generates, and staged where its frame loads them
// (page-frame.ts). The draft as it is now is built once per change by the
// App's preview object, which keeps what it built for every open and
// update (app-preview.ts, preview-results.ts); a checkpoint or a version
// opened read-only is built as it is asked (app-preview-rpc.ts).

const encoder = new TextEncoder();

/**
 * What the open frame of a preview imports of `built`, a build of its
 * draft at `revision` (@grasp-os/runtime's preview-runtime.ts): its route
 * tree's module, by address, and the App's and the kit's modules it
 * loads, and the App's version it is of, when it shows one
 * (`PreviewRefresh.appVersion`), and whether it runs in place of server
 * code that doesn't build (`PreviewRefresh.serverUnbuilt`).
 */
export const refreshOf = async (
  revision: number,
  { code, serverUnbuilt }: Pick<PreviewPage, "code" | "serverUnbuilt">,
  appVersion: number | undefined
): Promise<PreviewRefresh> => ({
  ...(serverUnbuilt ? { serverUnbuilt: true } : {}),
  revision,
  entry: code.addresses[code.entry] ?? "",
  modules: Object.fromEntries(
    Object.entries(code.modules).map(([name, text]) => [
      code.addresses[name] ?? "",
      encoder.encode(text).byteLength,
    ])
  ),
  css: code.css,
  // By address, the hash of each one's name and bytes, as it is staged: a
  // release of the kit changes what a name holds, and a frame's import
  // map, fixed once it loaded, holds the old.
  kit: await Promise.all(
    Object.entries(code.kit).map(
      async ([name, source]) => await kitAddress(name, source)
    )
  ),
  ...(appVersion === undefined ? {} : { appVersion }),
});

/**
 * What a preview builds: its files, the references their pages import,
 * the draft's revision it is at (`readOnlyRevision` for a checkpoint or a
 * version opened read-only), and the App's version it `shows`, when it
 * shows one rather than the draft's changes.
 */
export interface Previewed {
  files: Map<string, string>;
  references: () => Promise<PreviewReferences>;
  revision: number;
  shows?: number;
}

/**
 * The references a preview's pages import (`draftReferences`), and
 * whether they are the last ones its draft generated in place of those of
 * server code that doesn't build now (`serverUnbuilt`), so a write of its
 * pages still reaches the frame, whose calls answer why.
 */
export interface PreviewReferences {
  references: PageModules | null;
  serverUnbuilt: boolean;
}

/** A preview's pages, built, and whether its server code doesn't build now. */
export type PreviewPage = BuiltPage & { serverUnbuilt: boolean };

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

/** Times a build's stages by name (`preview.prepare`), adding up a stage that runs twice. */
export type Timed = <T>(stage: string, work: () => Promise<T>) => Promise<T>;

/** Each stage's milliseconds, by name, and the `Timed` that counts them. */
export const stageClock = (): {
  took: Record<string, number>;
  timed: Timed;
} => {
  const took: Record<string, number> = {};
  const timed: Timed = async (stage, work) => {
    const from = Date.now();
    try {
      return await work();
    } finally {
      took[stage] = (took[stage] ?? 0) + Date.now() - from;
    }
  };
  return { took, timed };
};

/**
 * The pages of a preview's `files`, built for its frame: with the
 * references its draft release generates when it is of spec 8's layout,
 * the very release its calls run on, and without the type check and
 * lint, which the agent's check of the draft has (pages.ts).
 * `page.not_found` for files with no pages.
 */
export const previewBuild = async (
  env: Env,
  id: AppId,
  { files, references }: Pick<Previewed, "files" | "references">
): Promise<PreviewPage> => {
  const source = Object.fromEntries(files);
  // Its server code read whatever its pages import: whether it builds
  // is said even of pages that call none of it.
  const reading = isAppLayout(source) ? references() : undefined;
  let read: { references: PreviewReferences } | { failed: unknown } | undefined;
  if (reading !== undefined) {
    try {
      read = { references: await reading };
    } catch (error) {
      read = { failed: error };
    }
  }
  let needed = false;
  const withReferences = await withReferencesText(source, async () => {
    needed = true;
    const got = await reading;
    return got?.references ?? undefined;
  });
  // Its pages import references that couldn't be had: why (its server
  // code doesn't build, say) is what to tell, never that the App has no
  // server code, which a build without them would say.
  if (needed && read !== undefined && "failed" in read) {
    throw read.failed;
  }
  const serverUnbuilt =
    read !== undefined &&
    ("failed" in read
      ? buildFailed(read.failed)
      : read.references.serverUnbuilt);
  const built = await versionPages(env, withReferences, null, id, "preview", {
    checks: false,
  });
  return { ...built, serverUnbuilt };
};

/**
 * `built`, a build of App `id`'s preview, staged where its frame loads it
 * (`previewFrame`, `stageFrame`): its frame's artifact, and whether it
 * was staged now, as none before had. Only the draft as it is now takes
 * updates (`updates`), and only its frame's policy allows them: one
 * opened read-only stays as it was, staged apart from the draft's writes.
 */
export const stagedPreview = async (
  env: Env,
  id: AppId,
  built: BuiltPage,
  { updates }: { updates: boolean }
): Promise<{ artifact: string; staged: boolean }> => {
  const { scope, artifact } = await previewFrame(id, built.artifact, {
    updates,
  });
  const staged = await stageFrame(env, artifact, built.code, {
    preview: true,
    scope,
  });
  return { artifact, staged };
};

/** What the draft's preview is built from, and where it keeps what it needs between builds. */
export interface DraftPreviewFrom {
  /**
   * What the preview shows (app-preview.ts `draft`): the draft, or, with
   * `fallback`, the version it is over in its place.
   */
  shown: (fallback: boolean) => Promise<DraftState>;
  /** Keeps the references the draft's server code generated last. */
  keepReferences: (references: PageModules | null) => Promise<void> | void;
  /** The references kept last, if any (undefined: none). */
  referencesKept: () =>
    | Promise<PageModules | null | undefined>
    | PageModules
    | null
    | undefined;
  /** How a seal nobody keeps is had (`draftReferences`). */
  sealer?: Sealer;
  /**
   * Whether a build of the draft that built stands in for one whose pages
   * don't build: then it is kept, rather than the App's version built in
   * its place.
   */
  keepsLast: boolean;
}

/** The draft's preview, built and staged (`draftPreview`). */
export interface DraftPreviewBuilt {
  /** The draft's revision it was built at. */
  revision: number;
  /** Its frame's artifact (`previewFrame`). */
  artifact: string;
  refresh: PreviewRefresh;
  /** The approved package graphs its modules bundle, as its frame's document reads them. */
  graphs: string[];
  /**
   * The draft at `revision` has no page that builds: this is the App's
   * version it is over, built in its place.
   */
  fallback?: true;
  /** Staged now, as no build before had staged it (`stageFrame`). */
  staged: boolean;
  /** Why the draft's own pages didn't build, when the version stands in for them. */
  failed?: unknown;
}

/** What App `id`'s preview builds of `draft`, its references read over `from`. */
const previewedOf = async (
  env: Env,
  id: AppId,
  draft: DraftState,
  from: DraftPreviewFrom
): Promise<Previewed> => {
  const shows =
    draft.base !== null && !changesAnything(draft) ? draft.base : undefined;
  return {
    files: await filesOf(env, appKind, id, draft),
    // Of the very build its files are of, or the last that built.
    references: async () => {
      try {
        const references = await draftReferences(env, id, draft, from.sealer);
        await from.keepReferences(references);
        return { references, serverUnbuilt: false };
      } catch (error) {
        const kept = buildFailed(error)
          ? await from.referencesKept()
          : undefined;
        if (kept === undefined) {
          throw error;
        }
        return { references: kept, serverUnbuilt: true };
      }
    },
    revision: draft.revision,
    ...(shows === undefined ? {} : { shows }),
  };
};

/**
 * App `id`'s preview of its draft as it is now, built and staged for its
 * frames, each stage timed by `timed`. A draft whose changes leave it no
 * page builds the version it is over in its place (`fallback`), as a draft
 * that changes nothing shows it, its calls on the draft as it is; so does
 * one whose pages don't build, unless a build of the draft that built
 * stands in for it (`keepsLast`). Throws as the build does otherwise: the
 * draft's own failure, or nothing of the App's to show.
 */
export const draftPreview = async (
  env: Env,
  id: AppId,
  from: DraftPreviewFrom,
  timed: Timed
): Promise<DraftPreviewBuilt> => {
  const previewed = async (fallback: boolean): Promise<Previewed> => {
    const read = await timed("draftMs", async () => {
      const draft = await from.shown(fallback);
      return await previewedOf(env, id, draft, from);
    });
    return {
      ...read,
      references: async () => await timed("sealMs", read.references),
    };
  };
  const build = async (previewing: Previewed): Promise<PreviewPage> =>
    await timed("buildMs", async () => await previewBuild(env, id, previewing));
  const now = await previewed(false);
  let shown = now;
  let built: PreviewPage;
  let failed: unknown;
  try {
    built = await build(now);
  } catch (error) {
    const left = !hasPages(now.files);
    // Only the draft's own changes fall back; pages that don't build only
    // when no earlier build of the draft stands in for them.
    if (
      now.shows !== undefined ||
      !(left || (buildFailed(error) && !from.keepsLast))
    ) {
      throw error;
    }
    try {
      shown = await previewed(true);
      built = await build(shown);
    } catch {
      // No version of the App that builds: the draft's own failure.
      throw error;
    }
    failed = left ? undefined : error;
  }
  const { artifact, staged } = await timed(
    "stageMs",
    async () => await stagedPreview(env, id, built, { updates: true })
  );
  return {
    revision: now.revision,
    artifact,
    refresh: await refreshOf(now.revision, built, shown.shows),
    graphs: graphsOfModules(Object.keys(built.code.addresses)),
    ...(shown === now ? {} : { fallback: true }),
    staged,
    ...(failed === undefined ? {} : { failed }),
  };
};
