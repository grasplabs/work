/**
 * The spec reader, as it runs in its own isolate (a Dynamic Worker core
 * starts for each call, see `startSpecReader`; on-prem, the sandbox host):
 * no bindings, no network, no Node.js compatibility, and a CPU limit. It
 * reads a vendor's OpenAPI spec, hostile input, into a connector's tools,
 * or holds a connector's tools to it (connector-spec.ts), and nothing
 * else. Apart from the bundler, so a connector's build never
 * loads the spec's parsers, and a spec's read never loads esbuild.
 * A spec too large for one message of an on-prem session comes a piece at
 * a time, the same way wherever it runs.
 */
import type { ChunkRead } from "@grasp-os/shared/chunks";
import { WorkerEntrypoint } from "cloudflare:workers";

import { assertNoBindings } from "./authority.ts";
import type { ConnectorToolsAnswer } from "./connector-check.ts";
import { connectorMirrorOf, connectorToolsOf } from "./connector-spec.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { GenerateOptions } from "./openapi-source.ts";

export default class SpecReader extends WorkerEntrypoint {
  /**
   * A connector's tools from its vendor's OpenAPI spec, of `size` bytes,
   * read through `read` a chunk at a time, which was read from `url`: the
   * source of its `tools.gen.ts`, or why the spec gives none.
   */
  // RPC exposes prototype methods only, so these can't be static.
  async connectorTools(
    size: number,
    read: ChunkRead,
    url: string,
    { scheme, reach }: Pick<GenerateOptions, "scheme" | "reach">
  ): Promise<ConnectorToolsAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The spec reader");
    // These two alone: connectorMirror refuses a connector that says what
    // its spec doesn't (`SpecReading`).
    return await connectorToolsOf(size, read, url, { scheme, reach });
  }

  /**
   * A connector's tools held to the mirror rule: the shapes its isolate
   * declared and the manifest it made (`declared`, `manifest`, untrusted),
   * and the spec its tools were generated from, of `size` bytes read
   * through `read`, if one is given (null: none).
   */
  async connectorMirror(
    declared: unknown,
    manifest: unknown,
    size: number | null,
    read: ChunkRead
  ): Promise<Diagnostic[]> {
    assertNoBindings(this.env, this.ctx.props, "The spec reader");
    return await connectorMirrorOf(declared, manifest, size, read);
  }
}
