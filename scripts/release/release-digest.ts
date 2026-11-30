/**
 * What a release build ships, and its digest: its manifest without the two
 * fields each build gives itself (`releaseId`, a build's own until publish
 * stamps the real one, and `createdAt`) and the commits it names
 * (`commits`, a description: `ownFields`), and the SHA-256 of that, keys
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
 * and when it doesn't, this says where: every field the digest covers.
 * Only Node's own modules, so that job runs it with nothing installed.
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

/**
 * The fields the digest leaves out: those a build gives itself, which two
 * builds of one commit never share (`releaseId`, `createdAt`), and the
 * commits it names (`commits`), read from however much git history the
 * checkout holds. Those are a description of the release, not what it
 * ships: unsigned text the admin only shows (its confirmation before a
 * change to Stable, a release's page), never decides anything from. Its
 * "goes back to an older release" warning compares release ids.
 */
const ownFields = new Set(["releaseId", "createdAt", "commits"]);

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

/** A value as one line of a report. */
const shown = (value: unknown): string => {
  const text = JSON.stringify(sorted(value)) ?? "undefined";
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

/**
 * The key each entry of `list` is known by, where every entry names one
 * of its own (a module or migration by `name`, a database by `binding`):
 * then entries are compared by it, and their order on its own.
 */
const keysOf = (list: unknown[]): string[] | undefined => {
  const keys = list.map((entry) => {
    const { name, binding } = fieldsOf(entry);
    const key = typeof name === "string" ? name : binding;
    return typeof key === "string" ? key : undefined;
  });
  return keys.every((key) => key !== undefined) &&
    new Set(keys).size === keys.length
    ? keys
    : undefined;
};

/** `list`'s entries by their keys (`keysOf`). */
const byKey = (list: unknown[], keys: string[]): Map<string, unknown> =>
  new Map(keys.map((key, index) => [key, list[index]]));

/** `keys`, those `other` has too, in their order. */
const common = (keys: string[], other: Map<string, unknown>): string[] =>
  keys.filter((key) => other.has(key));

/** Where field `key` is, under `at`: dotted, or in brackets when it isn't a name. */
const fieldAt = (at: string, key: string): string => {
  if (at === "") {
    return key;
  }
  return /^[\w$]+$/u.test(key) ? `${at}.${key}` : `${at}[${key}]`;
};

/**
 * Every place where `built` and `tested` differ, one line each: the very
 * structure the digest hashes, every field of it, objects by their keys,
 * lists by their entries' own keys (or positions) and their order.
 */
const differences = (
  built: unknown,
  tested: unknown,
  at = "",
  lines: string[] = []
): string[] => {
  if (canonical({ value: built }) === canonical({ value: tested })) {
    return lines;
  }
  const label = at === "" ? "the manifest" : at;
  if (built === undefined || tested === undefined) {
    lines.push(
      `${label}: only in ${built === undefined ? "the tested build" : "this build"}`
    );
    return lines;
  }
  if (Array.isArray(built) && Array.isArray(tested)) {
    const builtKeys = keysOf(built);
    const testedKeys = keysOf(tested);
    if (builtKeys !== undefined && testedKeys !== undefined) {
      const ours = byKey(built, builtKeys);
      const theirs = byKey(tested, testedKeys);
      for (const key of new Set([...builtKeys, ...testedKeys])) {
        differences(ours.get(key), theirs.get(key), `${at}[${key}]`, lines);
      }
      if (
        shown(common(builtKeys, theirs)) !== shown(common(testedKeys, ours))
      ) {
        lines.push(
          `${at} (order): ${shown(builtKeys)} here, ${shown(testedKeys)} tested`
        );
      }
      return lines;
    }
    for (
      let index = 0;
      index < Math.max(built.length, tested.length);
      index += 1
    ) {
      differences(built[index], tested[index], `${at}[${index}]`, lines);
    }
    return lines;
  }
  if (isFields(built) && isFields(tested)) {
    const keys = [...new Set([...Object.keys(built), ...Object.keys(tested)])];
    // The release's blob index (`assets`) last: each of its files is named
    // first by its path, under its Worker.
    for (const key of at === ""
      ? keys.toSorted((a, b) => Number(a === "assets") - Number(b === "assets"))
      : keys) {
      differences(built[key], tested[key], fieldAt(at, key), lines);
    }
    return lines;
  }
  lines.push(`${label}: ${shown(built)} here, ${shown(tested)} tested`);
  return lines;
};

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
      const differ = differences(built, tested);
      const listed = differ.slice(0, listedDifferences);
      const more = differ.length - listed.length;
      console.error(
        [
          `Not published: this build of the release is ${ours}, the merge queue's build of the same commit, which its tests ran on, ${theirs}.`,
          "",
          ...(differ.length === 0
            ? [
                "The manifests differ but no field-level difference was found: compare the two files.",
              ]
            : [
                `What differs (${differ.length}):`,
                ...listed.map((line) => `  ${line}`),
                ...(more > 0 ? [`  and ${more} more`] : []),
              ]),
          "",
          'What to do: "Re-run all jobs" on this run, which builds the release again. If it differs again, the build isn\'t reproducible or one of the two builds was tampered with: find which from the list above, and fix it through the merge queue; the next merge publishes its changes.',
        ].join("\n")
      );
      process.exitCode = 1;
    }
  }
}
