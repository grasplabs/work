/**
 * `file` as `ref` has it, or undefined where `ref` has no such file. Any
 * other failure (no such ref, a blob a partial clone couldn't fetch) throws:
 * read as "no such file", it would skip the comparison it was asked for.
 */
import { execFileSync } from "node:child_process";

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf-8" });

export const fileAt = (ref: string, file: string): string | undefined =>
  git("ls-tree", "--name-only", "--full-tree", ref, "--", file) === ""
    ? undefined
    : git("show", `${ref}:${file}`);
