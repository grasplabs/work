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
export interface DeclaredToolShapes {
  readonly routes: readonly string[];
  readonly args: Readonly<Record<string, ValueDescriptor>>;
  readonly returns: ValueDescriptor;
}

/** What a declared connector says of itself for the mirror rule. */
export interface DeclaredShapes {
  readonly base?: string;
  /** The spec its tools were generated from: where it was read, its SHA-256, and the scheme it was read for. */
  readonly openapi?: {
    readonly url: string;
    readonly sha256: string;
    readonly scheme?: string;
  };
  readonly tools: Readonly<Record<string, DeclaredToolShapes>>;
}
