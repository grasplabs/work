/**
 * The build context of the builder's image (Dockerfile), in `image/`: the
 * builder bundled (src/main.ts and the process each build runs in,
 * src/process.ts) with every dependency but Rolldown and Lightning CSS,
 * and those two with their Linux x64 bindings, copied from the pinned
 * install; beside it, its modules standing in for Node.js's (src/node, as
 * `node/`) and the packages a build bundles from (@jspm/core,
 * @noble/hashes), as files a build reads, as the gateway's
 * deploy builds the image from it (apps/gateway/wrangler.jsonc,
 * `containers`). Run on Linux x64 (glibc), the container's platform, after
 * `vp install`: `node image.ts`. Every file's time is set to 0, so the same
 * sources make the same layer and an image push adds nothing new for an
 * unchanged builder.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { build } from "rolldown";

import { shimFolderName } from "./src/plugin.ts";

const here = import.meta.dirname;
const out = path.join(here, "image");
const binding = "@rolldown/binding-linux-x64-gnu";
const cssBinding = "lightningcss-linux-x64-gnu";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  input: {
    main: path.join(here, "src/main.ts"),
    process: path.join(here, "src/process.ts"),
  },
  platform: "node",
  // Rolldown and Lightning CSS run from node_modules, each with its
  // native binding beside it.
  external: [/^rolldown(?:\/|$)/u, /^lightningcss(?:\/|$)/u, /^node:/u],
  output: {
    dir: out,
    format: "esm",
    entryFileNames: "[name].js",
    chunkFileNames: "[name].js",
  },
});
writeFileSync(
  path.join(out, "package.json"),
  `${JSON.stringify({ type: "module" })}\n`
);

/**
 * Package `name`'s folder, as `from` finds it: in the folders Node looks
 * in for it, as one whose exports name no package.json (Lightning CSS)
 * can't be resolved by that.
 */
const folderOf = (from: string, name: string): string => {
  const found = (
    createRequire(path.join(from, "package.json")).resolve.paths(name) ?? []
  )
    .map((folder) => path.join(folder, name))
    .find((folder) => existsSync(path.join(folder, "package.json")));
  if (found === undefined) {
    throw new Error(`${name} isn't installed`);
  }
  return realpathSync(found);
};

const rolldown = folderOf(here, "rolldown");
const lightningcss = folderOf(here, "lightningcss");
const copied = new Map<string, string>([
  ["rolldown", rolldown],
  ["lightningcss", lightningcss],
  ["@jspm/core", folderOf(here, "@jspm/core")],
  ["@noble/hashes", folderOf(here, "@noble/hashes")],
]);
for (const [from, name] of [
  [rolldown, "@rolldown/pluginutils"],
  [rolldown, "@oxc-project/types"],
  [rolldown, binding],
  [lightningcss, "detect-libc"],
  [lightningcss, cssBinding],
] as const) {
  try {
    copied.set(name, folderOf(from, name));
  } catch {
    throw new Error(
      `${name} isn't installed: build the image on Linux x64 (glibc)`
    );
  }
}
for (const [name, from] of copied) {
  cpSync(from, path.join(out, "node_modules", name), {
    recursive: true,
    dereference: true,
  });
}
// Beside the bundled builder, where its plugin.ts finds them.
cpSync(path.join(here, "src", shimFolderName), path.join(out, shimFolderName), {
  recursive: true,
});

/** Every file and folder under `dir`, its time set to 0. */
const timeless = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    const at = path.join(dir, name);
    if (statSync(at).isDirectory()) {
      timeless(at);
    }
    utimesSync(at, 0, 0);
  }
};
timeless(out);
