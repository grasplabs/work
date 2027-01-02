import { uploadTypes } from "./uploads.ts";

// Files attached to a question: the person attaches each to the chat
// (`ChatsApi.attachFile`), core reads its text then, with the Brain's
// extractor, and the question that names it (`ChatQuestion.files`) carries
// it. Its agent reads the text as data (`tools.chatReadFile`), never as its
// instructions. Only the text is kept, with the chat, and goes with it.
// A picture (a pasted screenshot) is kept whole instead, told by its
// bytes, never its name: the model sees it with the question, where it
// takes pictures, and the page shows it again from `chatFilePath`.

/**
 * The file types a chat file may be, by extension: what the Brain reads
 * an upload of, and plain text.
 */
export const chatFileTypes = {
  pdf: uploadTypes.pdf,
  docx: uploadTypes.docx,
  xlsx: uploadTypes.xlsx,
  pptx: uploadTypes.pptx,
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
} as const;

export type ChatFileType = keyof typeof chatFileTypes;

/** Largest file one attachment takes, in bytes: 10 MB, as an upload. */
export const chatFileMaxBytes = 10 * 1024 * 1024;

/** Most text a chat file keeps, in bytes of UTF-8: what the extractor gives. */
export const chatFileTextMaxBytes = 1024 * 1024;

/** Most files one question carries. */
export const chatFilesPerQuestionMax = 50;

/** Most files one chat keeps, sent or waiting for their question. */
export const chatFilesMax = 200;

const fileExtension = /\.(?<extension>[A-Za-z]+)$/u;

const isChatFileType = (value: string): value is ChatFileType =>
  Object.hasOwn(chatFileTypes, value);

/** A chat file's type, by its name's extension; `undefined` for none it takes. */
export const chatFileTypeOf = (name: string): ChatFileType | undefined => {
  const extension = fileExtension.exec(name)?.groups?.extension?.toLowerCase();
  return extension !== undefined && isChatFileType(extension)
    ? extension
    : undefined;
};

/**
 * The picture types a chat file may be, told by its first bytes, never by
 * its name or a type anyone gives, with the type it is served as. No SVG:
 * it can carry script.
 */
export const chatPictureTypes = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
} as const;

export type ChatPictureType = keyof typeof chatPictureTypes;

/** Whether a chat file of `type` is a picture. */
export const isChatPictureType = (type: string): type is ChatPictureType =>
  Object.hasOwn(chatPictureTypes, type);

/**
 * Largest picture one attachment takes, in bytes: 5 MB, the most the
 * model providers take of one image.
 */
export const chatPictureMaxBytes = 5 * 1024 * 1024;

/** The most pixels a picture may be on either side, as the providers take them. */
export const chatPictureMaxPixels = 8000;

/** The path a chat's pictures are served under (`chatFilePath`). */
export const chatFilesPrefix = "/api/chat-files/";

/**
 * Where the page reads picture `fileId` of chat `chatId` (`ChatFile`),
 * as that chat's person alone, a signed-in member: an image of its type,
 * never kept by the browser. Not found for anyone else, for any other file
 * of the chat, and once the chat is gone.
 */
export const chatFilePath = (chatId: string, fileId: string): string =>
  `${chatFilesPrefix}${encodeURIComponent(chatId)}/${encodeURIComponent(fileId)}`;

/** Number by position in the question, before core separates pictures from text files. */
export const fileReference = (index: number): string =>
  `[Attachment ${index + 1}]`;

/** Taking a file out of the words must not join them or turn a mention into an email. */
export const needsFileSpace = (before: string, after: string): boolean =>
  /\S$/u.test(before) && /^\S/u.test(after);

/**
 * A question's words without the reference to each of its `files` files: the
 * first of each number. Someone who typed one of those themselves, before the
 * file's own, loses theirs and keeps the file's. Any other bracketed text
 * stays as it was written.
 */
export const withoutFileReferences = (text: string, files: number): string => {
  let words = text;
  for (let index = 0; index < files; index += 1) {
    const marker = fileReference(index);
    const at = words.indexOf(marker);
    if (at !== -1) {
      const before = words.slice(0, at);
      const after = words.slice(at + marker.length);
      const separator = needsFileSpace(before, after) ? " " : "";
      words =
        before.endsWith(" ") && after.startsWith(" ")
          ? before + after.slice(1)
          : before + separator + after;
    }
  }
  return words === text ? text : words.trim();
};

/** A file attached to a chat, as its person sees it. */
export interface ChatFile {
  id: string;
  /** For the card only. The question uses fileReference, never the name. */
  name: string;
  /** Its type: one of {@link chatFileTypes}, or a picture's (`chatFilePath`). */
  type: ChatFileType | ChatPictureType;
  /** The file's size, in bytes. */
  bytes: number;
  /** When it was attached (ISO 8601). */
  createdAt: string;
}

/** A file to attach: its name, with one of {@link chatFileTypes}, and itself. */
export interface ChatFileInput {
  name: string;
  bytes: Uint8Array;
}
