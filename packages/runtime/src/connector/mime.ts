import { toBase64 } from "@grasp-os/shared/encoding";

import { stampHeader } from "./protocol.ts";

// Send only checked addresses, Message-IDs, stamps and attachment metadata.
// Encode subjects, names and bodies so none can add a header or a MIME part.
const crlf = "\r\n";

/** Base64 in lines of 76 characters, as MIME wants it. */
const folded = (base64: string): string =>
  (base64.match(/.{1,76}/gu) ?? []).join(crlf);

/**
 * A header value as RFC 2047 encoded words, each well under 75 characters
 * and split only between code points, folded onto lines of their own.
 */
const encodedWords = (value: string): string => {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let chunk = "";
  for (const character of value) {
    if (chunk !== "" && encoder.encode(chunk + character).byteLength > 36) {
      chunks.push(chunk);
      chunk = character;
    } else {
      chunk += character;
    }
  }
  chunks.push(chunk);
  return chunks
    .map((each) => `=?UTF-8?B?${toBase64(encoder.encode(each))}?=`)
    .join(`${crlf} `);
};

/** What a new message is made of. */
interface OutgoingMessage {
  date?: Date;
  from: string;
  subject: string;
  body: string;
  bodyType: "text" | "html";
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  replyTo: readonly string[];
  /**
   * The message it answers, and those before it in the conversation, by
   * their Message-IDs: written into headers as they are, so each must be
   * one (`isMessageId`). None for a message that answers nothing.
   */
  inReplyTo?: string | undefined;
  references?: readonly string[] | undefined;
  /**
   * The stamp core recorded for the run that sends it, as the
   * `stampHeader` header; none for no stamp. Only the call's stamp
   * (`ToolCall.stamp`, which the runtime checks is one), never text a
   * caller wrote, so it can't add headers.
   */
  stamp: string | null;
  /**
   * Files to attach (GRA-887): the name and type of a run file, and its
   * bytes. The name has no control, invisible-formatting or folder
   * character and the type is one of a closed list (core checked both),
   * and both are still encoded here, never joined into a header as they
   * are.
   */
  attachments?: readonly {
    name: string;
    type: string;
    bytes: Uint8Array;
  }[];
}

/**
 * Whether `value` is one Message-ID as a header may hold it (RFC 5322
 * `msg-id`): printable ASCII between angle brackets, with one `@`, and no
 * space, line break or bracket that could end it or add a header.
 */
export const isMessageId = (value: string): boolean =>
  /^<[!-;=?A-~]+@[!-;=?A-~]+>$/u.test(value);

/**
 * The headers that put a reply in its conversation (RFC 5322, 3.6.4):
 * the message it answers, and the conversation's earlier ones with that
 * one last.
 */
const threadingHeaders = (
  inReplyTo: string | undefined,
  references: readonly string[]
): string[] =>
  inReplyTo === undefined
    ? []
    : [
        `In-Reply-To: ${inReplyTo}`,
        `References: ${[
          ...references.filter((each) => each !== inReplyTo),
          inReplyTo,
        ].join(`${crlf} `)}`,
      ];

/** A file name as an ASCII fallback: anything outside a safe set is `_`. */
const asciiName = (name: string): string =>
  name.replaceAll(/[^A-Za-z0-9._ -]/gu, "_");

/** A file name as RFC 5987 percent-encodes a parameter value (UTF-8). */
const encodedName = (name: string): string =>
  encodeURIComponent(name).replaceAll(
    /['()*]/gu,
    (character) =>
      `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`
  );

/**
 * The most of an encoded name one parameter line carries: with its
 * parameter's name and charset, a line within RFC 5322's 78 characters.
 */
const nameChunk = 54;

/**
 * An encoded name (`encodedName`) in pieces of at most {@link nameChunk}
 * characters, none cut inside a percent escape.
 */
const nameChunks = (encoded: string): string[] => {
  const chunks: string[] = [];
  for (let at = 0; at < encoded.length;) {
    let end = Math.min(at + nameChunk, encoded.length);
    if (encoded[end - 1] === "%") {
      end -= 1;
    } else if (encoded[end - 2] === "%") {
      end -= 2;
    }
    chunks.push(encoded.slice(at, end));
    at = end;
  }
  return chunks;
};

/**
 * UTF-8 filename parameters (RFC 2231), split into numbered continuations
 * when long, each folded onto a line of its own.
 */
const filenameOf = (name: string): string => {
  const encoded = encodedName(name);
  const parameters =
    encoded.length <= nameChunk
      ? [`filename*=UTF-8''${encoded}`]
      : nameChunks(encoded).map(
          (chunk, index) =>
            `filename*${String(index)}*=${index === 0 ? "UTF-8''" : ""}${chunk}`
        );
  return parameters.join(`;${crlf} `);
};

/** One attachment as a MIME part: its headers, then its base64 content. */
const attachmentPart = ({
  name,
  type,
  bytes,
}: {
  name: string;
  type: string;
  bytes: Uint8Array;
}): string[] => {
  // A plain filename would override filename* in some readers. Put a
  // lossy ASCII fallback on Content-Type instead, under its own name.
  const ascii = asciiName(name);
  const fallback = ascii === name ? "" : `;${crlf} name="${ascii}"`;
  const filename = ascii === name ? `filename="${ascii}"` : filenameOf(name);
  return [
    `Content-Type: ${type}${fallback}`,
    `Content-Disposition: attachment;${crlf} ${filename}`,
    "Content-Transfer-Encoding: base64",
    "",
    folded(toBase64(bytes)),
  ];
};

/** RFC 5322 message bytes, from plain addresses and checked run files. */
export const mimeMessage = ({
  date,
  from,
  subject,
  body,
  bodyType,
  to,
  cc,
  bcc,
  replyTo,
  inReplyTo,
  references = [],
  stamp,
  attachments = [],
}: OutgoingMessage): Uint8Array => {
  const addresses = (name: string, values: readonly string[]): string[] =>
    values.length === 0 ? [] : [`${name}: ${values.join(`,${crlf} `)}`];
  // Every line break in the body becomes CRLF, as RFC 5322 has it.
  const text = body.replaceAll(/\r\n|\r|\n/gu, crlf);
  const textType = `text/${bodyType === "html" ? "html" : "plain"}; charset="UTF-8"`;
  const textBody = folded(toBase64(new TextEncoder().encode(text)));
  // A boundary no part can hold: every part's content is base64 or a
  // header, so none has a line of `--` and `=_`.
  const boundary = `=_grasp_${crypto.randomUUID()}`;
  const content =
    attachments.length === 0
      ? [
          `Content-Type: ${textType}`,
          "Content-Transfer-Encoding: base64",
          "",
          textBody,
        ]
      : [
          `Content-Type: multipart/mixed; boundary="${boundary}"`,
          "",
          `--${boundary}`,
          `Content-Type: ${textType}`,
          "Content-Transfer-Encoding: base64",
          "",
          textBody,
          ...attachments.flatMap((attachment) => [
            `--${boundary}`,
            ...attachmentPart(attachment),
          ]),
          `--${boundary}--`,
        ];
  const lines = [
    ...(date === undefined
      ? []
      : [`Date: ${date.toUTCString().replace("GMT", "+0000")}`]),
    `From: ${from}`,
    ...addresses("To", to),
    ...addresses("Cc", cc),
    ...addresses("Bcc", bcc),
    ...addresses("Reply-To", replyTo),
    ...threadingHeaders(inReplyTo, references),
    ...(stamp === null ? [] : [`${stampHeader}: ${stamp}`]),
    subject === "" ? "Subject: " : `Subject: ${encodedWords(subject)}`,
    "MIME-Version: 1.0",
    ...content,
  ];
  return new TextEncoder().encode(lines.join(crlf));
};
