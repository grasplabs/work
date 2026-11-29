import type { PageBuild } from "@grasp-os/compiler";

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
 * What `code`, a page's build, loads at its start: how many files and
 * how many bytes gzipped, and how much of that is its packages' files.
 */
export const pageStart = async (
  code: Pick<FrameCode, "kit" | "kitCode" | "lazyKit" | "modules">,
  { closure }: Pick<Built, "closure">
): Promise<{
  startFiles: number;
  startGzip: number;
  startPackageFiles: number;
  startPackageGzip: number;
}> => {
  const lazy = new Set(closure.lazyPackages);
  const packages = Object.entries(closure.packages)
    .filter(([address]) => !lazy.has(address))
    .map(([, file]) => file.gzip);
  const lazyKit = new Set(code.lazyKit);
  const kitFiles = [...new Set(Object.values(code.kit))].filter(
    (file) => !lazyKit.has(file)
  );
  const modules = closure.start.filter((name) =>
    Object.hasOwn(code.modules, name)
  );
  const sizes = await Promise.all([
    ...kitFiles.map(
      async (file) => await kitSize(file, code.kitCode[file] ?? "")
    ),
    ...modules.map(async (name) => await gzipped(code.modules[name] ?? "")),
  ]);
  return {
    startFiles: kitFiles.length + modules.length + packages.length,
    startGzip: sum(sizes) + sum(packages),
    startPackageFiles: packages.length,
    startPackageGzip: sum(packages),
  };
};
