/**
 * Takes the platform's build (.github/actions/platform-build: one tar file,
 * uploaded as an artifact) into the checkout of a job that holds secrets
 * (Deploy platform's deploy and builder-smoke), as untrusted input: the
 * build ran the dependencies' code, which could have written anything into
 * its archive. So, before anything of it reaches the checkout:
 *
 * - every entry is listed and the archive refused, naming each, when one is
 *   anything but a file or a directory (a symbolic or hard link, a device),
 *   has an absolute path or a `..`, or lies outside what the build writes
 *   for the stage (`allowed`): never a script, a tool or a config the
 *   deploy runs or reads;
 * - it is extracted into a new empty directory, never into the checkout,
 *   and that directory is checked again: files and directories alone, each
 *   allowed;
 * - each output's place in the checkout is cleared, and only those outputs
 *   are copied in, with their times (the builder's image context keeps
 *   its files at time 0, so an unchanged builder makes the same layers).
 *
 * Of each Worker's build output it takes the code and the static files: the
 * Worker's config is the deploy's own (scripts/cf-deploy.ts), from the
 * checkout's wrangler.jsonc.
 *
 * `node scripts/platform-artifact.ts <stage> <archive>`, from the
 * repository's root.
 */
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { stageNamed } from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import { extract, list } from "tar";

/** Each Worker's build output (Build Output Specification v1). */
const workerOutputs = [
  "apps/deployer/.cloudflare/output",
  "apps/admin/.cloudflare/output",
];
/** The package builder's image context and its code's smoke answer: staging's alone. */
const builderOutputs = [
  "packages/builder/image",
  "packages/builder/smoke-answer.json",
];

/** What the build writes for `stage`, each copied into the checkout whole. */
export const platformOutputs = (stage: Stage): string[] => [
  ...workerOutputs,
  ...(stage === "staging" ? builderOutputs : []),
];

/**
 * Whether `entry`, a path relative to the repository's root without a
 * trailing slash, is what the build writes for `stage`: within a Worker's
 * output, its one Worker's code and static files, its config and the
 * output's, and the directories that hold them; nothing else (no other
 * Worker, no container).
 */
const allowed = (entry: string, stage: Stage): boolean => {
  for (const output of workerOutputs) {
    const worker = `${output}/v1/workers/default`;
    if (
      [
        output,
        `${output}/v1`,
        `${output}/v1/config.json`,
        `${output}/v1/workers`,
        worker,
        `${worker}/worker.config.json`,
        `${worker}/bundle`,
        `${worker}/assets`,
      ].includes(entry) ||
      entry.startsWith(`${worker}/bundle/`) ||
      entry.startsWith(`${worker}/assets/`)
    ) {
      return true;
    }
  }
  return (
    stage === "staging" &&
    (entry === "packages/builder/image" ||
      entry.startsWith("packages/builder/image/") ||
      entry === "packages/builder/smoke-answer.json")
  );
};

/**
 * What's wrong with an entry at `raw` of `kind` (file, directory or
 * anything else) for `stage`, or undefined when it is allowed.
 */
const problemWith = (
  raw: string,
  kind: "file" | "directory" | "other",
  stage: Stage
): string | undefined => {
  if (kind === "other") {
    return `${raw}: not a file or a directory`;
  }
  const entry = kind === "directory" ? raw.replace(/\/$/u, "") : raw;
  const parts = entry.split("/");
  if (
    entry.startsWith("/") ||
    entry.includes("\\") ||
    /\p{Cc}/u.test(entry) ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    return `${raw}: not a plain relative path`;
  }
  // The directories that hold the outputs, which extracting them makes.
  const holdsAnOutput =
    kind === "directory" &&
    platformOutputs(stage).some((output) => output.startsWith(`${entry}/`));
  return allowed(entry, stage) || holdsAnOutput
    ? undefined
    : `${raw}: not what the build writes`;
};

/** A tar entry's kind, by node-tar's type. */
const kindOf = (type: string): "file" | "directory" | "other" => {
  if (type === "File" || type === "OldFile") {
    return "file";
  }
  return type === "Directory" ? "directory" : "other";
};

/** Every file and directory under `dir`, relative to it, with its kind on disk. */
const onDisk = (
  dir: string,
  under = ""
): [string, "file" | "directory" | "other"][] =>
  readdirSync(path.join(dir, under)).flatMap((name) => {
    const relative = under === "" ? name : `${under}/${name}`;
    const stat = lstatSync(path.join(dir, relative));
    if (stat.isDirectory()) {
      return [[relative, "directory"] as const, ...onDisk(dir, relative)];
    }
    // A hard link to a file elsewhere is no copy of it.
    return [
      [relative, stat.isFile() && stat.nlink === 1 ? "file" : "other"] as const,
    ];
  });

/** Stops with every problem in `problems`, if any. */
const refuse = (archive: string, problems: (string | undefined)[]): void => {
  const found = problems.filter((problem) => problem !== undefined);
  if (found.length > 0) {
    throw new Error(
      `The platform build's archive ${archive} holds what the deploy doesn't take, so nothing of it was used:\n${found.join("\n")}`
    );
  }
};

/**
 * Takes the build's `archive` for `stage` into the checkout at `root`, or
 * stops naming everything wrong with it, having changed nothing there.
 */
export const unpackPlatform = async (
  archive: string,
  stage: Stage,
  root: string
): Promise<void> => {
  const entries: { path: string; type: string }[] = [];
  await list({
    file: archive,
    strict: true,
    onReadEntry: (entry) => {
      entries.push({ path: entry.path, type: entry.type });
    },
  });
  refuse(
    archive,
    entries.map((entry) => problemWith(entry.path, kindOf(entry.type), stage))
  );
  const work = mkdtempSync(
    path.join(process.env.RUNNER_TEMP ?? tmpdir(), "platform-")
  );
  try {
    await extract({ file: archive, cwd: work, strict: true });
    refuse(
      archive,
      onDisk(work).map(([entry, kind]) => problemWith(entry, kind, stage))
    );
    const outputs = platformOutputs(stage);
    refuse(
      archive,
      outputs.map((output) =>
        onDisk(work).some(([entry]) => entry === output)
          ? undefined
          : `${output}: missing`
      )
    );
    for (const output of outputs) {
      const target = path.join(root, output);
      rmSync(target, { recursive: true, force: true });
      mkdirSync(path.dirname(target), { recursive: true });
      cpSync(path.join(work, output), target, {
        recursive: true,
        preserveTimestamps: true,
        errorOnExist: true,
        force: false,
      });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const [stageName, archive] = process.argv.slice(2);
  const stage = stageNamed(stageName);
  if (stage === undefined || archive === undefined) {
    throw new Error(
      "Usage: node scripts/platform-artifact.ts <staging|production> <archive>"
    );
  }
  await unpackPlatform(archive, stage, process.cwd());
}
