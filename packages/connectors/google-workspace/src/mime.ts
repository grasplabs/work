import { stampHeader, toBase64, v } from "@grasp-os/sdk/connector";

// Mail as Gmail sends and stores it: RFC 5322 messages. Gmail takes a new
// message as one raw message, which this builds from plain values: every
// header value is either an address the input schema checked (no line
// breaks or controls) or encoded (RFC 2047), and the body is base64, so no
// input can add a header or a MIME part. Gmail hands a stored message back
// as a tree of MIME parts, which this reads the body and attachments from.

const crlf = "\r\n";

/** Base64url without padding, as Gmail takes a raw message. */
const toBase64Url = (bytes: Uint8Array): string =>
  toBase64(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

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
 * An attachment's `Content-Disposition`, each parameter folded onto a line
 * of its own (RFC 5322): its name in UTF-8, percent-encoded (RFC 2231),
 * split into numbered continuations when long, so no line passes the
 * limit however long a name in any script; with a plain ASCII name for
 * readers that don't read that.
 */
const dispositionOf = (name: string): string => {
  const encoded = encodedName(name);
  const utf8 =
    encoded.length <= nameChunk
      ? [`filename*=UTF-8''${encoded}`]
      : nameChunks(encoded).map(
          (chunk, index) =>
            `filename*${String(index)}*=${index === 0 ? "UTF-8''" : ""}${chunk}`
        );
  const parameters = [`filename="${asciiName(name)}"`, ...utf8];
  return `Content-Disposition: attachment;${crlf} ${parameters.join(`;${crlf} `)}`;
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
}): string[] => [
  // The type is one of a closed list, with no parameter in it.
  `Content-Type: ${type}`,
  dispositionOf(name),
  "Content-Transfer-Encoding: base64",
  "",
  folded(toBase64(bytes)),
];

/**
 * The message as Gmail's `raw` takes it: base64url of its bytes. Addresses
 * must be plain addresses, as the tools' input schemas check.
 */
export const rawMessage = ({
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
}: OutgoingMessage): string => {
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
  return toBase64Url(new TextEncoder().encode(lines.join(crlf)));
};

/** A header of a message or a part, as Gmail gives it. */
export const headerSchema = v.object({ name: v.string(), value: v.string() });

/** One MIME part of a message, as Gmail's `payload` gives it. */
export interface Part {
  partId?: string | undefined;
  mimeType?: string | undefined;
  filename?: string | undefined;
  headers?: { name: string; value: string }[] | undefined;
  body?:
    | {
        attachmentId?: string | undefined;
        size?: number | undefined;
        data?: string | undefined;
      }
    | undefined;
  parts?: Part[] | undefined;
}

/** Deepest part tree read: Gmail's are a handful of levels at most. */
const maxDepth = 16;

const partFields = {
  partId: v.string().optional(),
  mimeType: v.string().optional(),
  filename: v.string().optional(),
  headers: v.array(headerSchema).optional(),
  body: v
    .object({
      attachmentId: v.string().optional(),
      size: v.number().integer().min(0).optional(),
      data: v.string().optional(),
    })
    .optional(),
};

/** A part whose parts are `child`. */
const withParts = <const Child extends Parameters<typeof v.array>[0]>(
  child: Child
) => v.object({ ...partFields, parts: v.array(child).optional() });

/** Four levels of parts above `child`. */
const fourAbove = <const Child extends Parameters<typeof v.array>[0]>(
  child: Child
) => withParts(withParts(withParts(withParts(child))));

/**
 * A message's part tree, as Gmail's `payload` gives it, twelve levels
 * down: `v` has no recursive schema, and nests no deeper than a value may
 * (`valueDepth`), so the parts of a part below are dropped as a field the
 * schema doesn't name. Gmail's trees are a handful of levels deep, a
 * forwarded message adding two.
 */
export const partSchema = fourAbove(fourAbove(fourAbove(v.object(partFields))));

/** A header's value, by its name in any case, if the part has it. */
export const headerOf = (
  headers: readonly { name: string; value: string }[] | undefined,
  name: string
): string | undefined =>
  headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())
    ?.value;

/** Every part of the tree, depth first, down to `maxDepth`. */
const partsOf = (root: Part | undefined): Part[] => {
  const found: Part[] = [];
  const visit = (part: Part, depth: number): void => {
    found.push(part);
    if (depth < maxDepth) {
      for (const child of part.parts ?? []) {
        visit(child, depth + 1);
      }
    }
  };
  if (root !== undefined) {
    visit(root, 0);
  }
  return found;
};

/** An attachment of a message: a part with a file name. */
export interface Attachment {
  /** Its part's ID (`1`, `1.2`): Gmail's attachment IDs change on every read. */
  id: string;
  name: string;
  contentType: string | null;
  size: number;
  isInline: boolean;
  part: Part;
}

/**
 * A message's attachments, without their content: each named part with
 * bytes, behind an attachment ID or inline (`data`, which Gmail gives a
 * small one), or, where its body was read without its data, a size above
 * zero, so a message read without its bodies has the same attachments.
 */
export const attachmentsOf = (payload: Part | undefined): Attachment[] =>
  partsOf(payload).flatMap((part) => {
    const { partId, filename, mimeType, body, headers } = part;
    if (
      partId === undefined ||
      filename === undefined ||
      filename === "" ||
      (body?.attachmentId === undefined &&
        body?.data === undefined &&
        (body?.size ?? 0) === 0)
    ) {
      return [];
    }
    const disposition = headerOf(headers, "content-disposition") ?? "";
    return [
      {
        id: partId,
        name: filename,
        contentType: mimeType ?? null,
        size: body?.size ?? 0,
        isInline: disposition.trim().toLowerCase().startsWith("inline"),
        part,
      },
    ];
  });

/** The charset a part's `Content-Type` names, if any. */
const charsetOf = (part: Part): string => {
  const type = headerOf(part.headers, "content-type") ?? "";
  return (
    /charset="?(?<charset>[\w.:-]+)"?/iu.exec(type)?.groups?.charset ?? "utf-8"
  );
};

/** Text of a part's bytes, in its charset (UTF-8 if unknown). */
export const textOf = (part: Part, bytes: Uint8Array): string => {
  try {
    return new TextDecoder(charsetOf(part)).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
};

/**
 * A message's body part: its text part, or its HTML part, whichever
 * `prefer` names if it has both; the other if it has only one; `null` if
 * neither. Its data is inline, or, for a part too large for Gmail to send
 * inline, behind its `attachmentId`.
 */
export const bodyPartOf = (
  payload: Part | undefined,
  prefer: "text" | "html"
): { contentType: "text" | "html"; part: Part } | null => {
  const bodies = partsOf(payload).filter(
    ({ filename, body }) =>
      (filename === undefined || filename === "") &&
      (body?.data !== undefined || body?.attachmentId !== undefined)
  );
  const find = (type: "text" | "html") => {
    const mimeType = type === "html" ? "text/html" : "text/plain";
    const part = bodies.find((each) => each.mimeType === mimeType);
    return part === undefined ? null : { contentType: type, part };
  };
  return find(prefer) ?? find(prefer === "text" ? "html" : "text");
};

const typeOf = (part: Part): string => (part.mimeType ?? "").toLowerCase();

/** Whether a part, or any under it, is plain text. */
const hasPlain = (part: Part, depth = 0): boolean =>
  typeOf(part) === "text/plain" ||
  (depth < maxDepth &&
    (part.parts ?? []).some((child) => hasPlain(child, depth + 1)));

/**
 * The parts a message's body is, in order, in Gmail's parsed tree (Google
 * parses the MIME): every text part without a file name, and of each
 * `multipart/alternative` one alternative, its plain text when it has one
 * (RFC 2046: the alternatives say the same thing). So a second text part
 * after an inline picture is kept. What the Brain keeps of a message.
 */
export const bodyParts = (part: Part | undefined, depth = 0): Part[] => {
  if (part === undefined || depth > maxDepth) {
    return [];
  }
  const type = typeOf(part);
  const children = part.parts ?? [];
  if (type === "multipart/alternative") {
    return bodyParts(
      children.find((child) => hasPlain(child)) ?? children.at(-1),
      depth + 1
    );
  }
  if (type.startsWith("multipart/")) {
    return children.flatMap((child) => bodyParts(child, depth + 1));
  }
  const named = (part.filename ?? "") !== "";
  return !named && (type === "text/plain" || type === "text/html")
    ? [part]
    : [];
};

/** The headers a message's text starts with, as its people read them. */
const headerLines = (payload: Part | undefined): string =>
  ["From", "To", "Cc", "Date", "Subject"]
    .flatMap((name) => {
      const value = headerOf(payload?.headers, name);
      return value === undefined ? [] : [`${name}: ${value}`];
    })
    .join("\n");

/** Text as HTML shows it, as written. */
const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * A message's content, from its body parts' bytes (`bodyParts`, in
 * order): its header lines, then every body part. All plain: text. Any
 * HTML: an HTML file for core's extractor, the header lines and plain
 * parts in it as preformatted text, so an HTML mail has its From, To, Cc
 * and Date too.
 */
export const messageContent = (
  payload: Part | undefined,
  bodies: readonly { part: Part; bytes: Uint8Array }[]
):
  | { type: "text"; text: string }
  | { type: "file"; contentType: "text/html"; base64: string } => {
  const pieces = bodies.map(({ part, bytes }) => ({
    html: typeOf(part) === "text/html",
    text: textOf(part, bytes),
  }));
  const headers = headerLines(payload);
  if (!pieces.some(({ html }) => html)) {
    return {
      type: "text",
      text: [headers, ...pieces.map(({ text }) => text)].join("\n\n"),
    };
  }
  const html = [
    `<pre>${escapeHtml(headers)}</pre>`,
    ...pieces.map(({ html: isHtml, text }) =>
      isHtml ? text : `<pre>${escapeHtml(text)}</pre>`
    ),
  ].join("\n");
  return {
    type: "file",
    contentType: "text/html",
    base64: toBase64(new TextEncoder().encode(html)),
  };
};
