/**
 * Takes the platform's build (.github/actions/platform-build: one tar file,
 * uploaded as an artifact) into the checkout of a job that holds secrets
 * (Deploy platform's deploy, and CI's builder-smoke), as untrusted input: the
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
  closeSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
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

type Kind = "file" | "directory" | "other";

/**
 * Whether `entry`, a path relative to the repository's root without a
 * trailing slash, of `kind`, is what the build writes for `stage`: within
 * a Worker's output, its one Worker's code and static files, its config
 * and the output's, as files, and the directories that hold them; nothing
 * else (no other Worker, no container).
 */
const allowed = (entry: string, kind: Kind, stage: Stage): boolean => {
  const files: string[] = [];
  const directories: string[] = [];
  const trees: string[] = [];
  for (const output of workerOutputs) {
    const worker = `${output}/v1/workers/default`;
    files.push(`${output}/v1/config.json`, `${worker}/worker.config.json`);
    directories.push(output, `${output}/v1`, `${output}/v1/workers`, worker);
    trees.push(`${worker}/bundle`, `${worker}/assets`);
  }
  if (stage === "staging") {
    files.push("packages/builder/smoke-answer.json");
    trees.push("packages/builder/image");
  }
  // The directories that hold the outputs, which extracting them makes.
  directories.push(
    ...[...files, ...trees].flatMap((output) =>
      output
        .split("/")
        .slice(0, -1)
        .map((_, at, parts) => parts.slice(0, at + 1).join("/"))
    )
  );
  return (
    (kind === "file" && files.includes(entry)) ||
    (kind === "directory" &&
      (directories.includes(entry) || trees.includes(entry))) ||
    trees.some((tree) => entry.startsWith(`${tree}/`))
  );
};

/**
 * The most an archive may hold, in bytes and in entries: about ten and
 * forty times staging's (54 MB, 480 entries in December 2026). A plain
 * tar's files hold no more than the archive, as it is refused compressed.
 */
const maxBytes = 512 * 1024 * 1024;
const maxEntries = 20_000;

/**
 * What's wrong with an entry at `raw` of `kind`, with `mode` and any
 * `linkpath`, for `stage`, or undefined when it is allowed.
 */
const problemWith = (
  raw: string,
  kind: Kind,
  stage: Stage,
  mode = 0,
  linkpath?: string
): string | undefined => {
  if (kind === "other" || linkpath !== undefined) {
    return `${raw}: not a file or a directory`;
  }
  // setuid, setgid or sticky (the mode's bits 0o7000): never what a build
  // writes.
  if (Math.floor(mode / 0o1000) % 8 !== 0) {
    return `${raw}: special mode bits`;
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
  return allowed(entry, kind, stage)
    ? undefined
    : `${raw}: not what the build writes`;
};

/** A tar entry's kind, by node-tar's type. */
const kindOf = (type: string): Kind => {
  if (type === "File" || type === "OldFile") {
    return "file";
  }
  return type === "Directory" ? "directory" : "other";
};

/** Every file and directory under `dir`, relative to it, with its kind and mode on disk. */
const onDisk = (dir: string, under = ""): [string, Kind, number][] =>
  readdirSync(path.join(dir, under)).flatMap((name) => {
    const relative = under === "" ? name : `${under}/${name}`;
    const stat = lstatSync(path.join(dir, relative));
    if (stat.isDirectory()) {
      return [
        [relative, "directory", stat.mode] as const,
        ...onDisk(dir, relative),
      ];
    }
    // A hard link to a file elsewhere is no copy of it.
    return [
      [
        relative,
        stat.isFile() && stat.nlink === 1 ? "file" : "other",
        stat.mode,
      ] as const,
    ];
  });

/** Whether `head`, an archive's first bytes, starts as gzip, zstd, bzip2 or xz does. */
const compressed = (head: Uint8Array): boolean =>
  [
    [0x1f, 0x8b],
    [0x28, 0xb5, 0x2f, 0xfd],
    [0x42, 0x5a, 0x68],
    [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00],
  ].some((magic) => magic.every((byte, at) => head[at] === byte));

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
  // A plain tar, as the build writes it: the reader would decompress gzip
  // or zstd by their first bytes, with no bound on what comes out.
  const { size } = statSync(archive);
  const head = new Uint8Array(512);
  const handle = openSync(archive, "r");
  try {
    readSync(handle, head, 0, head.length, 0);
  } finally {
    closeSync(handle);
  }
  const tarMagic = new TextDecoder().decode(head.subarray(257, 262));
  if (size > maxBytes || tarMagic !== "ustar" || compressed(head)) {
    refuse(archive, [
      size > maxBytes
        ? `${size} bytes: more than ${maxBytes}`
        : "not a plain tar archive",
    ]);
  }
  const entries: {
    path: string;
    type: string;
    mode?: number;
    linkpath?: string;
  }[] = [];
  await list({
    file: archive,
    strict: true,
    onEntry: (entry) => {
      if (entries.length >= maxEntries) {
        throw new Error(
          `The platform build's archive ${archive} holds more than ${maxEntries} entries, so nothing of it was used`
        );
      }
      entries.push({
        path: entry.path,
        type: entry.type,
        mode: entry.mode,
        // Its header's too: a file's own link target is dropped from it.
        linkpath: [entry.linkpath, entry.header.linkpath].find(
          (target) => target !== undefined && target !== ""
        ),
      });
    },
  });
  refuse(
    archive,
    entries.map((entry) =>
      problemWith(
        entry.path,
        kindOf(entry.type),
        stage,
        entry.mode,
        entry.linkpath
      )
    )
  );
  const work = mkdtempSync(
    path.join(process.env.RUNNER_TEMP ?? tmpdir(), "platform-")
  );
  try {
    await extract({ file: archive, cwd: work, strict: true });
    refuse(
      archive,
      onDisk(work).map(([entry, kind, mode]) =>
        problemWith(entry, kind, stage, mode)
      )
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
