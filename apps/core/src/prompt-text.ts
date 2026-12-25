import { promptTextOf } from "@grasp-os/shared/instruction-files";

/** Quote one data value without letting it start a line or close a prompt section. */
export const quotedPromptText = (text: string): string =>
  promptTextOf(JSON.stringify(text.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")));

/**
 * `value` as JSON a prompt holds inside a tag: no "<" or ">" in it, so
 * nothing in it closes its tag or opens another.
 */
export const promptJsonOf = (value: unknown): string =>
  (JSON.stringify(value ?? null) ?? "null")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
