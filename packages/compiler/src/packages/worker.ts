import { chunkBytes, readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
/**
 * The package builder, as it runs in its own isolate (a Dynamic Worker
 * core starts for each build, see `startPackageBuilder`; on-prem, the
 * sandbox host): no bindings, no network, no Node.js compatibility, and a
 * CPU limit. It stores a package version from its tarball, which core
 * checked against the lock's integrity (stored.ts), and builds an
 * approved lock from what was stored, reading only the files a build
 * loads (build.ts); or it builds a connector's own files as the
 * `connector` target (../connector.ts); or an App release's server code
 * as the instance each call evaluates afresh (../server-instance.ts).
 * Nothing it is handed ever runs.
 * Bytes too large for one message of an on-prem session go a piece at a
 * time, both ways, the same way wherever it runs.
 *
 * esbuild is its WebAssembly build, loaded with the isolate as a compiled
 * module (`esbuild.wasm`, from core's static assets): this isolate can't
 * compile WebAssembly from bytes, and doesn't need to.
 */
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageImports,
  PackageStoreAnswer,
  PackageTypesAnswer,
  PackageTypesLock,
  StoredBlob,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

import sdkModules from "#connector-sdk";

import { assertNoBindings } from "../authority.ts";
import { buildConnector } from "../connector.ts";
import type { ConnectorBuild } from "../connector.ts";
import { buildServerInstance } from "../server-instance.ts";
import type { ServerInstanceBuild } from "../server-instance.ts";
import { buildLock } from "./build.ts";
import type { PackageTarget } from "./build.ts";
import { startedEsbuild } from "./esbuild.ts";
import esbuildWasm from "./esbuild.wasm";
import { storeTarball } from "./stored.ts";
import type { StoredRead } from "./stored.ts";
import { packageTypesOf } from "./types.ts";

/**
 * Writes the next piece of a file of the build, at most `chunkBytes`: an
 * entry's module, by the entry, or a chunk the entries share, by its file.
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
   * The types of the packages `lock`'s own packages and their types
   * reach, for the type check of the App code that imports them
   * (types.ts), from each package as stored (`stored`), read through
   * `read`; written back as one blob, said first (`begin`), then through
   * `write`, a piece at a time.
   */
  async types(
    lock: GraspLock,
    types: PackageTypesLock,
    stored: Record<string, StoredPackage>,
    read: StoredRead,
    begin: (blob: { size: number; sha256: string }) => Promise<unknown>,
    write: (piece: Uint8Array) => Promise<unknown>
  ): Promise<PackageTypesAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await packageTypesOf(lock, types, stored, read, begin, write);
  }

  /**
   * Builds each entry of `lock` the App imports, down to what it takes of
   * it (build.ts), from each package as stored (`stored`), read through
   * `read`; each file of the build written back through `write`, a piece
   * at a time, so the answer's modules and chunks are empty.
   */
  async build(
    lock: GraspLock,
    stored: Record<string, StoredPackage>,
    read: StoredRead,
    write: WriteChunk,
    target: PackageTarget,
    imports: PackageImports
  ): Promise<PackageBuildAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    const answer = await buildLock(
      lock,
      stored,
      read,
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
      sdkModules,
      await startedEsbuild(esbuildWasm)
    );
  }

  /**
   * Builds the server instance of a release's `modules`, by flat name, from
   * its App's entry and its SDK's runner (../server-instance.ts).
   */
  async serverInstance(
    modules: Record<string, string>,
    names: { app: string; runner: string }
  ): Promise<ServerInstanceBuild> {
    assertNoBindings(this.env, this.ctx.props, "The package builder");
    return await buildServerInstance(
      modules,
      names,
      await startedEsbuild(esbuildWasm)
    );
  }
}
