import { markdownMaxBytes, strictUtf8 } from "./plain-text.ts";
import { TooLargeError } from "./too-large.ts";

// Decoding shared by the HTML and document sandboxes.

const utf16LittleEndian = [0xff, 0xfe];
const utf16BigEndian = [0xfe, 0xff];

const startsWith = (bytes: Uint8Array, prefix: readonly number[]): boolean =>
  prefix.every((byte, index) => bytes[index] === byte);

/**
 * A text file's text: UTF-16 when it opens with that byte order mark, as
 * Windows saves "Unicode" text; else UTF-8; and where it isn't valid
 * UTF-8, Windows-1252, which older exports are in and which gives every
 * byte a character.
 */
export const decoded = (bytes: Uint8Array): string => {
  if (startsWith(bytes, utf16LittleEndian)) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (startsWith(bytes, utf16BigEndian)) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  return strictUtf8(bytes) ?? new TextDecoder("windows-1252").decode(bytes);
};

/** Plain text or Markdown, as it is. */
export const textMarkdown = (bytes: Uint8Array): string => {
  const text = decoded(bytes).trim();
  if (text.length > markdownMaxBytes) {
    throw new TooLargeError();
  }
  return text;
};

const fenceRuns = /`+/gu;

/** `text` whole in one code block, fenced by more backticks than it holds in a row. */
export const fenced = (text: string): string => {
  if (text.length > markdownMaxBytes) {
    throw new TooLargeError();
  }
  let longest = 2;
  for (const [run] of text.matchAll(fenceRuns)) {
    longest = Math.max(longest, run.length);
  }
  if (text.length + 2 * (longest + 1) + 2 > markdownMaxBytes) {
    throw new TooLargeError();
  }
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
};

/**
 * Data kept as text (JSON, XML, YAML), whole in one code block, so
 * none of it reads as Markdown: fenced by more backticks than it holds in
 * a row.
 */
export const fencedData = (value: string): string => {
  const text = value.trim();
  return text === "" ? "" : fenced(text);
};

export const dataMarkdown = (bytes: Uint8Array): string =>
  fencedData(decoded(bytes));
