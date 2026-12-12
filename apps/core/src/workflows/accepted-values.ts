import { schemaFromDescriptor } from "@grasp-os/runtime/host";
import { canonicalJson } from "@grasp-os/shared/json";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { z } from "zod";

// A value as the native descriptor of a contract takes it: a workflow's
// input as a start takes it (workflow-starts.ts), an event's data as a
// run's inbox (event-contracts.ts) or an App's send
// (workflow-event-sends.ts) takes it. One check; each caller answers what
// is wrong with its own error code.

const jsonSchema = z.json();

/** What a descriptor made of a value (`acceptedBy`). */
export type Accepted =
  /** The value it took, normalized, and its canonical JSON. */
  | { ok: true; value: z.output<typeof jsonSchema>; text: string }
  /** What it said of each field: its path and the contract's words, never a value. */
  | { ok: false; issues: { path: string[]; message: string }[] }
  /** Taken, but not JSON, or past what a function's arguments may be. */
  | { ok: false; refused: "not_json" | "too_large" };

/** `value` as `descriptor` (its JSON text) takes it (`Accepted`). */
export const acceptedBy = (descriptor: string, value: unknown): Accepted => {
  const checked = schemaFromDescriptor(descriptor)["~standard"].validate(value);
  if ("then" in checked) {
    throw new Error("A contract's schema validated asynchronously");
  }
  if (checked.issues !== undefined) {
    return {
      ok: false,
      issues: checked.issues.map(({ path, message }) => ({
        path: (path ?? []).map(String),
        message,
      })),
    };
  }
  const parsed = jsonSchema.safeParse(checked.value);
  if (!parsed.success) {
    return { ok: false, refused: "not_json" };
  }
  const text = canonicalJson(parsed.data);
  if (
    new TextEncoder().encode(text).byteLength > platformLimits.functionArgsBytes
  ) {
    return { ok: false, refused: "too_large" };
  }
  return { ok: true, value: parsed.data, text };
};
