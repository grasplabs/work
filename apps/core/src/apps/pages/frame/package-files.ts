import { packageAssetOf } from "@grasp-os/shared/packages";
import type { PackageAssetType } from "@grasp-os/shared/packages";
import { pageModulePath } from "@grasp-os/shared/pages";

import type { FrameCode, ReleasedGeneration } from "./builds.ts";
import { frameObjectMaxBytes, oversizedBuild } from "./builds.ts";
import { packagePurpose, signMac, packageSubject } from "./macs.ts";
import type { ModuleOwner } from "./macs.ts";

// The files of an App's approved packages as a build's frame names them.

/**
 * The name a package file is served under in its frame's scope
 * (`packageFilePath`): its SHA-256, its graph, the generation of the
 * release's artifact holding it, if it is one's, and core's MAC over
 * all of it (`packageSubject`). The import map points its address at it.
 */
export const packageFileName = ({
  sha256,
  graph,
  generation,
  mac,
}: {
  sha256: string;
  graph: string;
  generation: string | undefined;
  mac: string;
}): string =>
  [sha256, graph, ...(generation === undefined ? [] : [generation]), mac].join(
    "."
  );

/** A file of the App's packages a build loads, as its frame names it (`namedPackageFiles`). */
interface NamedPackageFile {
  sha256: string;
  /** Where its release keeps it, for a published build's. */
  generation?: string;
  /** Core's MAC naming a module (`packageSubject`). */
  mac?: string;
  /** What it is, where it is no module. */
  type?: PackageAssetType;
}

/** The files of the App's packages a build loads, by address (`namedPackageFiles`). */
export type NamedPackageFiles = Record<string, NamedPackageFile>;

/**
 * `packages`, the files of the App's approved packages a build loads, as
 * its manifest names them (`frameManifestSchema`): each by the SHA-256 of
 * its bytes, the generation of the release's artifact holding it
 * (`generation`, a published build's), and core's MAC over whose frame
 * loads it, in which scope, and those (`packageSubject`), made without
 * reading a byte. Nothing of them is copied or written: each is served
 * from where it is kept as a frame asks for it (`packageFileResponse`).
 */
export const namedPackageFiles = async (
  env: Env,
  packages: FrameCode["packages"],
  owner: ModuleOwner,
  scope: string,
  {
    graph,
    generation,
  }: { graph: string | undefined; generation: ReleasedGeneration | undefined }
): Promise<NamedPackageFiles> => {
  const files = Object.entries(packages);
  if (files.some(([, { size }]) => size > frameObjectMaxBytes)) {
    throw oversizedBuild();
  }
  return Object.fromEntries(
    await Promise.all(
      files.map(async ([address, { sha256, type }]) => {
        const kept = await generation?.(sha256);
        // A module alone is imported by a name with a MAC: one that is no
        // module is served by its mark's (`stagePackageAssets`).
        const named =
          type === undefined
            ? {
                mac: await signMac(
                  env,
                  packagePurpose,
                  packageSubject(owner, scope, {
                    sha256,
                    graph: graph ?? "",
                    generation: kept,
                  })
                ),
              }
            : { type };
        return [
          address,
          {
            sha256,
            ...(kept === undefined ? {} : { generation: kept }),
            ...named,
          },
        ] as const;
      })
    )
  );
};

/**
 * `code`'s package files as App `app`'s preview's frames in `scope` load
 * them (`namedPackageFiles`): named once a build, for its manifest
 * (`stageFrame`'s `named`) and for the updates its frames take alike
 * (`packageFileNames`).
 */
export const previewPackageFiles = async (
  env: Env,
  code: Pick<FrameCode, "packages" | "packageGraph">,
  app: string,
  scope: string
): Promise<NamedPackageFiles> =>
  await namedPackageFiles(env, code.packages, { app, draft: true }, scope, {
    graph: code.packageGraph,
    generation: undefined,
  });

/**
 * The name each of `named`, a build's package files of graph `graph`
 * (`previewPackageFiles`), is served under, by its address
 * (`packageFileName`): what the frame's import map points each address
 * at, and what an update a preview's frame takes must name alike
 * (apps/drafts/preview-build.ts `refreshOf`). Its modules alone: the rest are
 * served at their SHA-256 (`packageAssetResponse`), never imported by address.
 */
export const packageFileNames = (
  named: NamedPackageFiles,
  graph: string | undefined
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(named).flatMap(([address, { sha256, generation, mac }]) =>
      mac === undefined
        ? []
        : [
            [
              address,
              packageFileName({ sha256, graph: graph ?? "", generation, mac }),
            ],
          ]
    )
  );

/**
 * `css`, a build's own CSS, after the stylesheets of its packages, `named`
 * (`namedPackageFiles`), each imported from where its frame in `scope`
 * is served it (`packageAssetResponse`), once each, in the order its
 * build names them as its imports reach them (the compiler's
 * `packageFilesFor`), never re-sorted by their bytes' hash:
 * the page's CSS, as its frame's document and every update its preview's
 * frame takes puts it in place (`pageFrameResponse`,
 * apps/drafts/preview-build.ts `refreshOf`), so a stylesheet a build no longer
 * has goes with the CSS that imported it. The page's own comes last, so it
 * wins a tie. Imported as a page loads any stylesheet: the frame refuses any
 * `<link>` with an address (apps/core/frame/bootstrap.ts).
 */
export const pageCss = (
  named: NamedPackageFiles,
  scope: string,
  css: string
): string =>
  [
    ...new Set(
      Object.values(named)
        .filter(({ type }) => type === "css")
        .map(({ sha256 }) => sha256)
    ),
  ]
    .map(
      (sha256) =>
        `@import url("${pageModulePath}/${scope}/${packageAssetOf(sha256, "css")}");\n`
    )
    .join("") + css;
