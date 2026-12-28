/**
 * Bundles the script that starts an App's page in its frame
 * (frame/bootstrap.ts) into dist/frame-bootstrap.js, which core imports as
 * `#frame-bootstrap` (src/apps/pages/frame-bootstrap.d.ts): its text, one
 * function expression called at once, which core puts inline in every frame's
 * document under its hash (src/apps/pages/frame/document.ts). Nothing of it
 * is a binding of the window's global scope, where the page's code would find
 * what it keeps. Not minified: what it does stays readable where it runs, and
 * a minifier that folds a name it keeps (`const toText = String`) into its
 * uses would read the page's global again. Core's build runs it, and its
 * tests' setup.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { build } from "vite-plus";
import type { Rolldown } from "vite-plus";

const root = path.join(import.meta.dirname, "..");

/** The module core imports as `#frame-bootstrap`. */
const frameBootstrapModule = path.join(root, "dist/frame-bootstrap.js");

/** The bootstrap's text: frame/bootstrap.ts and what it imports, in one function. */
export const bundleFrameBootstrap = async (): Promise<string> => {
  const result = await build({
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    build: {
      write: false,
      minify: false,
      // As written: no helper, which would read a global the page may
      // have replaced by the time it runs.
      target: "esnext",
      rolldownOptions: {
        input: path.join(root, "frame/bootstrap.ts"),
        // What it imports is constants, read or left out: only the entry
        // runs anything.
        treeshake: { moduleSideEffects: false, propertyReadSideEffects: false },
        output: {
          format: "iife",
          codeSplitting: false,
          // Strict, as the module it is: a lock called on no object gets
          // none, never the window.
          strict: true,
          comments: false,
        },
      },
    },
  });
  const chunks = [result]
    .flat()
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((file): file is Rolldown.OutputChunk => file.type === "chunk");
  const [chunk, ...rest] = chunks;
  if (chunk === undefined || rest.length > 0) {
    throw new Error("The frame's bootstrap should build to one script");
  }
  // Inline in a document: text the HTML parser would end the element at,
  // or read a comment's escape from, would cut it short.
  if (/<\/script|<!--/iu.test(chunk.code)) {
    throw new Error("The frame's bootstrap holds text that ends a script");
  }
  // A carriage return the HTML parser turns into a line feed would leave
  // the script the browser hashes other than the one core hashed.
  if (chunk.code.includes("\r")) {
    throw new Error("The frame's bootstrap holds a carriage return");
  }
  return chunk.code;
};

/**
 * Writes the bootstrap into `frameBootstrapModule`, leaving an unchanged
 * module as it is, so its time stays the same.
 */
const writeFrameBootstrap = async (): Promise<void> => {
  const text = `export default ${JSON.stringify(await bundleFrameBootstrap())};\n`;
  if (
    existsSync(frameBootstrapModule) &&
    readFileSync(frameBootstrapModule, "utf-8") === text
  ) {
    return;
  }
  mkdirSync(path.dirname(frameBootstrapModule), { recursive: true });
  writeFileSync(frameBootstrapModule, text);
};

if (import.meta.main) {
  await writeFrameBootstrap();
  console.info("Bundled the frame's bootstrap");
}
