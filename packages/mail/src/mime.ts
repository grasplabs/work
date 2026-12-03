import { mailError } from "./sender.ts";
import type { Mail } from "./sender.ts";

// One mail as RFC 5322 and MIME text, for a transport that sends the
// message itself (smtp.ts): headers folded within 78 characters, a name or
// a subject that isn't plain ASCII as RFC 2047 encoded words of at most 75
// characters, and a text and an HTML part, each UTF-8 in quoted-printable
// (RFC 2045), so no line passes 76 characters. Lines end in CRLF. A header
// value with a CR or an LF is refused, so nothing a mail holds can add a
// header of its own (`E_HEADER_VALUE_INVALID`).

const crlf = "\r\n";

/** The longest a quoted-printable line, or an encoded word's line, gets. */
const lineMax = 76;

/** An address as a mail header holds it: no space, angle bracket, quote or line break. */
const addressPattern = /^[^\s<>"(),;:\\[\]]+@[^\s<>"(),;:\\[\]@]+$/u;

const encoder = new TextEncoder();

/** Refuses `value` as part of a header when it holds a CR or an LF. */
const oneLine = (value: string): string => {
  if (/[\r\n]/u.test(value)) {
    throw mailError("E_HEADER_VALUE_INVALID", "A header on more than one line");
  }
  return value;
};

/** `address`, checked as one a header takes. */
const addressOf = (address: string): string => {
  if (!addressPattern.test(oneLine(address))) {
    throw mailError("E_VALIDATION_ERROR", "Not an address a header takes");
  }
  return address;
};

/** Whether `text` is printable ASCII alone. */
const plainAscii = (text: string): boolean => /^[\u0020-\u007E]*$/u.test(text);

/** `bytes` as base64. */
const base64 = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes));

/**
 * `text` as RFC 2047 encoded words (UTF-8, B encoding), each at most 75
 * characters, split between characters, joined by folding whitespace.
 */
const encodedWords = (text: string): string => {
  const words: string[] = [];
  let chunk = "";
  for (const char of text) {
    // 42 bytes are 56 base64 characters: with `=?UTF-8?B?` and `?=`, 68,
    // which fits a line after `Subject: `.
    if (encoder.encode(chunk + char).byteLength > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk !== "") {
    words.push(chunk);
  }
  return words
    .map((word) => `=?UTF-8?B?${base64(encoder.encode(word))}?=`)
    .join(`${crlf} `);
};

/** A plain ASCII header value folded at spaces, so no line passes 78 characters. */
const folded = (name: string, value: string): string => {
  const lines: string[] = [];
  let line = `${name}:`;
  for (const word of value.split(" ")) {
    if (line.length + 1 + word.length > 78 && line.length > name.length + 1) {
      lines.push(line);
      line = "";
    }
    line += ` ${word}`;
  }
  lines.push(line);
  return lines.join(crlf);
};

/** A free-text header (`Subject`): plain if it can be, else encoded words. */
const textHeader = (name: string, value: string): string =>
  plainAscii(oneLine(value))
    ? folded(name, value)
    : `${name}: ${encodedWords(value)}`;

/** A name and an address, as `From` holds them: the address on a line of its own when they don't fit one. */
const mailbox = ({ name, address }: Mail["from"]): string => {
  const shown = plainAscii(oneLine(name))
    ? `"${name.replaceAll(/["\\]/gu, (char) => `\\${char}`)}"`
    : encodedWords(name);
  const last = shown.split(crlf).at(-1) ?? "";
  const together =
    "From: ".length + last.length + addressOf(address).length + 3;
  return together > 78 || shown.includes(crlf)
    ? `${shown}${crlf} <${address}>`
    : `${shown} <${address}>`;
};

/** A byte as quoted-printable's `=XX`. */
const escaped = (byte: number): string =>
  `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * `text` as quoted-printable (RFC 2045, 6.7): each of its lines, CRLF
 * between them, with soft line breaks so none passes 76 characters, and a
 * space or tab ending a line encoded.
 */
export const quotedPrintable = (text: string): string =>
  text
    .split(/\r\n|\r|\n/u)
    .map((line) => {
      const bytes = encoder.encode(line);
      const out: string[] = [];
      let current = "";
      for (const [index, byte] of bytes.entries()) {
        const last = index === bytes.length - 1;
        const literal =
          (byte >= 33 && byte <= 126 && byte !== 61) ||
          ((byte === 32 || byte === 9) && !last);
        const piece = literal ? String.fromCodePoint(byte) : escaped(byte);
        // A soft break takes the line's last place, `=`.
        if (current.length + piece.length > lineMax - 1) {
          out.push(`${current}=`);
          current = "";
        }
        current += piece;
      }
      out.push(current);
      return out.join(crlf);
    })
    .join(crlf);

/** One part of the message, its body quoted-printable. */
const part = (type: string, body: string): string =>
  [
    `Content-Type: ${type}; charset=utf-8`,
    "Content-Transfer-Encoding: quoted-printable",
    "",
    quotedPrintable(body),
  ].join(crlf);

/** What the message is besides the mail: its id and its date. */
export interface MessageMeta {
  /** `<…@…>`, unique to it. */
  messageId: string;
  date: Date;
}

/**
 * `mail` as the message a mail server takes, every line ending in CRLF: its
 * headers, then a multipart/alternative body of its text and its HTML.
 */
export const mimeMessage = (
  mail: Mail,
  { messageId, date }: MessageMeta
): string => {
  const boundary = `grasp-${crypto.randomUUID()}`;
  const headers = [
    `From: ${mailbox(mail.from)}`,
    `To: <${addressOf(mail.to)}>`,
    ...(mail.replyTo === undefined
      ? []
      : [`Reply-To: <${addressOf(mail.replyTo)}>`]),
    textHeader("Subject", mail.subject),
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${oneLine(messageId)}`,
    "MIME-Version: 1.0",
    ...Object.entries(mail.headers).map(([name, value]) =>
      folded(name, plainAscii(oneLine(value)) ? value : encodedWords(value))
    ),
    `Content-Type: multipart/alternative;${crlf} boundary="${boundary}"`,
  ];
  return [
    ...headers,
    "",
    `--${boundary}`,
    part("text/plain", mail.text),
    `--${boundary}`,
    part("text/html", mail.html),
    `--${boundary}--`,
    "",
  ].join(crlf);
};
