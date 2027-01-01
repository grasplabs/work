import { fromBase64 } from "@grasp-os/runtime/connector";
import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatFileMaxBytes,
  chatFileTypeOf,
  chatFileTypes,
  chatPictureMaxBytes,
  chatPictureMaxPixels,
} from "@grasp-os/shared/chat-files";
import type {
  ChatFileType,
  ChatPictureType,
} from "@grasp-os/shared/chat-files";
import { isExpectedError } from "@grasp-os/shared/errors";
import { imageEnded, imageHeaderOf } from "@grasp-os/shared/image-header";
import type { ImageHeader } from "@grasp-os/shared/image-header";
import { log } from "@grasp-os/shared/log";
import { isZip, runFileErrors } from "@grasp-os/shared/run-files";
import { uploadErrors, uploadNameSchema } from "@grasp-os/shared/uploads";
import { z } from "zod";

import { ExtractorUnavailableError, localExtractor } from "../files/extract.ts";
import type { LocalExtractorEnv } from "../files/extract.ts";
import { hasText, signatures } from "../files/upload-checks.ts";
import { runFileTypeShown } from "../workflows/office-files.ts";

// Reading a file attached to a chat's question (`chats.attachFile`): its
// text, as the agent reads it. Checked as a Brain upload is, by what
// arrived (its size, and that a PDF or Office file starts as its type
// does), and read with core's local extractor, in a sandbox of its
// own (files/extract.ts). Never Workers AI's conversion: a chat file
// is the person's own, and Workers AI isn't pinned to the EU, so its
// content never leaves the deployment's own Workers. Text files are read
// as UTF-8, here. Only the text is kept (file-store.ts): no original.
//
// A picture (a pasted screenshot) is the one file kept whole, for the
// model to see and the page to show again (`chatFilePath`). How that can
// go wrong, and what stops it:
// - A file a browser would run: an SVG with script, HTML named .png. A
//   picture is told by its header alone (@grasp-os/shared/image-header), never by
//   its name: PNG, JPEG, WebP and GIF, never SVG. Anything else is read as
//   a file by its name, which no picture's extension is.
// - A picture large enough to hurt: refused past 5 MB, or past 8000 pixels
//   a side, what the model providers take of one image.
// - Someone else reading it: it is kept in the deployment's own bucket, under
//   its chat's name (file-store.ts), which only core reads,
//   once the chat's own object said it is its person's, and goes with the
//   chat and with them.

/** Most text a chat file keeps, in bytes of UTF-8: what the extractor gives. */
export const chatFileTextMaxBytes = 1024 * 1024;

/** A file to attach, as the page sends it: a name and its bytes. */
const chatFileInputSchema = z.strictObject({
  name: uploadNameSchema,
  bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
});

/** The picture types, by the type an image's header says. */
const pictureTypes: Readonly<Record<ImageHeader["type"], ChatPictureType>> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** The types the extractor reads; the rest are text. */
const extractedTypes = ["pdf", "docx", "xlsx", "pptx"] as const;
type ExtractedType = (typeof extractedTypes)[number];

const isExtracted = (type: ChatFileType): type is ExtractedType =>
  extractedTypes.some((each) => each === type);

/** A text file's content: UTF-8, without a byte order mark. */
const textOf = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes
    );
  } catch {
    throw uploadErrors.create("upload.unreadable");
  }
};

/** What the extractor made of a PDF or Office file, its errors as the person reads them. */
const extractedText = async (
  env: LocalExtractorEnv,
  name: string,
  type: ExtractedType,
  bytes: Uint8Array,
  busy: () => Error
): Promise<string> => {
  try {
    const { markdown } = await localExtractor(env)({
      name,
      mediaType: chatFileTypes[type],
      bytes,
    });
    return markdown;
  } catch (error) {
    if (error instanceof ExtractorUnavailableError) {
      throw busy();
    }
    if (uploadErrors.codeOf(error) === "upload.text_too_large") {
      throw agentErrors.create("agent.file_too_large");
    }
    if (isExpectedError(error)) {
      throw error;
    }
    // The error's name only: a parser's message may quote the file.
    log.warn("chat.file_unreadable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    throw uploadErrors.create("upload.unreadable");
  }
};

/**
 * The file `input` names, checked, with its text: refused as unsupported
 * when its name has no type a chat file takes or it doesn't start as its
 * type does, as too large past {@link chatFileMaxBytes} (or with text past
 * {@link chatFileTextMaxBytes}), and as unreadable or without text when
 * its text can't be read.
 */
export const extractChatFile = async (
  env: LocalExtractorEnv,
  input: unknown
): Promise<{
  name: string;
  type: ChatFileType;
  bytes: number;
  text: string;
}> => {
  const parsed = chatFileInputSchema.safeParse(input);
  if (!parsed.success) {
    throw agentErrors.create("agent.file_unsupported");
  }
  const { name, bytes } = parsed.data;
  const type = chatFileTypeOf(name);
  if (type === undefined) {
    throw agentErrors.create("agent.file_unsupported");
  }
  // By the bytes that arrived, never by a size anyone reported.
  if (bytes.byteLength > chatFileMaxBytes) {
    throw agentErrors.create("agent.file_too_large");
  }
  let text: string;
  if (isExtracted(type)) {
    if (!signatures[type](bytes)) {
      throw agentErrors.create("agent.file_unsupported");
    }
    text = await extractedText(env, name, type, bytes, () =>
      agentErrors.create("agent.file_busy")
    );
  } else {
    text = textOf(bytes);
  }
  if (new TextEncoder().encode(text).byteLength > chatFileTextMaxBytes) {
    throw agentErrors.create("agent.file_too_large");
  }
  if (!hasText(text)) {
    throw uploadErrors.create("upload.no_text");
  }
  return { name, type, bytes: bytes.byteLength, text };
};

/** A tool's answer that is a file's content as base64 (the connector runtime's `contentAs`). */
const fileAnswerSchema = z.looseObject({
  encoding: z.literal("base64"),
  content: z.string(),
});

/**
 * Most base64 characters that can decode to {@link chatFileMaxBytes}: checked
 * before `fromBase64` so a large MCP answer isn't expanded in core's 128 MB
 * isolate only to be refused past `uploadMaxBytes`.
 */
const maxFileBase64Chars = Math.ceil(chatFileMaxBytes / 3) * 4;

/**
 * The first six bytes `base64` decodes to, read from its opening alone so
 * non-document binaries and oversized answers aren't decoded whole in core.
 */
const base64Head = (base64: string): Uint8Array | undefined => {
  let head = "";
  for (let at = 0; at < base64.length && head.length < 8; at += 1) {
    const char = base64[at] ?? "";
    if (
      char !== " " &&
      char !== "\t" &&
      char !== "\n" &&
      char !== "\r" &&
      char !== "\f"
    ) {
      head += char;
    }
  }
  if (head.length < 8) {
    return undefined;
  }
  try {
    return fromBase64(head);
  } catch {
    return undefined;
  }
};

/** Whether `base64` has more non-whitespace characters than fit `chatFileMaxBytes`. */
const exceedsBase64Limit = (base64: string): boolean => {
  if (base64.length <= maxFileBase64Chars) {
    return false;
  }
  let chars = 0;
  for (let at = 0; at < base64.length; at += 1) {
    const code = base64.codePointAt(at);
    if (
      code !== 0x20 &&
      code !== 0x09 &&
      code !== 0x0a &&
      code !== 0x0d &&
      code !== 0x0c
    ) {
      chars += 1;
      if (chars > maxFileBase64Chars) {
        return true;
      }
    }
  }
  return false;
};

type PreparedFileAnswer =
  | { kind: "keep" }
  | {
      kind: "extract";
      rest: Readonly<Record<string, unknown>>;
      type: ExtractedType;
      bytes: Uint8Array;
    };

const prepareFileAnswer = async (
  output: unknown
): Promise<PreparedFileAnswer> => {
  const answer = fileAnswerSchema.safeParse(output);
  if (!answer.success) {
    return { kind: "keep" };
  }
  const head = base64Head(answer.data.content);
  if (head === undefined) {
    return { kind: "keep" };
  }
  const isPdf = signatures.pdf(head);
  if (!isPdf && !isZip(head)) {
    return { kind: "keep" };
  }
  if (exceedsBase64Limit(answer.data.content)) {
    if (isPdf) {
      throw uploadErrors.create("upload.too_large");
    }
    return { kind: "keep" };
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(answer.data.content);
  } catch {
    // Any server may say "base64" of what isn't: its answer as it came.
    return { kind: "keep" };
  }
  const shown = await runFileTypeShown(bytes, null);
  const type = extractedTypes.find((each) => chatFileTypes[each] === shown);
  if (type === undefined) {
    return { kind: "keep" };
  }
  if (bytes.byteLength > chatFileMaxBytes) {
    throw uploadErrors.create("upload.too_large");
  }
  const { content: _base64, ...rest } = answer.data;
  return { kind: "extract", rest, type, bytes };
};

const extractFileAnswer = async (
  env: LocalExtractorEnv,
  rest: Readonly<Record<string, unknown>>,
  type: ExtractedType,
  bytes: Uint8Array
): Promise<Record<string, unknown>> => {
  // Nobody attached it, so nobody is told to attach it again.
  const text = await extractedText(env, `file.${type}`, type, bytes, () =>
    runFileErrors.create("file.read_busy")
  );
  if (!hasText(text)) {
    throw uploadErrors.create("upload.no_text");
  }
  return { ...rest, encoding: "text", content: text };
};

/**
 * `answer.output`, what a connection's tool answered a chat, with the text of
 * the PDF, Word or Excel file it holds in place of its base64, which no model
 * can read: a mail's attachment or a file of a drive, read as an attached
 * file is. What it is, its bytes say, never the name or type its sender
 * gave it. Anything else is `answer.output` as it came. Refused as a file
 * attached to the chat is when its text can't be read or it has none.
 *
 * Passed in a mutable box so the raw base64 answer can be dropped before
 * awaiting the sandbox, leaving only the decoded bytes live in memory.
 */
export const withFileText = async (
  env: LocalExtractorEnv,
  answer: { output: unknown }
): Promise<unknown> => {
  const prepared = await prepareFileAnswer(answer.output);
  if (prepared.kind === "keep") {
    return answer.output;
  }
  answer.output = undefined;
  return await extractFileAnswer(
    env,
    prepared.rest,
    prepared.type,
    prepared.bytes
  );
};

/**
 * The picture `input` holds, by its bytes alone, whatever its name says;
 * `undefined` for anything that isn't one, to be read as a file by its
 * name (`extractChatFile`). Refused as too large past
 * {@link chatPictureMaxBytes} or {@link chatPictureMaxPixels} a side, and
 * as unsupported when its header says it has no pixels or it stops
 * short of its end.
 */
export const readChatPicture = (
  input: unknown
):
  | { name: string; type: ChatPictureType; bytes: number; picture: Uint8Array }
  | undefined => {
  const parsed = chatFileInputSchema.safeParse(input);
  if (!parsed.success) {
    return undefined;
  }
  const { name, bytes } = parsed.data;
  const header = imageHeaderOf(bytes);
  if (header === undefined) {
    return undefined;
  }
  if (bytes.byteLength > chatPictureMaxBytes) {
    throw agentErrors.create("agent.file_too_large");
  }
  if (
    header.width < 1 ||
    header.height < 1 ||
    !imageEnded(bytes, header.type)
  ) {
    throw agentErrors.create("agent.file_unsupported");
  }
  if (
    header.width > chatPictureMaxPixels ||
    header.height > chatPictureMaxPixels
  ) {
    throw agentErrors.create("agent.file_too_large");
  }
  return {
    name,
    type: pictureTypes[header.type],
    bytes: bytes.byteLength,
    picture: bytes,
  };
};
