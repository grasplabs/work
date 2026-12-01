import { chunkBytes, readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
/**
 * The package builder, as it runs in its own isolate (a Dynamic Worker
 * core starts for each build, see `startPackageBuilder`): no bindings, no
 * network, no Node.js compatibility, and a CPU limit. It is handed an
 * approved lock and its tarballs, which core checked against the lock's
 * integrity, and bundles them (build.ts), or a connector's own files,
 * which it builds as the `connector` target (../connector.ts); nothing it
 * is handed ever runs.
 *
 * esbuild is its WebAssembly build, loaded with the isolate as a compiled
 * module (`esbuild.wasm`, from core's static assets): this isolate can't
 * compile WebAssembly from bytes, and doesn't need to.
 */
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageImports,
  PackageTarball,
} from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

import sdkModule from "#connector-sdk";

import { assertNoBindings } from "../authority.ts";
import { buildConnector } from "../connector.ts";
import type { ConnectorBuild } from "../connector.ts";
import { buildLock } from "./build.ts";
import type { PackageTarget } from "./build.ts";
import { startedEsbuild } from "./esbuild.ts";
import esbuildWasm from "./esbuild.wasm";

/** A tarball as the on-prem sandbox host hands it over: its size, not its bytes. */
export interface TarballHeader {
  key: string;
  size: number;
}

/**
 * Writes the next piece of a file of the build, at most `chunkBytes`: an
 * entry's module, by the entry, or a chunk the entries share, by its file.
 */
type WriteChunk = (file: string, chunk: Uint8Array) => Promise<unknown>;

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

export default class PackageBuilder extends WorkerEntrypoint {
  /** Builds each entry of `lock` the App imports from `tarballs`, down to what it takes of it (build.ts). */
  // RPC exposes prototype methods only, so these can't be static.
  async build(
    lock: GraspLock,
    tarballs: PackageTarball[],
    target: PackageTarget,
    imports: PackageImports
  ): Promise<PackageBuildAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await buildLock(lock, taken(tarballs), target, imports, esbuildWasm);
  }

  /**
   * Builds the connector whose own files are `files`, by path, from its
   * `entry` (../connector.ts): the compiler's `connector` target.
   */
  async connector(
    files: Record<string, string>,
    entry: string
  ): Promise<ConnectorBuild> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    const read = (path: string): string | undefined =>
      Object.hasOwn(files, path) ? files[path] : undefined;
    return await buildConnector(
      { entry, read },
      sdkModule,
      await startedEsbuild(esbuildWasm)
    );
  }

  /**
   * `build`, with the tarballs read through `read` and each file written
   * back through `write`, a piece at a time, on the on-prem sandbox host,
   * where one message carries neither (apps/core/src/packages/build.ts):
   * the answer's modules and chunks are then empty.
   */
  async buildRead(
    lock: GraspLock,
    headers: TarballHeader[],
    read: ChunkRead,
    write: WriteChunk,
    target: PackageTarget,
    imports: PackageImports
  ): Promise<PackageBuildAnswer> {
    // Before a tarball is read: the isolate is checked as it is called.
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    // In order, each read only as the one before is unpacked.
    const tarballs =
      async function* tarballs(): AsyncGenerator<PackageTarball> {
        for (const { key, size } of headers) {
          // oxlint-disable-next-line no-await-in-loop
          yield { key, tarball: await readWhole(read, key, size) };
        }
      };
    const answer = await buildLock(
      lock,
      tarballs(),
      target,
      imports,
      esbuildWasm
    );
    if (!answer.ok) {
      return answer;
    }
    const written = async (
      files: Record<string, string>
    ): Promise<Record<string, string>> => {
      const empty: Record<string, string> = {};
      for (const [file, text] of Object.entries(files)) {
        const bytes = encoder.encode(text);
        for (let at = 0; at < bytes.byteLength; at += chunkBytes) {
          // In order: core appends each piece to the file's last.
          // oxlint-disable-next-line no-await-in-loop
          await write(file, bytes.subarray(at, at + chunkBytes));
        }
        empty[file] = "";
      }
      return empty;
    };
    return {
      ok: true,
      modules: await written(answer.modules),
      chunks: await written(answer.chunks),
      refused: answer.refused,
      commonJs: answer.commonJs,
    };
  }
}
