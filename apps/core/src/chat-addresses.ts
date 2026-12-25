import { webAddressesIn } from "@grasp-os/runtime/connector";
import { webUrlMaxLength } from "@grasp-os/shared/capability";
import { hostOf } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import { isIpLiteral } from "@grasp-os/shared/private-hosts";

import type { AgentScope } from "./agent-scope.ts";
import { conversation } from "./durable-objects.ts";

// The web addresses a chat's call may visit unasked (connect's call.ts
// `visitsOf`): connect holds a read of a remote server whose input names
// any other for the chat's person, in every chat, marked or not, as the
// address decides who gets what the call sends. Core tells it, with the
// call, which of the input's addresses (the runtime's `webAddressesIn`)
// the chat's person typed in the chat: nothing the chat read can be in an
// address they wrote before it read it. Only what they wrote counts
// (ChatTranscript `said`), never what the model or a tool wrote, nor what
// they quote of it, or of a mail or a card: lines that start with `>`,
// after any spaces, as the web app writes a quote (its quote.ts), which end
// at `\n` alone. An address counts as typed when the whole value is the
// same but for an `http://` or `https://` before it and one `/` after it,
// names a host, and stands as a word of its own in what the person said, or
// with the punctuation around it. Holding more only asks more.

/** Characters a word may have around an address it holds, as in `(see https://a.test/x).` */
const aroundAddress = /^[([{<"'`“”„‘’«»]+|[)\]}>"'`“”„‘’«».,;:!?]+$/gu;

/** Where an address starts in a word: a scheme a fetch follows, or `www.`. */
const webAddressStart = /(?:https?|wss?|ftp):|www\./iu;

/** A scheme and a last slash, which don't make an address another. */
const schemeAndSlash = /^https?:\/\/|\/$/giu;

/** An address as addresses are told apart here: without an `http(s)://` or a last `/`. */
const addressKey = (address: string): string =>
  address.replaceAll(schemeAndSlash, "");

/** `text` without the lines it quotes. */
export const unquoted = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");

/**
 * What `said`, the person's own words in a chat, holds as addresses, each
 * by its key (`addressKey`): every word they didn't quote, bare and without
 * the punctuation around it, and from where an address starts in it; never
 * an empty key.
 */
export const typedKeysOf = (said: string): Set<string> => {
  const keys = new Set<string>();
  for (const word of unquoted(said).split(/\s+/u)) {
    const start = word.search(webAddressStart);
    for (const typed of [
      word,
      word.replaceAll(aroundAddress, ""),
      start === -1 ? "" : word.slice(start).replaceAll(aroundAddress, ""),
    ]) {
      const key = addressKey(typed);
      if (key !== "") {
        keys.add(key);
      }
    }
  }
  return keys;
};

/**
 * Of `addresses`, those the person typed in `said`, their own words in a
 * chat: each names a host and is one of `said`'s addresses by its key.
 */
export const typedOf = (
  said: string,
  addresses: readonly string[]
): string[] => {
  const typed = typedKeysOf(said);
  return addresses.filter(
    (address) => hostOf(address) !== "" && typed.has(addressKey(address))
  );
};

/** A run of the characters an address is written in, brackets left out (RFC 3986 §2). */
const addressRun = /[^\s<>[\]{}"`\\^|]+/gu;

/**
 * `word` as the address in it is read: without `http(s)://` and the
 * punctuation around it. A bracket that opens in it closes in it, as in
 * `…/wiki/Mercury_(planet)`.
 */
const bareOf = (word: string): string => {
  const bare = word.replaceAll(aroundAddress, "");
  const closed = `${bare})`;
  const isOpen = bare.split("(").length > bare.split(")").length;
  return (isOpen && word.includes(closed) ? closed : bare).replace(
    /^https?:\/\//iu,
    ""
  );
};

/**
 * The first `most` pages on the web whose address `said` holds, a person's
 * own words in a chat: each as they wrote it, by its key (`addressKey`),
 * its host in small letters. One for each word, however it is made up, and
 * none for "o.a.", "offer.pdf" or a mail address: its host has a domain on
 * the Public Suffix List.
 */
export const firstPagesIn = async (
  said: string,
  most: number
): Promise<Map<string, string>> => {
  const { recordedHostOf } = await import("@grasp-os/shared/website");
  const isPage = (url: URL | null): url is URL =>
    // Neither a user name, a port nor an IP address, which a price and a
    // date read as ("1.250", "24.12.2026"): connect opens none with one.
    url?.href.startsWith(`https://${url.hostname}/`) === true &&
    !isIpLiteral(url.hostname) &&
    recordedHostOf(url.hostname) !== undefined;
  const pages = new Map<string, string>();
  for (const [word] of unquoted(said).matchAll(addressRun)) {
    if (pages.size === most) {
      break;
    }
    if (word.includes(".") && word.length <= webUrlMaxLength) {
      const start = Math.max(word.search(webAddressStart), 0);
      const [named] = [word, word.slice(start)].map(bareOf).flatMap((page) => {
        const url = URL.parse(`https://${page}`);
        return isPage(url) ? [{ key: addressKey(url.href), page }] : [];
      });
      if (named !== undefined && !pages.has(named.key)) {
        pages.set(named.key, named.page);
      }
    }
  }
  return pages;
};

/**
 * What core tells connect of a chat's call with `input`
 * (`ConnectCall.typedAddresses`): which of its web addresses the chat's
 * person typed. Undefined when the input names none.
 */
export const typedAddressesOf = async (
  env: Env,
  scope: Pick<AgentScope, "workspaceId" | "chatId" | "personId">,
  input: Json
): Promise<string[] | undefined> => {
  const addresses = webAddressesIn(input);
  return addresses.length === 0
    ? undefined
    : await conversation(env, scope).typedAddresses(scope.personId, addresses);
};
