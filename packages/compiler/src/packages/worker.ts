import { chunkBytes, readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
/**
 * The package builder, as it runs in its own isolate (a Dynamic Worker
 * core starts for each build, see `startPackageBuilder`): no bindings, no
 * network, no Node.js compatibility, and a CPU limit. It is handed an
 * approved lock and its tarballs, which core checked against the lock's
 * integrity, and bundles them (build.ts); nothing it is handed ever runs.
 *
 * esbuild is its WebAssembly build, loaded with the isolate as a compiled
 * module (`esbuild.wasm`, from core's static assets): this isolate can't
 * compile WebAssembly from bytes, and doesn't need to.
 */
import type {
  GraspLock,
  PackageBuildAnswer,
  PackagePrebuildAnswer,
  PackageTarball,
} from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

import { assertNoBindings } from "../authority.ts";
import { buildLock, prebuildLock } from "./build.ts";
import type { PackageTarget, PrebuildPlan } from "./build.ts";
import esbuildWasm from "./esbuild.wasm";

/** A tarball as the on-prem sandbox host hands it over: its size, not its bytes. */
export interface TarballHeader {
  key: string;
  size: number;
}

/** Writes the next chunk of entry `entry`'s module, at most `chunkBytes`. */
type WriteChunk = (entry: string, chunk: Uint8Array) => Promise<unknown>;

const encoder = new TextEncoder();

/**
 * `items`, each taken out as it is given: none is held here once used.
 *
 * @yields {T} each of `items`, in order
 */
const taken = function* taken<T>(items: T[]): Generator<T> {
  for (let item = items.shift(); item !== undefined; item = items.shift()) {
    yield item;
  }
};

/**
 * The tarballs `headers` name, read through `read` in order, each only as
 * the one before is unpacked.
 *
 * @yields {PackageTarball} each tarball, read whole
 */
const readTarballs = async function* readTarballs(
  headers: readonly TarballHeader[],
  read: ChunkRead
): AsyncGenerator<PackageTarball> {
  for (const { key, size } of headers) {
    // oxlint-disable-next-line no-await-in-loop
    yield { key, tarball: await readWhole(read, key, size) };
  }
};

/** Writes `text` back through `write` under `name`, a chunk at a time, in order. */
const writeChunks = async (
  write: WriteChunk,
  name: string,
  text: string
): Promise<void> => {
  const bytes = encoder.encode(text);
  for (let at = 0; at < bytes.byteLength; at += chunkBytes) {
    // oxlint-disable-next-line no-await-in-loop -- core appends each chunk to the last
    await write(name, bytes.subarray(at, at + chunkBytes));
  }
};

export default class PackageBuilder extends WorkerEntrypoint {
  /** Builds each entry of `lock` from `tarballs` (build.ts). */
  // RPC exposes prototype methods only, so these can't be static.
  async build(
    lock: GraspLock,
    tarballs: PackageTarball[],
    target: PackageTarget
  ): Promise<PackageBuildAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await buildLock(lock, taken(tarballs), target, esbuildWasm);
  }

  /** Builds what a page imports of `lock`, as files of each package's own build (build.ts `prebuildLock`). */
  async prebuild(
    lock: GraspLock,
    tarballs: PackageTarball[],
    plan: PrebuildPlan
  ): Promise<PackagePrebuildAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await prebuildLock(lock, taken(tarballs), plan, esbuildWasm);
  }

  /**
   * `prebuild` as `buildRead` reads and writes: each file's code written
   * back through `write` by its address, the answer's codes then empty.
   */
  async prebuildRead(
    lock: GraspLock,
    headers: TarballHeader[],
    read: ChunkRead,
    write: WriteChunk,
    plan: PrebuildPlan
  ): Promise<PackagePrebuildAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    const answer = await prebuildLock(
      lock,
      readTarballs(headers, read),
      plan,
      esbuildWasm
    );
    if (!answer.ok) {
      return answer;
    }
    const files: PackagePrebuildAnswer & { ok: true } = {
      ...answer,
      files: {},
    };
    for (const [address, file] of Object.entries(answer.files)) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as `buildRead`'s
      await writeChunks(write, address, file.code);
      files.files[address] = { ...file, code: "" };
    }
    return files;
  }

  /**
   * `build`, with the tarballs read through `read` and each module written
   * back through `write`, a chunk at a time, on the on-prem sandbox host,
   * where one message carries neither (apps/core/src/packages/builder.ts):
   * the answer's modules are then empty.
   */
  async buildRead(
    lock: GraspLock,
    headers: TarballHeader[],
    read: ChunkRead,
    write: WriteChunk,
    target: PackageTarget
  ): Promise<PackageBuildAnswer> {
    // Before a tarball is read: the isolate is checked as it is called.
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    const answer = await buildLock(
      lock,
      readTarballs(headers, read),
      target,
      esbuildWasm
    );
    if (!answer.ok) {
      return answer;
    }
    const modules: Record<string, string> = {};
    for (const [entry, text] of Object.entries(answer.modules)) {
      // oxlint-disable-next-line no-await-in-loop -- in order: core appends each chunk to the module's last
      await writeChunks(write, entry, text);
      modules[entry] = "";
    }
    return { ok: true, modules, refused: answer.refused };
  }
}
