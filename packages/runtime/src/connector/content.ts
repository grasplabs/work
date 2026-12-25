import type { z } from "zod";

import type { readAsSchema } from "./manifest.ts";
import { ToolError } from "./server.ts";

// What connectors share in reading a provider's answers: a file's or an
// attachment's content as the caller asked for it, within the limits
// connect reads.

/**
 * Largest file or attachment a tool reads, in bytes; connect's egress lets
 * a connector read 10 MiB of a provider's answer (`maxEgressResponseBytes`).
 */
export const maxReadBytes = 4 * 1024 * 1024;

/**
 * Largest content a read returns, in bytes of JSON: base64 of the largest
 * file fits, and so does text, unless escaping (a control character takes
 * six bytes) would make it larger than connect reads (16 MiB,
 * `nativeResponseBytes`).
 */
export const maxContentBytes = 8 * 1024 * 1024;

type ReadAs = z.infer<typeof readAsSchema>;

/** Base64 of `bytes`, a chunk at a time to spare the call stack. */
export const toBase64 = (bytes: Uint8Array): string => {
  const chunk = 0x80_00;
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += chunk) {
    parts.push(String.fromCodePoint(...bytes.subarray(start, start + chunk)));
  }
  return btoa(parts.join(""));
};

/** Bytes from base64, or from base64url as some APIs send it. */
export const fromBase64 = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64.replaceAll("-", "+").replaceAll("_", "/"));
  // Not `Uint8Array.from`: it lists every character first, some 40 MB for
  // a file of 4 MiB, in an isolate of 128 MB.
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) {
    bytes[at] = binary.codePointAt(at) ?? 0;
  }
  return bytes;
};

/** Refuses content past the read limit. */
export const checkReadable = (size: number): void => {
  if (size > maxReadBytes) {
    throw new ToolError(
      `This is over ${maxReadBytes / 1024 / 1024} MiB, more than a tool reads`,
      { code: "too_large" }
    );
  }
};

/** Content as the caller asked for it: UTF-8 text, or base64. */
export const contentAs = (
  bytes: Uint8Array,
  as: ReadAs
): { encoding: ReadAs; content: string } => {
  checkReadable(bytes.byteLength);
  if (as === "base64") {
    return { encoding: as, content: toBase64(bytes) };
  }
  let content: string;
  try {
    content = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(bytes);
  } catch {
    throw new ToolError("This isn't text: read it as base64", {
      code: "not_text",
    });
  }
  const escaped = new TextEncoder().encode(JSON.stringify(content));
  if (escaped.byteLength > maxContentBytes) {
    throw new ToolError("This text is too large to return: read it as base64", {
      code: "too_large",
    });
  }
  return { encoding: as, content };
};
