/**
 * The heap a pages build's module keys take (src/increments.ts,
 * `pageIncrementKeys`, which core works out for every pages build and
 * the compiler works out again in its own isolate), for an App of the
 * shape the 2,000-file measurement built (findings: 2,001 files, about
 * 3 M characters, 1,600 of them modules a pages build compiles), under
 * Node, whose V8 is workerd's. key-heap.test.ts runs it in two processes:
 *
 * - `node --expose-gc key-heap.ts loaded` prints the heap once the App's
 *   files are made and the compiler's modules loaded, after a GC;
 * - `node --expose-gc --max-heap-size=<MB> key-heap.ts keys` makes the
 *   same files, then works out their keys, and prints how many: V8 ends
 *   it should the heap pass the cap on the way.
 *
 * The App is the same every time: no randomness, no clock.
 */
import { getHeapStatistics } from "node:v8";

import { pageIncrementKeys } from "./src/increments.ts";

/** Characters per file, about: 2.45 M in the pages, 0.56 M in the server. */
const averageCharacters = { pages: 1530, server: 1400 } as const;

const words = [
  "deal",
  "client",
  "invoice",
  "payment",
  "ticket",
  "order",
  "product",
  "supplier",
] as const;

const pad = (at: number, width: number): string =>
  String(at).padStart(width, "0");

const wordOf = (at: number): string => words[at % words.length] ?? "deal";

/** Its area of ten, as the measured App's pages and features are grouped. */
const areaOf = (at: number): string => pad(Math.floor(at / 10) % 20, 2);

/**
 * The modules of a pages build, by folder: the measured App's shares, at
 * paths as long as its.
 */
const folders: readonly { count: number; path: (at: number) => string }[] = [
  {
    count: 200,
    path: (at) =>
      `src/routes/a${areaOf(at)}.${wordOf(at)}-list-${pad(at, 3)}.tsx`,
  },
  {
    count: 1020,
    path: (at) =>
      `src/features/a${areaOf(at)}/${wordOf(at)}-panel-${pad(at, 4)}a${areaOf(at)}.tsx`,
  },
  {
    count: 100,
    path: (at) => `src/components/${wordOf(at)}-card-${pad(at, 3)}.tsx`,
  },
  {
    count: 160,
    path: (at) => `src/lib/${wordOf(at)}-format-${pad(at, 3)}.ts`,
  },
  {
    count: 120,
    path: (at) => `src/hooks/${wordOf(at)}s/use-${wordOf(at)}-${pad(at, 3)}.ts`,
  },
];

/** Its server code's modules: not in a pages build, but in the App sent. */
const serverModules = 400;

/** A module of about `characters`, its own by `name`. */
const sourceOf = (name: string, characters: number): string => {
  const lines = [`// ${name}\n`];
  let length = lines[0]?.length ?? 0;
  for (let line = 0; length < characters; line += 1) {
    const text = `export const value${line} = ${JSON.stringify(`${name} ${line}`)};\n`;
    lines.push(text);
    length += text.length;
  }
  return lines.join("");
};

/** Between half and one and a half times `average`, by `at`. */
const sizeOf = (average: number, at: number): number =>
  Math.round(average * (0.5 + ((at * 7919) % 1000) / 1000));

/** The App's files: config, pages build modules and server code. */
const appFiles = (): Record<string, string> => {
  const files: Record<string, string> = {
    "grasp.config.ts": 'export default { name: "Keys" };\n',
  };
  for (const { count, path } of folders) {
    for (let at = 0; at < count; at += 1) {
      files[path(at)] = sourceOf(path(at), sizeOf(averageCharacters.pages, at));
    }
  }
  for (let at = 0; at < serverModules; at += 1) {
    const path = `server/${wordOf(at)}s-${pad(at, 3)}.ts`;
    files[path] = sourceOf(path, sizeOf(averageCharacters.server, at));
  }
  return files;
};

const megabytes = (bytes: number): number => Math.round(bytes / 1e5) / 10;

/** The heap V8 holds once it has collected what it can, with --expose-gc. */
const heapUsed = (): number => {
  globalThis.gc?.();
  return getHeapStatistics().used_heap_size;
};

const [mode] = process.argv.slice(2);
const files = appFiles();
const loadedMb = megabytes(heapUsed());
if (mode === "loaded") {
  console.info(
    JSON.stringify({
      files: Object.keys(files).length,
      characters: Object.values(files).reduce(
        (sum, text) => sum + text.length,
        0
      ),
      loadedMb,
    })
  );
} else if (mode === "keys") {
  const { modules } = await pageIncrementKeys(files, false);
  console.info(
    JSON.stringify({ modules: Object.keys(modules).length, loadedMb })
  );
} else {
  throw new Error("Usage: key-heap.ts loaded | keys");
}
