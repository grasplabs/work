/**
 * The digest of what a release build ships: the SHA-256 of its manifest,
 * keys sorted, without the two fields each build gives itself (`releaseId`,
 * a build's own until publish stamps the real one, and `createdAt`). Every
 * blob is in the manifest by its hash, the Workers' settings and bindings
 * by value, the commit and its subject too, so two builds of one commit
 * that ship the same bytes have the same digest, and any byte apart gives
 * another.
 *
 * The merge queue keeps the digest of the release its e2e stack ran on
 * (e2e/build.ts; CI's e2e-build); main's build of the same commit must
 * have it too before it's published (CI's release-as-tested). Only Node's
 * own modules, so that job runs it with nothing installed.
 *
 * Usage:
 *   node scripts/release/release-digest.ts <release dir>
 *     prints the digest of the release in <release dir> (release:build's --out)
 *   node scripts/release/release-digest.ts <release dir> <digest file>
 *     fails unless the release's digest is the one <digest file> holds
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The fields a build gives itself, which two builds of one commit never share. */
const ownFields = new Set(["releaseId", "createdAt"]);

/** A digest as this prints it: SHA-256, lowercase hex. */
const digestPattern = /^[\da-f]{64}$/u;

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        // By code unit, as JSON's keys are compared: no locale in it.
        .toSorted(([a], [b]) => Number(a > b) - Number(a < b))
        .map(([key, field]) => [key, sorted(field)])
    );
  }
  return value;
};

/** The digest of the release whose `manifest.json` is `manifestText`. */
const releaseDigest = (manifestText: string): string => {
  const manifest: unknown = JSON.parse(manifestText);
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest)
  ) {
    throw new Error("manifest.json isn't an object");
  }
  const shipped = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => !ownFields.has(key))
  );
  return createHash("sha256")
    .update(JSON.stringify(sorted(shipped)))
    .digest("hex");
};

if (import.meta.main) {
  const [releaseDir, digestFile] = process.argv.slice(2);
  if (releaseDir === undefined) {
    throw new Error(
      "usage: node scripts/release/release-digest.ts <release dir> [<digest file>]"
    );
  }
  const digest = releaseDigest(
    readFileSync(path.join(releaseDir, "manifest.json"), "utf-8")
  );
  if (digestFile === undefined) {
    console.info(digest);
  } else {
    const expected = readFileSync(digestFile, "utf-8").trim();
    if (!digestPattern.test(expected)) {
      throw new Error(`${digestFile} holds no release digest`);
    }
    if (digest === expected) {
      console.info(`This build is the one its tests ran on: ${digest}`);
    } else {
      console.error(
        `This build of the release is ${digest}; the build its tests ran on was ${expected}. The two builds of one commit differ: not published.`
      );
      process.exitCode = 1;
    }
  }
}
