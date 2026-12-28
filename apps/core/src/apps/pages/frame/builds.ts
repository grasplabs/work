import type {
  LoadedPackageFile,
  PackageAssetType,
} from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { parse as parseImports } from "es-module-lexer/js";

// A build of an App's pages as core made it, and as a release seals it.

/** What a frame runs of one page, as core built it. */
export interface FrameCode {
  /** The module to render: its default export is the page. */
  entry: string;
  /** The kit module that renders it (@grasp-os/runtime/page). */
  runtime: string;
  /**
   * The App's modules, by flat name, each importing the others by address
   * (@grasp-os/compiler's module-addresses.ts).
   */
  modules: Record<string, string>;
  /** Each of `modules`' address, by flat name. */
  addresses: Record<string, string>;
  /**
   * The files of the App's approved packages the modules load, by
   * address, with the SHA-256 and size of their bytes: never their code,
   * which is kept apart by that SHA-256 (packages/files.ts), or among a
   * release's artifacts, and served from there (`packageFileResponse`),
   * checked by core and the browser against it.
   */
  packages: Record<string, LoadedPackageFile>;
  /** The approved graph `packages` are of: what a revocation of it stops. */
  packageGraph?: string;
  /**
   * The kit's files the App's modules need (@grasp-os/compiler's
   * `KitFiles`): each kit module's flat name its frame's import map names,
   * by the file that holds it, the hash of its bytes. Every name of a file
   * it loads, not only those it imports; a preview's, every name of the
   * kit (apps/versions/builds.ts `kitOfClosure`): its update may import any of
   * them, which its import map, fixed once it loaded, must already name.
   */
  kit: Record<string, string>;
  /**
   * The code of each of `kit`'s files the App's modules load, by its name,
   * as this release has it: archived as the build's frame opens, so it
   * loads after this release too (`archiveKitFiles`); a release seals
   * each as an artifact of its own (apps/versions/releases.ts). A preview's
   * `kit` names more files than it loads; those it doesn't are this release's.
   */
  kitCode: Record<string, string>;
  /**
   * Of `kit`'s files, those only an `import()` asks for, and a preview's
   * its pages don't load yet: never preloaded.
   */
  lazyKit: string[];
  css: string;
}

/**
 * A build as a release seals it (apps/versions/releases.ts): each App module
 * by the SHA-256 of its bytes, which the release keeps as an artifact of its
 * own, as it keeps each kit file the build loads; and what its page loads as
 * it starts (`preloadAddresses`), which its document asks for as it opens.
 */
export interface SealedPages extends Omit<FrameCode, "modules" | "kitCode"> {
  modules: Record<string, string>;
  preload: string[];
}

/** What a build's artifact is the hash of (`pageArtifact`): its sealed form, but for what its code decides. */
export type ArtifactCode = Omit<SealedPages, "preload">;

/**
 * Where a release keeps its pages' build among its artifacts
 * (apps/versions/releases.ts): named by its artifact, what an admin approves
 * and what its frame's scope is, so whoever reads the manifest, as every open
 * does, knows which build the pages are without reading them; and each of its
 * App modules, by its address.
 */
export const sealedPagesPath = (artifact: string): string =>
  `page-builds/${artifact}.json`;

export const sealedChunkPath = (address: string): string =>
  `page-chunks/${address}.js`;

/**
 * Where a release keeps the files of its pages' approved packages of
 * `type` (apps/versions/releases.ts `packagePattern`), as a GLOB pattern.
 */
export const sealedAssetPaths = (type: PackageAssetType): string =>
  `page-packages/*.${type}`;

/**
 * The most bytes of one staged module, or of a build's manifest: no more
 * than everything one resource's builds may produce (`artifactBytes`).
 * Staging refuses a build with more, so serving reads nothing larger:
 * an object over it is refused by its size alone, before its body is
 * read, whoever wrote it.
 */
export const frameObjectMaxBytes = platformLimits.artifactBytes;

/** A build with a module or manifest over `frameObjectMaxBytes`. */
export const oversizedBuild = (): Error =>
  pageErrors.create("page.build_failed", {
    reason: "The page's build has a module larger than one may be.",
  });

/**
 * Where a published build's file is kept: the generation of its release's
 * artifact of it (apps/versions/releases.ts `sealedPages`), which no sweep of
 * the builder's files takes. A preview's package files are core's copy of the
 * builder's (packages/files.ts).
 */
export type ReleasedGeneration = (sha256: string) => Promise<string>;

/**
 * What `code`'s page loads as it starts, by address, in the order first
 * reached: its entry's App module, and each App module and package entry
 * (of `packages`, its modules alone) one of those imports statically
 * (`import … from "./<address>.js"`, and `export … from`). A module only
 * an `import()` names stays lazy, as does what only it imports, and so do
 * the files a package's entry imports in turn, which only it names. Read
 * with the lexer the App's modules were addressed with (@grasp-os/shared's
 * module-addresses.ts).
 */
export const preloadAddresses = (
  {
    entry,
    modules,
    addresses,
  }: Pick<FrameCode, "entry" | "modules" | "addresses">,
  packages: Readonly<Record<string, { type?: string }>>
): string[] => {
  const codeAt = new Map(
    Object.entries(addresses).map(([name, address]) => [
      address,
      modules[name] ?? "",
    ])
  );
  const opens = (address: string): boolean =>
    codeAt.has(address) ||
    (Object.hasOwn(packages, address) && packages[address]?.type === undefined);
  const first = addresses[entry];
  const reached = new Set<string>(first === undefined ? [] : [first]);
  // Each address as it is reached: a Set's loop takes in what is added to
  // it as it goes. A package's entry has no code here, so nothing further.
  for (const address of reached) {
    const [imports] = parseImports(codeAt.get(address) ?? "");
    for (const { specifier, type } of imports) {
      const imported = /^\.\/(?<address>[0-9a-f]{64})\.js$/u.exec(
        specifier ?? ""
      )?.groups?.address;
      if (
        (type === "static" || type === "reexport-star") &&
        imported !== undefined &&
        opens(imported)
      ) {
        reached.add(imported);
      }
    }
  }
  return [...reached];
};
