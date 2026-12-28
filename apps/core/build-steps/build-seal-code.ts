/**
 * Writes the version of core's own part of a draft's seal into
 * dist/seal-code.js, which core imports as `#seal-code`
 * (src/apps/versions/seal-code.d.ts): a hash of the code that decides what a
 * seal holds beside the toolchain's output, which `compilerVersion` stands for.
 * A sealed draft is kept under a key that names it (src/apps/drafts/seals.ts),
 * so a change of that code seals every draft again, and a deploy that
 * changes none of it seals nothing again: nothing to remember to raise.
 * Core's build runs it, and its tests' setup.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** Core's folder. */
const coreDir = path.join(import.meta.dirname, "..");

/** The module core imports as `#seal-code`. */
const sealCodeModule = path.join(coreDir, "dist/seal-code.js");

/**
 * What decides a seal, by path from core's folder: what core inspects,
 * generates, checks, builds and packages (apps/versions/sealing.ts
 * `sealDraftRelease`, and the modules it runs for that: the builds and
 * their cache, apps/versions/builds.ts, packages/build.ts and
 * apps/versions/build-cache.ts; the package builder's answers as read and their
 * files as copied into a seal, packages/builder.ts and packages/files.ts, and
 * the package texts its inspection runs, apps/versions/server-packages.ts and
 * apps/functions/call-modules.ts; what the sandbox's answers are read as,
 * sandbox/host-client.ts; the definitions it seals, apps/apps.ts `versionTree`
 * and `draftDefinition` and versions/versions.ts `storedDefinition`; the
 * stores' rules it writes, data-stores/rules.ts), the entry it keeps
 * (apps/drafts/seals.ts), the release manifest it writes and the canonical JSON
 * and hashes it writes it with (shared's json.ts and encoding.ts), and the
 * whole of the runtime, whose host generates the App's modules and reads
 * its manifest and definition.
 * Not the rest of core: about half of it is imported on the way, and a
 * key of all of it would seal again at nearly every deploy.
 */
export const sealCode = [
  "src/apps/versions/releases.ts",
  "src/apps/versions/sealing.ts",
  "src/apps/versions/inspection.ts",
  "src/apps/versions/host-modules.ts",
  "src/bindings/bound-workflows.ts",
  "src/apps/versions/check-evidence.ts",
  "src/apps/versions/migration-run.ts",
  "src/apps/drafts/seals.ts",
  "src/apps/versions/builds.ts",
  "src/packages/build.ts",
  "src/packages/builder.ts",
  "src/packages/files.ts",
  "src/apps/versions/server-packages.ts",
  "src/apps/functions/call-modules.ts",
  "src/apps/versions/build-cache.ts",
  "src/sandbox/host-client.ts",
  "src/apps/apps.ts",
  "src/versions/versions.ts",
  "src/data-stores/rules.ts",
  "../../packages/shared/src/app-releases.ts",
  "../../packages/shared/src/json.ts",
  "../../packages/shared/src/encoding.ts",
  "../../packages/runtime/src",
];

/**
 * Every file of `at`, a file or a folder, but tests, by path: a test by
 * its file's name, never by a folder it is in (a checkout's, say).
 */
const filesOf = (at: string): string[] =>
  statSync(at).isDirectory()
    ? readdirSync(at, { recursive: true, encoding: "utf-8" })
        .map((name) => path.join(at, name))
        .filter(
          (file) =>
            statSync(file).isFile() && !path.basename(file).includes(".test.")
        )
    : [at];

/**
 * The version of the code that decides a seal: the hash of its files, in
 * path order, from core's folder `root` (this one's, but in its tests).
 */
export const sealCodeVersion = (root: string = coreDir): string => {
  const hash = createHash("sha256");
  const files = sealCode
    .flatMap((at) => filesOf(path.join(root, at)))
    .toSorted();
  for (const file of files) {
    hash
      .update(path.relative(root, file))
      .update("\0")
      .update(readFileSync(file))
      .update("\0");
  }
  return hash.digest("hex").slice(0, 16);
};

/**
 * Writes the version into `out`, leaving an unchanged module as it is, so
 * its time stays the same.
 */
export const writeSealCode = (out: string = sealCodeModule): void => {
  const text = `export default ${JSON.stringify(sealCodeVersion())};\n`;
  if (existsSync(out) && readFileSync(out, "utf-8") === text) {
    return;
  }
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
};

if (import.meta.main) {
  writeSealCode();
  console.info("Wrote the version of core's seal code");
}
