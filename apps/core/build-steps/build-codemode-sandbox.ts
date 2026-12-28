/**
 * Builds pi's code mode sandbox (src/codemode/sandbox-worker.ts) into one ES
 * module among core's static assets, beside QuickJS's WebAssembly, once
 * per release at core's build time, as the extractor is. Core reads both
 * from there and runs them in a Dynamic Worker each person's chats share
 * (src/codemode/sandbox-host.ts); QuickJS never loads in core's own
 * isolate.
 */
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { build } from "vite-plus";
import type { Rolldown } from "vite-plus";

import {
  quickjsAsset,
  quickjsModule,
  sandboxAsset,
} from "../src/codemode/asset.ts";

const root = path.join(import.meta.dirname, "..");

/**
 * QuickJS's WebAssembly, as pi's code mode installs it: resolved from
 * pi's package, whose own dependency it is.
 */
const quickjsWasm = (): string =>
  createRequire(
    path.join(
      realpathSync(path.join(root, "node_modules/@earendil-works/pi-codemode")),
      "package.json"
    )
  ).resolve("quickjs-wasi/quickjs.wasm");

const bundleSandbox = async (): Promise<string> => {
  const result = await build({
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    resolve: { conditions: ["workerd", "worker", "browser"] },
    ssr: { noExternal: true, target: "webworker" },
    build: {
      ssr: "src/codemode/sandbox-worker.ts",
      write: false,
      minify: true,
      target: "es2022",
      rolldownOptions: {
        external: ["cloudflare:workers", `./${quickjsModule}`],
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const chunks = [result]
    .flat()
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((file): file is Rolldown.OutputChunk => file.type === "chunk");
  const [chunk, ...rest] = chunks;
  if (chunk === undefined || rest.length > 0) {
    throw new Error("The code mode sandbox should build to one module");
  }
  return chunk.code;
};

/** Builds the sandbox into `assets`, core's static assets directory. */
const buildCodemodeSandbox = async (assets: string): Promise<void> => {
  const code = await bundleSandbox();
  const file = path.join(assets, sandboxAsset);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, code);
  copyFileSync(quickjsWasm(), path.join(assets, quickjsAsset));
  console.info(`Code mode sandbox: ${(code.length / 1e3).toFixed(0)} kB`);
};

export default buildCodemodeSandbox;
if (import.meta.main) {
  const [assets] = process.argv.slice(2);
  if (assets === undefined) {
    throw new Error(
      "Usage: node build-steps/build-codemode-sandbox.ts <assets directory>"
    );
  }
  await buildCodemodeSandbox(assets);
}
