import type { Diagnostic, PageBuild } from "@grasp-os/compiler";

import type { FrameCode } from "./page-frame.ts";

/**
 * What a frame loads at a page's start may come to, the kit's files, the
 * App's modules and its packages' files reached by static imports
 * together, gzipped (app-load-design.md 4.8): its start is the slowest
 * open of a page, and every file one more request. Only a package is ever
 * refused for it: a package past it is one to load on demand, while the
 * kit's share (about 200 to 530 KiB a page) is the platform's own.
 */
export const pageStartBudget = { files: 40, gzipBytes: 500 * 1024 } as const;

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

const kib = (bytes: number): number => Math.ceil(bytes / 1024);

type Built = Extract<PageBuild, { ok: true }>;

/**
 * Why `code`, a page's build, starts with too much (`pageStartBudget`):
 * the packages that load at its start, the largest first, and how to
 * load them on demand; nothing while it fits, or loads no package at its
 * start.
 */
export const pageStartProblems = async (
  code: Pick<FrameCode, "kit" | "kitCode" | "lazyKit" | "modules">,
  { closure }: Pick<Built, "closure">
): Promise<Diagnostic[]> => {
  const lazy = new Set(closure.lazyPackages);
  const packages = Object.entries(closure.packages).filter(
    ([address]) => !lazy.has(address)
  );
  if (packages.length === 0) {
    return [];
  }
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
  const byPackage = new Map<string, { files: number; gzip: number }>();
  for (const [, file] of packages) {
    const counted = byPackage.get(file.package) ?? { files: 0, gzip: 0 };
    byPackage.set(file.package, {
      files: counted.files + 1,
      gzip: counted.gzip + file.gzip,
    });
  }
  const files = kitFiles.length + modules.length + packages.length;
  const gzip =
    sizes.reduce((total, size) => total + size, 0) +
    packages.reduce((total, [, file]) => total + file.gzip, 0);
  if (files <= pageStartBudget.files && gzip <= pageStartBudget.gzipBytes) {
    return [];
  }
  const named = [...byPackage]
    .toSorted(([, a], [, b]) => b.gzip - a.gzip)
    .map(
      ([name, counted]) =>
        `${name} (${counted.files} ${counted.files === 1 ? "file" : "files"}, ${kib(counted.gzip)} KiB)`
    );
  return [
    {
      rule: "imports",
      severity: "error",
      message: `The App's pages load ${files} files and ${kib(gzip)} KiB gzipped as they start, more than the ${pageStartBudget.files} files and ${kib(pageStartBudget.gzipBytes)} KiB a page starts with. These packages load at the start: ${named.join(", ")}. Load them on demand: move what uses them into a component of its own and load that with lazy(() => import("./that-component")), shown in <Suspense>.`,
    },
  ];
};
