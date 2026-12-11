/**
 * What esbuild says of a build it fails or warns of, as the compiler's
 * builds in esbuild (connector.ts, page-bundle.ts) hand it on: each
 * message's text, once, cut to what core takes.
 */
import type { Message } from "esbuild-wasm";

/** Most refusals one answer carries, each cut to what core takes. */
const maxRefusals = 50;
const refusalLength = 500;

const isMessage = (item: unknown): item is Message =>
  typeof item === "object" &&
  item !== null &&
  "text" in item &&
  typeof item.text === "string";

/** esbuild's `messages` as refusals: each once, cut to what core takes. */
export const refusalsOf = (
  messages: readonly Pick<Message, "text">[]
): string[] =>
  [...new Set(messages.map(({ text }) => text.slice(0, refusalLength)))].slice(
    0,
    maxRefusals
  );

/** esbuild's messages, if `error` is a build failing with them. */
export const messagesOf = (error: unknown): Message[] | undefined => {
  const errors: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "errors")
      : undefined;
  const filtered = Array.isArray(errors) ? errors.filter(isMessage) : undefined;
  return filtered !== undefined && filtered.length > 0 ? filtered : undefined;
};
