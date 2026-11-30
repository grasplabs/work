/**
 * What names a build of tsrs.wasm, and so the release of this repo that
 * holds it: tsrs's version, the commit pin.json pins, and the hash of
 * build.sh, the one file of ours the bytes depend on (the stack size is
 * in it). A change to any of them is a release of another name, so a pin
 * can never name a build of another source or build.
 *
 * The version has one source: the catalog's `@tsrs/wasm`
 * (pnpm-workspace.yaml), the package whose JavaScript host runs the
 * module. build.sh fails unless the commit is that version's source.
 *
 * No dependencies: the Build tsrs WASM workflow runs it before anything
 * is installed. `node packages/compiler/tsrs-wasm/release.ts` prints the
 * release; with `--version`, the catalog's version.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;

const sha256 = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The catalog's `@tsrs/wasm`: `0.20.1-ts7.1.0-beta`. */
export const tsrsVersion = (): string => {
  const catalog = readFileSync(
    path.join(here, "../../../pnpm-workspace.yaml"),
    "utf-8"
  );
  const version = /^ {2}"@tsrs\/wasm": (?<version>[^\s#]+)$/mu.exec(catalog)
    ?.groups?.version;
  if (version === undefined) {
    throw new Error("pnpm-workspace.yaml's catalog has no @tsrs/wasm");
  }
  return version;
};

/** The release of this repo that holds the build of tsrs's `commit`. */
export const tsrsWasmRelease = (commit: string): string =>
  `tsrs-wasm-v${tsrsVersion()}-${commit.slice(0, 12)}-${sha256(readFileSync(path.join(here, "build.sh"))).slice(0, 12)}`;

if (import.meta.main) {
  const { values } = parseArgs({ options: { version: { type: "boolean" } } });
  if (values.version === true) {
    console.info(tsrsVersion());
  } else {
    // Read without Zod, as nothing is installed; wasm.ts checks its shape.
    const pin: unknown = JSON.parse(
      readFileSync(path.join(here, "pin.json"), "utf-8")
    );
    const commit: unknown =
      typeof pin === "object" && pin !== null
        ? Reflect.get(pin, "tsrs")
        : undefined;
    if (typeof commit !== "string") {
      throw new TypeError("pin.json has no tsrs");
    }
    console.info(tsrsWasmRelease(commit));
  }
}
