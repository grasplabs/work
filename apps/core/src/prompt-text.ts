import { promptTextOf } from "@grasp-os/shared/instruction-files";

/** Quote one data value without letting it start a line or close a prompt section. */
export const quotedPromptText = (text: string): string =>
  promptTextOf(JSON.stringify(text.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")));
