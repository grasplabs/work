import { chunkBytes, readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
/**
 * The package builder, as it runs in its own isolate (a Dynamic Worker
 * core starts for each group of a build and each lock's stores, see
 * `startPackageBuilder`; on-prem, the sandbox host): no bindings, no network, no Node.js compatibility, and a
 * CPU limit. It stores a package version from its tarball, which core
 * checked against the lock's integrity (stored.ts), and builds an
 * approved lock from what was stored, reading only the files a build
 * loads (build.ts); or it builds a connector's own files as the
 * `connector` target (../connector.ts). Nothing it is handed ever runs.
 * Bytes too large for one message of an on-prem session go a piece at a
 * time, both ways, the same way wherever it runs.
 *
 * esbuild is its WebAssembly build, loaded with the isolate as a compiled
 * module (`esbuild.wasm`, from core's static assets): this isolate can't
 * compile WebAssembly from bytes, and doesn't need to.
 */
import type {
  GraspLock,
  PackageBuildState,
  PackageBuildStep,
  PackageImports,
  PackageStoreAnswer,
  StoredBlob,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

import sdkModule from "#connector-sdk";

import { assertNoBindings } from "../authority.ts";
import { buildConnector } from "../connector.ts";
import type { ConnectorBuild } from "../connector.ts";
import { buildLock } from "./build.ts";
import type { Built, PackageTarget } from "./build.ts";
import { startedEsbuild } from "./esbuild.ts";
import esbuildWasm from "./esbuild.wasm";
import { storeTarball } from "./stored.ts";
import type { StoredRead } from "./stored.ts";

/**
 * Writes the next piece of a file of the build, at most `chunkBytes`, by
 * the build that made it and the file: an entry's module, by the entry,
 * or a chunk the entries share, by its file (`<made>/<file>`).
 */
type WriteChunk = (file: string, chunk: Uint8Array) => Promise<unknown>;

const encoder = new TextEncoder();

export default class PackageBuilder extends WorkerEntrypoint {
  /**
   * Stores tarball `key`, `size` bytes, read through `read` a chunk at a
   * time, which depends in its lock on the packages `names`: its blob said
   * (`begin`), then written back through `write`, a piece at a time, in
   * order, and answered (stored.ts).
   */
  // RPC exposes prototype methods only, so these can't be static.
  async store(
    key: string,
    size: number,
    read: ChunkRead,
    names: string[],
    begin: (blob: StoredBlob) => Promise<unknown>,
    write: (piece: Uint8Array) => Promise<unknown>
  ): Promise<PackageStoreAnswer> {
    // Before a tarball is read: the isolate is checked as it is called.
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await storeTarball(
      key,
      await readWhole(read, key, size),
      names,
      begin,
      write
    );
  }

  /**
   * Builds the next group of `lock`'s entries the App imports, down to
   * what it takes of each (build.ts), from each package as stored
   * (`stored`), read through `read`, where the build stands (`from`, none
   * at first): each file a build made written back through `write`, a
   * piece at a time, as `<made>/<file>`, and the build done, naming them,
   * or where it stands for the next group, in an isolate of its own.
   */
  async build(
    lock: GraspLock,
    stored: Record<string, StoredPackage>,
    read: StoredRead,
    write: WriteChunk,
    target: PackageTarget,
    imports: PackageImports,
    from: PackageBuildState | undefined
  ): Promise<PackageBuildStep> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    const keep = async (made: string, built: Built): Promise<void> => {
      for (const [file, text] of [
        ...Object.entries(built.modules),
        ...Object.entries(built.chunks),
      ]) {
        const bytes = encoder.encode(text);
        for (let at = 0; at < bytes.byteLength; at += chunkBytes) {
          // In order: core appends each piece to the file's last.
          // oxlint-disable-next-line no-await-in-loop
          await write(`${made}/${file}`, bytes.subarray(at, at + chunkBytes));
        }
      }
    };
    return await buildLock(
      lock,
      stored,
      read,
      target,
      imports,
      esbuildWasm,
      from,
      keep
    );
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
}
