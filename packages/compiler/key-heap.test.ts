import { execFileSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

// The heap a pages build's module keys take, for an App of the shape the
// 2,000-file measurement built (key-heap.ts): 2,001 files, 3.07 M
// characters, 1,600 modules a pages build compiles and its default root.
// Core works the keys out for every pages build and the compiler again
// in its own isolate, each in a heap of 128 MB with the rest of the
// build. Measured under Node 24 in November 2026, over the 20.7 MB the
// App and the compiler's modules take: with each module's key holding
// the App's path lists themselves, 243 MB at the keys' peak (it failed
// in a heap of 192 MB); with each list hashed once, 2.5 MB, in a heap of
// 26 MB.

const harness = path.join(import.meta.dirname, "key-heap.ts");

/**
 * What the keys may take over the loaded App, in MB: some five times
 * what they take, and a tenth of what keys that held the lists took.
 */
const keysMb = 24;

/** The JSON line the harness prints in `mode`, parsed as `schema`. */
const run = <T>(flags: string[], mode: string, schema: z.ZodType<T>): T =>
  schema.parse(
    JSON.parse(
      execFileSync(process.execPath, ["--expose-gc", ...flags, harness, mode], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim()
    )
  );

describe("a pages build's module keys", { timeout: 60_000 }, () => {
  it(`take at most ${keysMb} MB of heap for a 2,000-file App`, () => {
    const loaded = run(
      [],
      "loaded",
      z.object({
        files: z.number(),
        characters: z.number(),
        loadedMb: z.number(),
      })
    );
    // In a process whose heap is capped at what the App takes and what
    // the keys may: V8 ends it should the keys take more.
    const keyed = run(
      [`--max-heap-size=${Math.ceil(loaded.loadedMb) + keysMb}`],
      "keys",
      z.object({ modules: z.number() })
    );
    expect({ files: loaded.files, modules: keyed.modules }).toStrictEqual({
      files: 2001,
      modules: 1601,
    });
  });
});
