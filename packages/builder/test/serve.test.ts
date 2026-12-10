import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { packageBuilderContract } from "@grasp-os/shared/packages";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { ownSources, sourcesOf } from "../src/serve.ts";

// The builder outside its container (src/serve.ts): the version it
// answers, which core keeps what it made under, and the process it runs
// as. The ways it can fail, tried here:
// 1. Its version differs from one start to the next, so nothing kept is
//    ever found.
// 2. Its version stays the same across an upgrade that changes what it
//    makes, as an import its sources name isn't followed (a dynamic one, a
//    re-export), or the start fails on one a comment names.
// 3. Told to stop, it leaves the build under way running without it,
//    still fetching and writing.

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

  it("covers the shared modules the builder reaches through their own imports, the modules standing in for Node.js's, and only files", () => {
    const names = ownSources().map(([name]) => name);

    expect(names).toStrictEqual(
      expect.arrayContaining([
        "builder/store.ts",
        // What stands in for Node.js's modules, which no import reaches.
        "builder/node/crypto.ts",
        "shared/packages.ts",
        // Reached from packages.ts alone.
        "shared/encoding.ts",
      ])
    );
  });

  it("follows every import its sources' syntax names, static, dynamic or re-exported, and none a comment or a string names, reading source files alone", () => {
    const own = mkdtempSync(path.join(tmpdir(), "grasp-builder-sources-"));
    onTestFinished(() => {
      rmSync(own, { recursive: true, force: true });
    });
    mkdirSync(path.join(own, "sub"));
    writeFileSync(
      path.join(own, "main.ts"),
      [
        '// Moved from "./sub/gone.ts".',
        "const note = 'from \"./sub/also-gone.ts\"';",
        'import { b } from "./sub/static.ts";',
        'export { a } from "./sub/re.ts";',
        'export const later = async () => await import("./sub/lazy.ts");',
        "export const c = b + note;",
      ].join("\n")
    );
    for (const file of ["static.ts", "re.ts", "lazy.ts"]) {
      writeFileSync(path.join(own, "sub", file), "export const a = 1;");
    }
    // Beside the sources, never one of them: a note and an editor's file.
    writeFileSync(path.join(own, "NOTES.md"), "# Notes");
    writeFileSync(path.join(own, ".DS_Store"), "");

    expect(sourcesOf(own).map(([name]) => name)).toStrictEqual([
      "builder/main.ts",
      "builder/sub/lazy.ts",
      "builder/sub/re.ts",
      "builder/sub/static.ts",
    ]);
  });
});

describe("the builder's process outside its container", () => {
  it("ends the build under way with itself when told to stop, leaving nothing fetching", async () => {
    // A registry that sends a version for ever, never so slowly that the
    // build cuts it: only the build's end ends it.
    const fetching = Promise.withResolvers<ServerResponse>();
    const registry = createServer((_request, response) => {
      fetching.resolve(response);
      response.writeHead(200, { "content-length": String(1024 ** 4) });
      const drip = setInterval(() => {
        response.write(new Uint8Array(64 * 1024));
      }, 100);
      response.on("close", () => {
        clearInterval(drip);
      });
    });
    registry.listen(0, "127.0.0.1");
    await once(registry, "listening");
    const registryAddress = registry.address();
    const workDir = mkdtempSync(path.join(tmpdir(), "grasp-builder-served-"));
    onTestFinished(() => {
      rmSync(workDir, { recursive: true, force: true });
    });
    const builder = spawn(process.execPath, [serveModule], {
      env: {
        ...process.env,
        PORT: "0",
        PACKAGES_URL: `http://127.0.0.1:${typeof registryAddress === "object" && registryAddress !== null ? registryAddress.port : 0}`,
        WORK_DIR: workDir,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const lines = createInterface({ input: builder.stdout })[
        Symbol.asyncIterator
      ]();
      const first = await lines.next();
      const { port } = z
        .object({ port: z.number() })
        .parse(JSON.parse(String(first.value)));
      const integrity = `sha512-${createHash("sha512").update("never").digest("base64")}`;
      // Answered never: its builder stops first.
      fetch(`http://127.0.0.1:${port}/build`, {
        method: "POST",
        body: JSON.stringify({
          contract: packageBuilderContract,
          lock: {
            lockfileVersion: 2,
            registry: npmRegistryOrigin,
            requested: { endless: "1.0.0" },
            direct: { endless: "1.0.0" },
            entries: ["endless"],
            packages: {
              "endless@1.0.0": {
                name: "endless",
                version: "1.0.0",
                integrity,
                license: "MIT",
                publishedAt: "2026-01-01T00:00:00.000Z",
                dependencies: {},
              },
            },
          },
          target: "browser",
          imports: { endless: ["value"] },
        }),
      }).catch(() => {
        // Its builder ended.
      });
      const ended = once(await fetching.promise, "close");
      builder.kill("SIGTERM");
      await once(builder, "exit");
      await ended;

      expect(builder.signalCode).toBe("SIGTERM");
    } finally {
      builder.kill("SIGKILL");
      registry.closeAllConnections();
      registry.close();
    }
  });
});
