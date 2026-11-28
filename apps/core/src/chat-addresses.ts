import {
  webAddressesIn,
  webAddressesInText,
} from "@grasp-os/runtime/connector";
import type { ConnectCall } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import { z } from "zod";

import type { AgentScope } from "./agent-scope.ts";
import { workspace } from "./durable-objects.ts";

// The web addresses a chat's call may visit unasked (connect's call.ts
// `visitsOf`): connect holds a read of a remote server whose input names
// any other for the chat's person, in every chat, marked or not, as the
// address decides who gets what the call sends. Core tells it, with the
// call, which of the input's addresses (the runtime's `webAddressesIn`)
// - the chat's person typed in the chat (`typed`): nothing the chat read
//   can be in an address they wrote before it read it. Only what they
//   said counts, never what the model or a tool wrote;
// - the connection itself answered with in the chat (`returned`): a link
//   of the vendor's own, such as a Linear issue's, which connect lets
//   through only on a connection whose reads visit no address.
// An address counts as one of those when it is the same but for an
// `http://` or `https://` before it and one `/` after it, and, typed, when
// it stands as a word of its own in what the person said, or with the
// punctuation around it. Holding more only asks more.

/** Most characters of addresses a chat keeps of each connection's answers, newest first. */
export const returnedCharsMax = 100_000;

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
 * around it, and every address the words hold (`webAddressesInText`).
 */
export const typedKeysOf = (said: string): Set<string> => {
  const keys = new Set<string>();
  for (const word of [...said.split(/\s+/u), ...webAddressesInText(said)]) {
    if (word !== "") {
      keys.add(addressKey(word));
      keys.add(addressKey(word.replaceAll(aroundAddress, "")));
    }
  }
  return keys;
};

/**
 * The keys of the addresses `output`, a connection's answer, names
 * (`webAddressesIn`), to keep with the chat as that connection's.
 */
export const returnedKeysOf = (output: Json): string[] =>
  webAddressesIn(output).map(addressKey);

/**
 * `kept`, the keys of the addresses a connection answered with in a chat,
 * with `added` first: each once, newest first, up to
 * {@link returnedCharsMax}, the oldest dropped.
 */
export const withReturned = (
  kept: readonly string[],
  added: readonly string[]
): string[] => {
  const keys: string[] = [];
  let chars = 0;
  for (const key of new Set([...added, ...kept])) {
    if (chars + key.length > returnedCharsMax) {
      break;
    }
    chars += key.length;
    keys.push(key);
  }
  return keys;
};

/**
 * What core tells connect of a chat's call of connection `connectionId`
 * with `input` (`ConnectCall.addresses`): which of its addresses the
 * chat's person typed, and which the connection answered with in it.
 * Undefined when the input names none, or none of them is either.
 */
export const chatAddressesOf = async (
  env: Env,
  { workspaceId, chatId }: Pick<AgentScope, "workspaceId" | "chatId">,
  connectionId: string,
  input: Json
): Promise<ConnectCall["addresses"]> => {
  const addresses = webAddressesIn(input);
  if (addresses.length === 0) {
    return undefined;
  }
  const known = await workspace(env, workspaceId).knownAddresses(
    chatId,
    connectionId,
    addresses
  );
  return known.typed.length === 0 && known.returned.length === 0
    ? undefined
    : known;
};

/**
 * Keeps with the chat the addresses connection `connectionId` answered
 * with (`output`, its JSON text), as that connection's
 * (`chatAddressesOf`).
 */
export const keepReturnedAddresses = async (
  env: Env,
  { workspaceId, chatId }: Pick<AgentScope, "workspaceId" | "chatId">,
  connectionId: string,
  output: string
): Promise<void> => {
  const keys = returnedKeysOf(z.json().parse(JSON.parse(output)));
  if (keys.length > 0) {
    await workspace(env, workspaceId).keepReturnedAddresses(
      chatId,
      connectionId,
      keys
    );
  }
};
