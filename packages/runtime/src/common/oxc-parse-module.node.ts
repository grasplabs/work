// oxc-parse.wasm compiled, in Node.js (the seed and the build scripts),
// which imports no WebAssembly module as a Worker does.
import { readFileSync } from "node:fs";

import { z } from "zod";

// WebAssembly's `Module` as Node has it: Node's types, with no DOM's,
// declare its types but not its value.
const { Module } = z
  .object({
    Module: z.custom<new (bytes: Uint8Array) => WebAssembly.Module>(
      (value) => typeof value === "function"
    ),
  })
  .parse(Reflect.get(globalThis, "WebAssembly"));

// The file by a name, not a literal: Vite rewrites `new URL("…",
// import.meta.url)` of a literal as an asset of the bundle it serves,
// which a test in a browser-like environment (the web app's, in
// happy-dom) then reads from no file.
const file = "oxc-parse.wasm";

export default new Module(readFileSync(new URL(file, import.meta.url)));
