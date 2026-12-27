import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { stripIgnorables } from "@grasp-os/shared/visible-text";

import { promptJsonOf } from "./models/prompt-text.ts";

// The words Home shows and what of them reaches a model: a mail's or an
// invitation's text as one plain line that names no address, and cut to
// what fits. Why a brief's lines are cleaned so is home-brief.ts.

/**
 * Characters a person can't see that change what they read, as
 * `oneLineText` refuses them in what people write and more: format and
 * bidi controls (zero-width spaces, U+202E, tag characters), every other
 * character Unicode says to draw as nothing (variation selectors, the
 * combining grapheme joiner), half a surrogate pair, and control
 * characters other than the white space `plainLine` folds. The zero-width
 * non-joiner Persian spelling uses goes too: a brief is plain text in the
 * five languages Grasp speaks, and one left in would hide a dot's
 * neighbour from `namesAddress`.
 */
const unseen = /[\p{Cf}\p{Cs}]|[^\P{Cc}\s]/gu;

/**
 * A quotation mark of any script (the straight ones, every opening and
 * closing one Unicode lists, and the low and corner ones it counts as
 * brackets): an entry stands in quotes in a question the person sends, and
 * no quotation mark of its own may close them. Only an apostrophe, ' or ’,
 * stays, and only between two letters ("Lena's", "l’équipe"); a Dutch
 * closing ’ between two letters can't be told from it and stays too.
 */
const quoteMark =
  /[\p{Pi}"„‚「」『』〝〞〟＂＇]|(?!’)\p{Pf}|(?<!\p{L})['’]|['’](?!\p{L})/gu;

/**
 * `text` as one plain line of at most `most` characters, nothing unseen in
 * it and no quotation mark (`quoteMark`).
 */
export const plainLine = (text: string, most: number): string =>
  stripIgnorables(text, "plain")
    .replaceAll(unseen, "")
    .replaceAll(quoteMark, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, most)
    .trim();

/** Punctuation around a word in a sentence, not part of an address. */
const aroundWord = /^[\p{Ps}\p{Pi}"'<]+|[\p{Pe}\p{Pf}"'>.,;:!?]+$/gu;

/** A non-empty hostname label (letters, digits, hyphens). */
const hostLabel = /^[\p{L}\p{N}-]+$/u;

/** A top-level hostname label (at least two letters). */
const hostTld = /^\p{L}{2,}$/u;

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

/** Most characters `namesAddress` scans before failing closed (so no caller can pass unbounded text). */
const maxAddressScanLength = homeBriefLimits.maxDescriptionLength * 2;

/**
 * Whether `text` names an address: a link (any scheme, a host name on its
 * own, an IP address), an email address or a phone number, its dots
 * written as dots. Read after `plainLine`, so nothing unseen is in it, and
 * capped in length here so a new caller cannot pass unbounded input. A
 * brief never carries one, as an item that wants the person to go
 * somewhere would put it there.
 */
export const namesAddress = (text: string): boolean => {
  if (text.length > maxAddressScanLength) {
    return true;
  }
  const plain = text.replaceAll(lookalikeDots, ".");
  return (
    phoneNumber.test(plain) ||
    plain.split(/\s+/u).some((raw) => {
      const word = raw.replaceAll(aroundWord, "");
      return (
        word.includes("://") ||
        bareScheme.test(word) ||
        emailAddress.test(word) ||
        ipAddress.test(word) ||
        hasHostName(word)
      );
    })
  );
};

/** `text` as a line a brief may show, or null when none is left or it names an address. */
export const shownLine = (
  text: string,
  most: number = homeBriefLimits.maxEntryLength
): string | null => {
  const line = plainLine(text, most);
  return line.length > 0 && !namesAddress(line) ? line : null;
};

/** Cuts `text` to at most `maxUnits` UTF-16 code units without splitting a surrogate pair. */
export const sliceCodePoints = (text: string, maxUnits: number): string => {
  let out = "";
  for (const cp of text) {
    if (out.length + cp.length > maxUnits) {
      break;
    }
    out += cp;
  }
  return out;
};

/** Trims `line` to at most `most` characters on a code-point boundary, preferring a whole-word boundary. */
export const trimWholeWords = (line: string, most: number): string => {
  if (line.length <= most) {
    return line;
  }
  const cut = sliceCodePoints(line, most - 1);
  const space = cut.lastIndexOf(" ");
  const kept = space >= Math.floor(most / 2) ? cut.slice(0, space) : cut;
  return `${kept.trimEnd()}…`;
};

/**
 * Cleans and checks `text` against `namesAddress` over `scanMost` characters
 * before bounding to `most` at a whole-word boundary, so a hostile address
 * past `most` cannot slip through truncation.
 */
export const shownBounded = (
  text: string,
  most: number,
  scanMost: number = Math.max(most, homeBriefLimits.maxEntryLength)
): string | null => {
  const line = plainLine(text, scanMost);
  if (line.length === 0 || namesAddress(line)) {
    return null;
  }
  return trimWholeWords(line, most);
};

const utf8 = new TextEncoder();

/**
 * How much of a request `text` can take, in tokens at most: its UTF-8
 * bytes, as no tokenizer makes more tokens of a text than it has bytes,
 * whatever its script.
 */
export const tokensAtMost = (text: string): number => utf8.encode(text).length;

/** `text` cut to at most `chars` characters and `bytes` bytes of its JSON, whole characters. */
export const cutText = (
  text: string,
  chars: number,
  bytes = Number.POSITIVE_INFINITY
): string => {
  let cut = "";
  let used = 0;
  for (const character of text.slice(0, chars * 2)) {
    const size = tokensAtMost(promptJsonOf(character)) - 2;
    if (cut.length + character.length > chars || used + size > bytes) {
      break;
    }
    cut += character;
    used += size;
  }
  return cut;
};
