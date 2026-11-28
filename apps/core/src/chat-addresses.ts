import { webAddressesIn } from "@grasp-os/runtime/connector";
import type { Json } from "@grasp-os/shared/json";

import type { AgentScope } from "./agent-scope.ts";
import { workspace } from "./durable-objects.ts";

// The web addresses a chat's call may visit unasked (connect's call.ts
// `visitsOf`): connect holds a read of a remote server whose input names
// any other for the chat's person, in every chat, marked or not, as the
// address decides who gets what the call sends. Core tells it, with the
// call, which of the input's addresses (the runtime's `webAddressesIn`)
// the chat's person typed in the chat: nothing the chat read can be in an
// address they wrote before it read it. Only what they wrote counts
// (Workspace `#said`), never what the model or a tool wrote. An address
// counts as typed when it is the same but for an `http://` or `https://`
// before it and one `/` after it, and stands as a word of its own in what
// the person said, or with the punctuation around it. Holding more only
// asks more.

/** Characters a word may have around an address it holds, as in `(see https://a.test/x).` */
const aroundAddress = /^[([{<"'`]+|[)\]}>"'`.,;:!?]+$/gu;

/** A scheme and a last slash, which don't make an address another. */
const schemeAndSlash = /^https?:\/\/|\/$/giu;

/** An address as addresses are told apart here: without an `http(s)://` or a last `/`. */
export const addressKey = (address: string): string =>
  address.replaceAll(schemeAndSlash, "");

/**
 * What `said`, the person's own words in a chat, holds as addresses, each
 * by its key (`addressKey`): every word, bare and without the punctuation
 * around it, and every address a word holds (`webAddressesIn`).
 */
export const typedKeysOf = (said: string): Set<string> => {
  const keys = new Set<string>();
  for (const word of said.split(/\s+/u)) {
    if (word !== "") {
      for (const typed of [
        word,
        word.replaceAll(aroundAddress, ""),
        ...webAddressesIn(word),
      ]) {
        keys.add(addressKey(typed));
      }
    }
  }
  return keys;
};

/**
 * What core tells connect of a chat's call with `input`
 * (`ConnectCall.typedAddresses`): which of its web addresses the chat's
 * person typed. Undefined when the input names none.
 */
export const typedAddressesOf = async (
  env: Env,
  { workspaceId, chatId }: Pick<AgentScope, "workspaceId" | "chatId">,
  input: Json
): Promise<string[] | undefined> => {
  const addresses = webAddressesIn(input);
  return addresses.length === 0
    ? undefined
    : await workspace(env, workspaceId).typedAddresses(chatId, addresses);
};
