import type { PageBuild } from "@grasp-os/compiler";

import { framePreloads } from "./page-frame.ts";
import type { FrameCode } from "./page-frame.ts";

// What a frame loads at a page's start: the kit's files, the App's modules
// reached by static imports, and the package files those reach. Measured
// for every page build and logged with its stages (`build.gate`), never
// held to a limit: a start budget comes only with what staging measures
// behind it (app-load-design.md 4.8).

const encoder = new TextEncoder();

/** `text`'s size gzipped. */
const gzipped = async (text: string): Promise<number> => {
  const stream = new Blob([encoder.encode(text)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  const bytes = await new Response(stream).arrayBuffer();
  return bytes.byteLength;
};

/** The kit's files' sizes gzipped, by file: each file's bytes are its name's, so kept for the isolate. */
const kitSizes = new Map<string, number>();

const kitSize = async (file: string, code: string): Promise<number> => {
  const kept = kitSizes.get(file);
  if (kept !== undefined) {
    return kept;
  }
  const size = await gzipped(code);
  kitSizes.set(file, size);
  return size;
};

type Built = Extract<PageBuild, { ok: true }>;

const sum = (each: readonly number[]): number =>
  each.reduce((total, size) => total + size, 0);

/**
 * What `code`, a page's build, loads at its start, as its frame's
 * document asks for it (page-frame.ts `framePreloads`): how many files and
 * how many bytes gzipped, and how much of that is its packages' files.
 */
export const pageStart = async (
  code: Pick<
    FrameCode,
    | "kit"
    | "kitCode"
    | "lazyKit"
    | "packages"
    | "lazyPackages"
    | "modules"
    | "addresses"
  >,
  { closure }: Pick<Built, "closure">
): Promise<{
  startFiles: number;
  startGzip: number;
  startPackageFiles: number;
  startPackageGzip: number;
}> => {
  const preloaded = framePreloads({ ...code, app: code.addresses });
  const packages = [...preloaded.packages].map(
    (address) => closure.packages[address]?.gzip ?? 0
  );
  const sizes = await Promise.all([
    ...[...preloaded.kit].map(
      async (file) => await kitSize(file, code.kitCode[file] ?? "")
    ),
    ...preloaded.app.map(
      async (name) => await gzipped(code.modules[name] ?? "")
    ),
  ]);
  return {
    startFiles: preloaded.kit.size + preloaded.app.length + packages.length,
    startGzip: sum(sizes) + sum(packages),
    startPackageFiles: packages.length,
    startPackageGzip: sum(packages),
  };
};
