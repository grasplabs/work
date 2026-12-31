import { toBase64, v } from "@grasp-os/sdk/connector";
import type { BrainContent } from "@grasp-os/sdk/connector";
import { mimeMessage } from "@grasp-os/sdk/connector/formats";

/** Gmail takes the message as unpadded base64url. */
export const rawMessage = (
  message: Parameters<typeof mimeMessage>[0]
): string =>
  toBase64(mimeMessage(message))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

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

/**
 * The encodings whose bytes can be UTF-8 too, each with a byte that text
 * in UTF-8 never holds: the escape that starts ISO-2022-JP's switches, and
 * the zero beside every Latin letter in UTF-16.
 */
const marks: ReadonlyMap<string, number> = new Map([
  ["iso-2022-jp", 0x1b],
  ["utf-16le", 0],
  ["utf-16be", 0],
]);

/** What reads `charset`, or UTF-8 for one the runtime doesn't know. */
const decoderOf = (charset: string): TextDecoder => {
  try {
    return new TextDecoder(charset);
  } catch {
    return new TextDecoder();
  }
};

/**
 * Text of a body part's bytes. Gmail hands a body over in UTF-8 whatever
 * charset its `Content-Type` still names, so that charset is only for
 * bytes that aren't UTF-8, or that carry its encoding's mark (`marks`).
 */
export const textOf = (part: Part, bytes: Uint8Array): string => {
  const named = decoderOf(charsetOf(part));
  const mark = marks.get(named.encoding);
  if (mark === undefined || !bytes.includes(mark)) {
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        bytes
      );
    } catch {
      // Not UTF-8: in the charset it names.
    }
  }
  return named.decode(bytes);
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

// Inspect the whole MIME tree, including alternatives omitted from the
// searchable text. HTML can hide quotes in markup, and encapsulated mail
// can carry another author. Only one unambiguous plain body qualifies.
export const singlePlainBody = (part: Part | undefined): boolean => {
  if (part === undefined) {
    return false;
  }
  if (typeOf(part) === "multipart/mixed" && part.parts?.length === 1) {
    return singlePlainBody(part.parts[0]);
  }
  return typeOf(part) === "text/plain" && (part.parts?.length ?? 0) === 0;
};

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
 * HTML: only the body goes through the extractor. Core measures the
 * extracted body before prepending the same searchable header lines.
 */
export const messageContent = (
  payload: Part | undefined,
  bodies: readonly { part: Part; bytes: Uint8Array }[]
): { content: NonNullable<BrainContent["content"]>; bodyLength: number } => {
  const pieces = bodies.map(({ part, bytes }) => ({
    html: typeOf(part) === "text/html",
    text: textOf(part, bytes),
  }));
  const headers = headerLines(payload);
  if (!pieces.some(({ html }) => html)) {
    const body = pieces.map(({ text }) => text).join("\n\n");
    return {
      content: {
        type: "text",
        text: pieces.length === 0 ? headers : `${headers}\n\n${body}`,
      },
      bodyLength: body.length,
    };
  }
  const html = pieces
    .map(({ html: isHtml, text }) =>
      isHtml ? text : `<pre>${escapeHtml(text)}</pre>`
    )
    .join("\n");
  return {
    content: {
      type: "file",
      contentType: "text/html",
      headers,
      base64: toBase64(new TextEncoder().encode(html)),
    },
    bodyLength: 0,
  };
};
