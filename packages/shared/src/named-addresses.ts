import { stripIgnorables } from "./chat.ts";
import { homeBriefLimits } from "./home-preferences.ts";

// Whether words name a web address, an email address or a phone number, read
// as a person or a URL parser might: for text from outside that must send
// nobody anywhere (core's home-brief.ts), or that must not count as an
// address the person typed (the web app's home-card-tools.tsx).

/** Punctuation around a word in a sentence, not part of an address. */
const aroundWord = /^[\p{Ps}\p{Pi}"'<]+|[\p{Pe}\p{Pf}"'>.,;:!?]+$/gu;

/** A non-empty hostname label (letters, digits, hyphens). */
const hostLabel = /^[\p{L}\p{N}-]+$/u;

/** A top-level hostname label: at least two letters, or one in its ASCII form (`xn--`). */
const hostTld = /^(?:\p{L}{2,}|xn--[a-z\d-]+)$/iu;

/**
 * Linear-time check for a host name anywhere in `word`: labels and dots,
 * ending in a name of two letters or more, with no letter, digit or dash on
 * either side, so what prose attaches to it ("evil.test's", "evil.test—today",
 * "evil.com./login") hides nothing. A date, an amount, a time or an
 * abbreviation of one-letter parts ("12.03.2027", "4.500", "e.g.", "B.V.") is
 * none. Written without backtracking so long inputs stay strictly O(n).
 */
const hasHostName = (word: string): boolean => {
  if (!word.includes(".")) {
    return false;
  }
  for (const run of word.split(/[^\p{L}\p{N}.-]+/u)) {
    if (!run.includes(".")) {
      continue;
    }
    let prevValid = false;
    for (const label of run.split(".")) {
      if (prevValid && hostTld.test(label)) {
        return true;
      }
      prevValid = hostLabel.test(label);
    }
  }
  return false;
};

/** A dotted IPv4 address anywhere in a word, with no digit or dot on either side. */
const ipAddress = /(?:^|[^\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?![\p{N}]|\.\p{N})/u;

/**
 * A phone number written to be called from anywhere: a `+`, then at least
 * eight digits with spaces, dots, dashes or brackets. Not a date or an
 * amount, which have no `+`; one written for a country alone is words.
 */
const phoneNumber = /\+\(?\d[\d\s().-]{6,}\d/u;

/** The forms a dot is written in to look like one: `[.]`, `(.)`, `。`, `．`, `｡`. */
const lookalikeDots = /\[\.\]|\(\.\)|[。．｡]/gu;

/** An email address: something, `@`, a host name. */
const emailAddress = /^[^\s@]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}$/u;

/** A scheme that opens something by itself, with no `//`. */
const bareScheme = /^(?:mailto|tel|sms|data|javascript):/iu;

/** Whether `raw`, a word, holds an address: a link, a host name or IP address on its own, or an email address. */
const isAddress = (raw: string): boolean => {
  const word = raw.replaceAll(aroundWord, "");
  return (
    word.includes("://") ||
    bareScheme.test(word) ||
    emailAddress.test(word) ||
    ipAddress.test(word) ||
    hasHostName(word)
  );
};

/** Most characters `namesAddress` scans before failing closed (so no caller can pass unbounded text). */
const maxAddressScanLength = homeBriefLimits.maxDescriptionLength * 2;

/**
 * Whether `text` names an address: a link (any scheme, a host name on its
 * own, an IP address), an email address or a phone number, its dots
 * written as dots. Read of a line with nothing unseen in it, and capped in
 * length here so a new caller cannot pass unbounded input. A brief never
 * carries one, as an item that wants the person to go somewhere would put
 * it there.
 */
export const namesAddress = (text: string): boolean => {
  if (text.length > maxAddressScanLength) {
    return true;
  }
  const plain = text.replaceAll(lookalikeDots, ".");
  return phoneNumber.test(plain) || plain.split(/\s+/u).some(isAddress);
};

/** A character written as a URL may write it, which its parser reads in a host too. */
const encoded = /%(?<hex>[\da-f]{2})/giu;

/**
 * `text` with "…" in the place of each word that holds an address, also one
 * with characters nobody sees in it or encoded as a URL's, as a URL parser
 * reads past both.
 */
export const withoutAddresses = (text: string): string =>
  text.replaceAll(/\S+/gu, (word) =>
    isAddress(
      stripIgnorables(word, "plain")
        .replaceAll(encoded, (_, hex: string) =>
          String.fromCodePoint(Number.parseInt(hex, 16))
        )
        .replaceAll(lookalikeDots, ".")
    )
      ? "…"
      : word
  );
