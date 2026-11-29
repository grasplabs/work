/**
 * What a release build ships, and its digest: its manifest without the two
 * fields each build gives itself (`releaseId`, a build's own until publish
 * stamps the real one, and `createdAt`), and the SHA-256 of that, keys
 * sorted. Every blob is in the manifest by its hash, the Workers' settings
 * and bindings by value, the commit and its subject too, so two builds of
 * one commit that ship the same bytes have the same digest, and any byte
 * apart gives another. The manifest alone: that each blob is the bytes its
 * hash names is checked where the release is read for publishing and
 * importing (upload-release.ts, the admin's import).
 *
 * The merge queue keeps what the release its e2e stack ran on ships
 * (e2e/build.ts; CI's e2e-build, `release-tested`); main's build of the same
 * commit is published only if it ships the same (CI's release-as-tested),
 * and when it doesn't, this says which modules, migrations, static files
 * and settings differ. Only Node's own modules, so that job runs it with
 * nothing installed.
 *
 * Usage:
 *   node scripts/release/release-digest.ts tested <release dir> <file>
 *     writes what the release in <release dir> (release:build's --out)
 *     ships to <file>, and prints its digest
 *   node scripts/release/release-digest.ts compare <release dir> <file>
 *     fails, listing what differs, unless the release ships what <file>
 *     (written by `tested`) says
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The fields a build gives itself, which two builds of one commit never share. */
const ownFields = new Set(["releaseId", "createdAt"]);

/**
 * The largest file `compare` reads as the tested release: a manifest the
 * admin imports is at most 1 MB (MAX_MANIFEST_BYTES, manifest-lib.ts), and
 * this one comes from another run.
 */
const maxTestedBytes = 4 * 1024 * 1024;

/** How many differences a mismatch lists before it only counts the rest. */
const listedDifferences = 40;

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value`'s fields, or none: a manifest is read as data, never trusted to have a shape. */
const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {});

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (isFields(value)) {
    return Object.fromEntries(
      Object.entries(value)
        // By code unit, as JSON's keys are compared: no locale in it.
        .toSorted(([a], [b]) => Number(a > b) - Number(a < b))
        .map(([key, field]) => [key, sorted(field)])
    );
  }
  return value;
};

/** What the manifest `text` says a release ships. */
const shippedOf = (text: string): Fields => {
  const manifest: unknown = JSON.parse(text);
  if (!isFields(manifest) || !isFields(manifest.workers)) {
    throw new Error("that isn't a release manifest");
  }
  return Object.fromEntries(
    Object.entries(manifest).filter(([key]) => !ownFields.has(key))
  );
};

const canonical = (shipped: Fields): string => JSON.stringify(sorted(shipped));

const digestOf = (shipped: Fields): string =>
  createHash("sha256").update(canonical(shipped)).digest("hex");

/**
 * Each thing `shipped` names, by a label that says what it is, with what
 * it is: every module, migration and static file by its hash, and every
 * other field of the release and of each Worker by its value.
 */
const partsOf = (shipped: Fields): Map<string, string> => {
  const parts = new Map<string, string>();
  for (const [key, value] of Object.entries(shipped)) {
    // Every static file is in its Worker's asset manifest below too.
    if (key !== "workers" && key !== "assets") {
      parts.set(`setting ${key}`, canonical({ value }));
    }
  }
  for (const [worker, entry] of Object.entries(fieldsOf(shipped.workers))) {
    const fields = fieldsOf(entry);
    for (const [key, value] of Object.entries(fields)) {
      if (!["modules", "d1Databases", "assets"].includes(key)) {
        parts.set(`${worker} setting ${key}`, canonical({ value }));
      }
    }
    for (const module of listOf(fields.modules)) {
      const { name, sha256 } = fieldsOf(module);
      parts.set(`${worker} module ${String(name)}`, String(sha256));
    }
    for (const database of listOf(fields.d1Databases)) {
      const { binding, migrations } = fieldsOf(database);
      for (const migration of listOf(migrations)) {
        const { name, sha256 } = fieldsOf(migration);
        parts.set(
          `${worker} migration ${String(binding)}/${String(name)}`,
          String(sha256)
        );
      }
      parts.set(
        `${worker} setting d1Databases ${String(binding)}`,
        canonical({ ...fieldsOf(database), migrations: undefined })
      );
    }
    const { manifest: files, ...assets } = fieldsOf(fields.assets);
    for (const [file, asset] of Object.entries(fieldsOf(files))) {
      parts.set(`${worker} static file ${file}`, String(fieldsOf(asset).hash));
    }
    parts.set(`${worker} setting assets`, canonical(assets));
  }
  return parts;
};

/** What differs between two releases' parts, one line each. */
const differences = (
  built: Map<string, string>,
  tested: Map<string, string>
): string[] =>
  [...new Set([...built.keys(), ...tested.keys()])]
    .toSorted()
    .flatMap((label) => {
      const ours = built.get(label);
      const theirs = tested.get(label);
      if (ours === theirs) {
        return [];
      }
      if (ours === undefined) {
        return [`${label}: only in the tested build`];
      }
      return [
        theirs === undefined
          ? `${label}: only in this build`
          : `${label}: ${ours.slice(0, 64)} here, ${theirs.slice(0, 64)} tested`,
      ];
    });

const releaseIn = (dir: string): Fields =>
  shippedOf(readFileSync(path.join(dir, "manifest.json"), "utf-8"));

const testedIn = (file: string): Fields => {
  if (statSync(file).size > maxTestedBytes) {
    throw new Error(`${file} is larger than a release manifest`);
  }
  return shippedOf(readFileSync(file, "utf-8"));
};

if (import.meta.main) {
  const [mode, releaseDir, file] = process.argv.slice(2);
  if (
    (mode !== "tested" && mode !== "compare") ||
    releaseDir === undefined ||
    file === undefined
  ) {
    throw new Error(
      "usage: node scripts/release/release-digest.ts tested|compare <release dir> <file>"
    );
  }
  const built = releaseIn(releaseDir);
  if (mode === "tested") {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(sorted(built), null, 2)}\n`);
    console.info(`The tested release: ${digestOf(built)}`);
  } else {
    const tested = testedIn(file);
    const ours = digestOf(built);
    const theirs = digestOf(tested);
    if (ours === theirs) {
      console.info(`This build is the one its tests ran on: ${ours}`);
    } else {
      const differ = differences(partsOf(built), partsOf(tested));
      const listed = differ.slice(0, listedDifferences);
      const more = differ.length - listed.length;
      console.error(
        [
          `Not published: this build of the release is ${ours}, the merge queue's build of the same commit, which its tests ran on, ${theirs}.`,
          "",
          `What differs (${differ.length}):`,
          ...listed.map((line) => `  ${line}`),
          ...(more > 0 ? [`  and ${more} more`] : []),
          "",
          'What to do: "Re-run all jobs" on this run, which builds the release again. If it differs again, the build isn\'t reproducible or one of the two builds was tampered with: find which from the list above, and fix it through the merge queue; the next merge publishes its changes.',
        ].join("\n")
      );
      process.exitCode = 1;
    }
  }
}
