import { z } from "zod";

import { descriptorFromText } from "../app/descriptor-text.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";

// What the mirror rule (the compiler's mirror.ts) reads of a connector
// written on `defineConnector` besides its manifest: the path its routes are
// under, the vendor's spec its tools were generated from, and each tool's
// routes as declared with the descriptors of its arguments and its answer.
// Only running the connector's code says it, so it is read from the
// connector's isolate, which reaches nothing, and is untrusted: whoever
// reads it checks it with `declaredShapesSchema` before anything else.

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

/**
 * A descriptor as code of unknown origin answered it, checked as one read
 * from text is (`descriptorFromText`): refused unless it is one.
 */
const descriptorSchema = z.unknown().transform((value, context) => {
  try {
    return descriptorFromText(JSON.stringify(value));
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : String(error),
    });
    return z.NEVER;
  }
});

/** {@link DeclaredShapes} as a connector's isolate answered it: anything else is refused. */
export const declaredShapesSchema: z.ZodType<DeclaredShapes> = z.strictObject({
  base: z.string().optional(),
  openapi: z
    .strictObject({
      url: z.string(),
      sha256: z.string(),
      scheme: z.string().optional(),
    })
    .optional(),
  tools: z.record(
    z.string(),
    z.strictObject({
      routes: z.array(z.string()),
      args: z.record(z.string(), descriptorSchema),
      returns: descriptorSchema,
    })
  ),
});
