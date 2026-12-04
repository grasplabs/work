/**
 * Builds Code Mode's runner (src/code-runner/runner.ts) into one ES module
 * among core's static assets, with the interpreter it runs (QuickJS
 * compiled to WebAssembly, `quickjs-wasi`) beside it, once per release at
 * core's build time, as the extractor is. Core reads both from there and
 * runs them in an isolate of its own (src/code-mode.ts); neither loads in
 * core's own isolate.
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { build } from "vite-plus";
import type { Rolldown } from "vite-plus";

import {
  codeRunnerAssets,
  codeRunnerModules,
} from "./src/code-runner/asset.ts";

const root = import.meta.dirname;

const bundleRunner = async (): Promise<string> => {
  const result = await build({
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    resolve: { conditions: ["workerd", "worker", "browser"] },
    ssr: { noExternal: true, target: "webworker" },
    build: {
      ssr: "src/code-runner/runner.ts",
      write: false,
      minify: true,
      target: "es2022",
      rolldownOptions: {
        // The interpreter loads beside it, as a module of the isolate's own.
        external: ["cloudflare:workers", `./${codeRunnerModules.wasm}`],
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
    throw new Error("The code runner should build to one module");
  }
  return chunk.code;
};

/** Builds the runner and its interpreter into `assets`, core's static assets directory. */
const buildCodeRunner = async (assets: string): Promise<void> => {
  const code = await bundleRunner();
  const runner = path.join(assets, codeRunnerAssets.runner);
  mkdirSync(path.dirname(runner), { recursive: true });
  writeFileSync(runner, code);
  copyFileSync(
    createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm"),
    path.join(assets, codeRunnerAssets.wasm)
  );
  console.info(`Code runner: ${(code.length / 1e3).toFixed(0)} kB`);
};

export default buildCodeRunner;
if (import.meta.main) {
  const [assets] = process.argv.slice(2);
  if (assets === undefined) {
    throw new Error("Usage: node build-code-runner.ts <assets directory>");
  }
  await buildCodeRunner(assets);
}
