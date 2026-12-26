import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { isJsonArray } from "./input-schema.ts";
import { allWordsOf, plainName } from "./name-words.ts";

// The web addresses a call's input names. A read that names one may send the
// input to whoever it names, so connect holds such a read of a remote server
// by a chat's agent, unless its person typed the address (tool-rules.ts).

/**
 * Input property words, matched where a word starts (`websiteUrl`,
 * `site_id`, `URLs`), that say its value is a web address.
 */
const webAddressWords: readonly string[] = [
  "domain",
  "endpoint",
  "host",
  "href",
  "link",
  "site",
  "uri",
  "url",
  "website",
];

/**
 * Whether an input property's name says its value is a web address. A
 * name outside plain ASCII can't be read by words, so it counts as one.
 */
const namesWebAddress = (name: string): boolean =>
  !plainName.test(name) ||
  allWordsOf(name).some((word) =>
    webAddressWords.some((start) => word.startsWith(start))
  );

/**
 * What a URL parser drops from a string before it reads it: tab, CR and LF
 * anywhere, and any C0 control or space at either end.
 */
const droppedByUrlParsers =
  // oxlint-disable-next-line no-control-regex -- the parser's own set
  /[\t\r\n]|^[\u0000- ]+|[\u0000- ]+$/gu;

/**
 * Where a web address starts: a scheme a fetch follows (`http`, `https`,
 * `ws`, `wss`, `ftp`, any case, with or without its slashes, which a URL
 * parser adds) where a scheme can start, or `www.` where a host can.
 */
const webAddressStart = /(?<![A-Za-z0-9+.-])(?:(?:https?|wss?|ftp):|www\.)/iu;

/**
 * The web addresses a call's input names, each once. One rule: a string
 * value under a property named for an address (`namesWebAddress`, at any
 * depth), or one with an address start anywhere in it, is one address,
 * the whole value as a URL parser takes it (`droppedByUrlParsers`): only
 * a value that is exactly an address the person typed is theirs, never
 * a piece cut from it, as parsers disagree on where an address ends. Not
 * found: a bare host (`attacker.example/?d=…`) in a field named for
 * something else, an address percent-encoded or spelled out in words, and
 * what a browsing tool makes of free text; such a tool nearly always takes
 * a `url` too, which is found. Walked with a stack of its own: the input
 * was checked for size where it came in.
 */
export const webAddressesIn = (input: Json): string[] => {
  const found = new Set<string>();
  const pending: [Json, boolean][] = [[input, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, named] = next;
    if (typeof at === "string") {
      const address = at.replaceAll(droppedByUrlParsers, "");
      if (address !== "" && (named || webAddressStart.test(address))) {
        found.add(address);
      }
    } else if (isJsonArray(at)) {
      pending.push(...at.map((each): [Json, boolean] => [each, named]));
    } else if (isRecord(at)) {
      for (const [key, each] of Object.entries(at)) {
        if (each !== undefined) {
          pending.push([each, named || namesWebAddress(key)]);
        }
      }
    }
  }
  return [...found];
};
