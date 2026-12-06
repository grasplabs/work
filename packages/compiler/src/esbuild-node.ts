import { build } from "esbuild-wasm";

/** This process's first build, once it has started: the others wait for it. */
let firstBuild: Promise<unknown> | undefined;

/**
 * esbuild-wasm's `build` in Node, which every Node caller of it goes
 * through: the first build of a process runs alone, the rest together.
 *
 * Why (a workaround of the dependency's, AGENTS.md's exceptions): in one
 * Node process on Windows, two builds that start at once fail one of them
 * with "The working directory … is not an absolute path". That much is
 * reproduced: it failed with two reads of every connector at once, and
 * passed once one build had finished first. esbuild-wasm runs Go compiled
 * to WebAssembly, which has no Windows of its own, and its binary holds
 * esbuild's check for Windows (`fs.CheckIfWindows`, which asks whether
 * `C:\` exists) and that refusal's text. That the check marks itself done
 * before its answer is in, so a build starting meanwhile reads a Windows
 * path as a POSIX one, is inferred from the symptom, not seen in the code.
 * Elsewhere the check answers no either way, and nothing waits but the
 * first build.
 */
export const esbuildInNode: typeof build = async (options) => {
  if (firstBuild === undefined) {
    const first = build(options);
    firstBuild = Promise.allSettled([first]);
    return await first;
  }
  await firstBuild;
  return await build(options);
};
