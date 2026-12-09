/**
 * The connector builder, as it runs in its own isolate (a Dynamic Worker
 * core starts for each build, see `startConnectorBuilder`; on-prem, the
 * sandbox host): no bindings, no network, no Node.js compatibility, and a
 * CPU limit. It builds a connector's own files as the `connector` target
 * (connector.ts). Nothing it is handed ever runs.
 *
 * esbuild is its WebAssembly build, loaded with the isolate as a compiled
 * module (`esbuild.wasm`, from core's static assets): this isolate can't
 * compile WebAssembly from bytes, and doesn't need to.
 */
import { WorkerEntrypoint } from "cloudflare:workers";

import sdkModules from "#connector-sdk";

import { assertNoBindings } from "./authority.ts";
import { buildConnector } from "./connector.ts";
import type { ConnectorBuild } from "./connector.ts";
import { startedEsbuild } from "./esbuild.ts";
import esbuildWasm from "./esbuild.wasm";

export default class ConnectorBuilder extends WorkerEntrypoint {
  /**
   * Builds the connector whose own files are `files`, by path, from its
   * `entry` (connector.ts): the compiler's `connector` target.
   */
  // RPC exposes prototype methods only, so this can't be static.
  async connector(
    files: Record<string, string>,
    entry: string
  ): Promise<ConnectorBuild> {
    assertNoBindings(this.env, this.ctx.props, "The connector builder");
    const read = (path: string): string | undefined =>
      Object.hasOwn(files, path) ? files[path] : undefined;
    return await buildConnector(
      { entry, read },
      sdkModules,
      await startedEsbuild(esbuildWasm)
    );
  }
}
