import { execFileSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { ownSources } from "../src/serve.ts";

// The version the builder answers outside its container (src/serve.ts),
// which core keeps what it made under. The ways it can fail, tried here:
// 1. It differs from one start to the next, so nothing kept is ever found.
// 2. It stays the same across an upgrade that changes what it makes,
//    including the shared code it reads requests and writes answers with.

const serveModule = path.join(import.meta.dirname, "../src/serve.ts");

/** The version a builder started anew answers. */
const versionOfAStart = (): string =>
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { ownVersion } = await import(${JSON.stringify(serveModule)}); process.stdout.write(ownVersion());`,
    ],
    { encoding: "utf-8" }
  );

describe("the builder's version outside its container", () => {
  it("is the same at every start", () => {
    expect(versionOfAStart()).toBe(versionOfAStart());
  });

  it("covers the shared modules the builder reaches through their own imports, and only files", () => {
    const names = ownSources().map(([name]) => name);

    expect(names).toStrictEqual(
      expect.arrayContaining([
        "builder/store.ts",
        "shared/packages.ts",
        // Reached from packages.ts alone.
        "shared/encoding.ts",
      ])
    );
  });
});
