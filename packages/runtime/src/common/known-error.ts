import {
  knownErrorCodePattern,
  knownErrorDetailsMaxBytes,
  knownErrorMessageMaxLength,
  isKnownErrorCode,
  reservedErrorNamespaces,
} from "@grasp-os/shared/function-limits";
import { isPlainObject } from "@grasp-os/shared/json";

import { valueLimits } from "./value-descriptor.ts";
import type { JsonValue } from "./value-descriptor.ts";

// A server function or workflow throws a KnownError for a domain failure
// its caller can handle. The host checks the parts again when they cross
// an isolate boundary. Only the code, message and optional details reach
// the caller. Platform namespaces are reserved so a domain failure cannot
// pass for a platform failure.

const encoder = new TextEncoder();

/**
 * A copy of `value` if it is JSON (null, strings, booleans, finite
 * numbers, dense arrays and plain objects of those, without prototype
 * keys) at most `valueLimits.depth` deep; undefined otherwise.
 */
const jsonCopy = (value: unknown, depth = 1): JsonValue | undefined => {
  if (depth > valueLimits.depth) {
    return undefined;
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) {
        return undefined;
      }
      const item = jsonCopy(value[index], depth + 1);
      if (item === undefined) {
        return undefined;
      }
      items.push(item);
    }
    return items;
  }
  if (!isPlainObject(value)) {
    return undefined;
  }
  const copy: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    const item = jsonCopy(entry, depth + 1);
    if (item === undefined || key === "__proto__") {
      return undefined;
    }
    copy[key] = item;
  }
  return copy;
};

/**
 * `details` as an error may carry them: a JSON copy of at most
 * `knownErrorDetailsMaxBytes` bytes, or undefined when they are anything
 * else (too large, not JSON).
 */
export const knownErrorDetailsOf = (
  details: unknown
): JsonValue | undefined => {
  const copy = jsonCopy(details);
  if (copy === undefined) {
    return undefined;
  }
  const text = JSON.stringify(copy);
  return encoder.encode(text).byteLength <= knownErrorDetailsMaxBytes
    ? copy
    : undefined;
};

/** Which part of a `KnownError` can't be as given, and why. */
export interface KnownErrorProblem {
  readonly part: "code" | "message" | "details";
  readonly reason: string;
}

/**
 * Why `new KnownError(code, message, details)` would throw, or undefined
 * when it builds: the one set of rules an error is held to, by its
 * constructor and by whatever accepts an error before it is thrown (a
 * workflow's raise, checked when it is published).
 */
export const knownErrorProblemOf = (
  code: unknown,
  message: unknown,
  details?: unknown
): KnownErrorProblem | undefined => {
  if (!isKnownErrorCode(code)) {
    const namespace =
      typeof code === "string" ? code.slice(0, code.indexOf(".")) : "";
    return {
      part: "code",
      reason:
        typeof code === "string" &&
        knownErrorCodePattern.test(code) &&
        reservedErrorNamespaces.has(namespace)
          ? `code can't be in the platform's \`${namespace}\` namespace.`
          : "code is two or more dotted lower-case segments, e.g. `note.not_found`.",
    };
  }
  if (
    typeof message !== "string" ||
    message.length === 0 ||
    message.length > knownErrorMessageMaxLength
  ) {
    return {
      part: "message",
      reason: `message is between 1 and ${knownErrorMessageMaxLength} characters.`,
    };
  }
  if (details !== undefined && knownErrorDetailsOf(details) === undefined) {
    return {
      part: "details",
      reason: `details are JSON of at most ${knownErrorDetailsMaxBytes} bytes, ${valueLimits.depth} levels deep.`,
    };
  }
  return undefined;
};

/**
 * A domain failure in a server function or workflow. Use a stable dotted
 * code such as `note.not_found` outside platform namespaces. The message
 * must be safe to show and at most 500 code units long. Optional details
 * must fit in 16 KiB of JSON. Invalid arguments throw a `TypeError`,
 * which the caller sees as an unexpected failure.
 *
 * ```ts
 * if (!note) throw new KnownError("note.not_found", "The note is unavailable.");
 * ```
 */
export class KnownError extends Error {
  readonly code: string;
  readonly details?: JsonValue;

  constructor(code: string, message: string, details?: JsonValue) {
    // Typed loosely: JavaScript callers pass anything.
    const problem = knownErrorProblemOf(code, message, details);
    if (problem !== undefined) {
      throw new TypeError(`A KnownError ${problem.reason}`);
    }
    const copied =
      details === undefined ? undefined : knownErrorDetailsOf(details);
    super(message);
    this.name = "KnownError";
    this.code = code;
    if (copied !== undefined) {
      this.details = copied;
    }
  }
}
