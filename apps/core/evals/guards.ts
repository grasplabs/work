import { execFileSync } from "node:child_process";

// What a run against a real model must have before anything starts: it
// costs money, so each paid config here asks for these at its top.

/**
 * The most the run may spend, in US dollars, from the shell's `name`. The
 * budget stops new work; the provider key's own limit is the hard cap.
 */
export const budgetOf = (name: string): number => {
  const budgetUsd = Number(process.env[name]);
  if (!(Number.isFinite(budgetUsd) && budgetUsd > 0)) {
    throw new Error(`A real-model run needs ${name}, in US dollars`);
  }
  return budgetUsd;
};

/** A provider's real key, from the shell's `name`: never committed. */
export const keyOf = (name: string): string => {
  const key = process.env[name] ?? "";
  if (key === "") {
    throw new Error(
      `A real-model run needs ${name}, the key of the model's provider`
    );
  }
  return key;
};

const git = (...args: string[]): string =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    encoding: "utf-8",
  }).trim();

/**
 * The commit a run measures, and whether the checkout differs from it. CI
 * writes its log into the checkout, so it leaves out `untracked` files.
 */
export const checkoutOf = ({ untracked }: { untracked: boolean }) => ({
  sha: git("rev-parse", "HEAD"),
  dirty:
    git(
      "status",
      "--porcelain",
      `--untracked-files=${untracked ? "normal" : "no"}`
    ) !== "",
});
