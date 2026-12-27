import type { SpecList } from "@grasp-os/shared/connector-specs";

import type { ValueDescriptor } from "../common/value-descriptor.ts";

// What the mirror rule (the compiler's mirror.ts) reads of a connector
// written on `defineConnector` besides its manifest: the path its routes are
// under, the vendor's spec its tools were generated from, and each tool's
// routes as declared with the descriptors of its arguments and its answer.
// Only running the connector's code says it, so it is read from the
// connector's isolate, which reaches nothing, and is untrusted: whoever
// reads it checks it first, and holds each tool to its manifest's routes
// and contract (the compiler's `declaredShapesSchema` and `mirrorToolsOf`).

/** A tool as the mirror rule reads it: its routes as declared, and its shapes. */
interface DeclaredToolShapes {
  readonly routes: readonly string[];
  readonly args: Readonly<Record<string, ValueDescriptor>>;
  readonly returns: ValueDescriptor;
}

/**
 * The vendor's OpenAPI spec a connector's tools are generated from, as the
 * generated file records it: the address it is published at, its SHA-256,
 * and what the generator was told that the spec itself doesn't say, so
 * whoever reads the spec again reads the same tools in it.
 */
export interface DeclaredSpec {
  readonly url: string;
  readonly sha256: string;
  /** The spec's name for the security scheme it was read for. */
  readonly scheme?: string;
  /** The API's address, in place of the servers the spec names. */
  readonly server?: string;
  /** How the API answers its lists, where the spec doesn't say. */
  readonly list?: SpecList;
}

/** Metadata available to the release builder outside the execution manifest. */
export interface DeclaredShapes {
  /** The brand domain used to prepare a catalog logo. Grants no network access. */
  readonly domain?: string;
  readonly base?: string;
  readonly openapi?: DeclaredSpec;
  readonly tools: Readonly<Record<string, DeclaredToolShapes>>;
}
