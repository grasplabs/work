/**
 * The bundler, as it runs in its own isolate (a Dynamic Worker core
 * starts for each runner, see `startBundler`; on-prem, the sandbox host):
 * no bindings, no network, no Node.js compatibility, and a CPU limit. It
 * builds a connector's own files as the `connector` target (connector.ts),
 * and bundles an App's published pages (page-bundle.ts). Nothing it is
 * handed ever runs.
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
import { bundlePages } from "./page-bundle.ts";
import type { PageBundle, PageModules } from "./page-bundle.ts";

export default class Bundler extends WorkerEntrypoint {
  /**
   * Builds the connector whose own files are `files`, by path, from its
   * `entry` (connector.ts): the compiler's `connector` target.
   */
  // RPC exposes prototype methods only, so this can't be static.
  async connector(
    files: Record<string, string>,
    entry: string
  ): Promise<ConnectorBuild> {
    assertNoBindings(this.env, this.ctx.props, "The bundler");
    const read = (path: string): string | undefined =>
      Object.hasOwn(files, path) ? files[path] : undefined;
    return await buildConnector(
      { entry, read },
      sdkModules,
      await startedEsbuild(esbuildWasm)
    );
  }

  /** Bundles an App's pages for a release (page-bundle.ts). */
  async pages(pages: PageModules): Promise<PageBundle> {
    assertNoBindings(this.env, this.ctx.props, "The bundler");
    return await bundlePages(pages, await startedEsbuild(esbuildWasm));
  }
}
