/**
 * A WebAssembly module this repo builds from another project's source and
 * publishes as an asset of a pre-release of its own (oxc-wasm/, tsrs-wasm/):
 * downloaded once into the compiler's node_modules, by release, by
 * whatever needs it first (build.ts, the repo's tests; in CI, each job's
 * setup, .github/actions/oxc-wasm and tsrs-wasm), never by an install, so
 * installing needs no token; never built on an install, a pull request
 * or a release. A release build bundles it into the compiler's assets,
 * so a deployment never downloads it.
 *
 * A fresh clone needs nothing to download it: the asset's public address
 * takes no token. With `GITHUB_TOKEN` set, it comes through GitHub's API
 * instead, which keeps working if the repo is made private. Either way its
 * SHA-256 is checked against the pin: the token is for reading, not for
 * trust.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { z } from "zod";

/** One pinned module: which release holds it, and what it must hash to. */
export interface PinnedWasm {
  /** The asset's name, `oxc.wasm`. */
  readonly file: string;
  /** The release of this repo it is an asset of. */
  readonly release: string;
  /** Its SHA-256, as its pin.json pins it. */
  readonly sha256: string;
  /** The workflow that builds and publishes it, by its name. */
  readonly workflow: string;
  /** Its pin.json, by path in the repo. */
  readonly pin: string;
  /** What to do when its release isn't there, besides running the workflow. */
  readonly missing?: string;
}

const releaseSchema = z.object({
  assets: z.array(z.object({ name: z.string(), url: z.string() })),
});

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** Where `wasm` is kept, by release: a new pin is a new file. */
export const pinnedWasmPath = ({ file, release }: PinnedWasm): string =>
  path.join(
    import.meta.dirname,
    `node_modules/.cache/${path.basename(file, ".wasm")}-wasm/${release}/${file}`
  );

const download = async ({
  file,
  release,
  workflow,
  missing,
}: PinnedWasm): Promise<Uint8Array> => {
  const unavailable = (status: number): Error =>
    new Error(
      `Could not download ${file} of the release ${release} of grasplabs/work (${status}). Was the ${workflow} workflow run for this pin?${missing === undefined ? "" : ` ${missing}`} If the repo is private, set GITHUB_TOKEN to a token that reads it (GITHUB_TOKEN=$(gh auth token)).`
    );
  const bytesOf = async (response: Response): Promise<Uint8Array> => {
    if (!response.ok) {
      throw unavailable(response.status);
    }
    return new Uint8Array(await response.arrayBuffer());
  };
  const token = process.env.GITHUB_TOKEN ?? "";
  if (token === "") {
    return await bytesOf(
      await fetch(
        `https://github.com/grasplabs/work/releases/download/${release}/${file}`
      )
    );
  }
  const headers = {
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
  const found = await fetch(
    `https://api.github.com/repos/grasplabs/work/releases/tags/${release}`,
    { headers: { ...headers, accept: "application/vnd.github+json" } }
  );
  if (!found.ok) {
    throw unavailable(found.status);
  }
  const asset = releaseSchema
    .parse(await found.json())
    .assets.find(({ name }) => name === file);
  if (asset === undefined) {
    throw new Error(`The release ${release} has no ${file}`);
  }
  return await bytesOf(
    await fetch(asset.url, {
      headers: { ...headers, accept: "application/octet-stream" },
    })
  );
};

const pinned = (wasm: PinnedWasm, bytes: Uint8Array): Uint8Array => {
  const found = sha256(bytes);
  if (found !== wasm.sha256) {
    throw new Error(
      `${wasm.file} of ${wasm.release} has SHA-256 ${found}, not the ${wasm.sha256} ${wasm.pin} pins`
    );
  }
  return bytes;
};

/**
 * `wasm`'s bytes, downloaded first if they aren't kept yet, or if the
 * kept file isn't the pinned one (a pin changed back, a file cut short).
 */
export const pinnedWasmBytes = async (
  wasm: PinnedWasm
): Promise<Uint8Array> => {
  const kept = pinnedWasmPath(wasm);
  if (existsSync(kept)) {
    const bytes = readFileSync(kept);
    if (sha256(bytes) === wasm.sha256) {
      return bytes;
    }
  }
  const bytes = pinned(wasm, await download(wasm));
  mkdirSync(path.dirname(kept), { recursive: true });
  // Whole or not at all: a build reading it never finds half a file.
  const written = `${kept}.${process.pid}.tmp`;
  writeFileSync(written, bytes);
  renameSync(written, kept);
  return bytes;
};

/**
 * WebAssembly's `Module` as Node has it. The compiler's types are
 * Workers', where a Worker can't compile WebAssembly and `Module` is
 * abstract.
 */
export const NodeModule = z
  .custom<new (bytes: Uint8Array) => WebAssembly.Module>(
    (value) => typeof value === "function"
  )
  .parse(Reflect.get(WebAssembly, "Module"));
