import { chatFilesPerQuestionMax } from "@grasp-os/shared/chat";
import { readAtMost } from "@grasp-os/shared/http";
import { referenceBytes } from "@grasp-os/shared/teammates";
import type { Input } from "@grasp-os/shared/teammates";
import { t } from "@lingui/core/macro";

// The files a person gives a teammate with a request: which it can read,
// how many go with one, and their bytes as core takes them.

export const fileKinds = ".pdf,.docx,.txt,.md,.csv";
const readable = /\.(?:pdf|docx|txt|md|csv)$/iu;

/** Why these can't go with one request; undefined when they can. */
export const problemWithFiles = (
  files: readonly File[]
): string | undefined => {
  const other = files.find(({ name }) => !readable.test(name));
  if (other !== undefined) {
    const { name } = other;
    if (/\.xlsx?$/iu.test(name)) {
      return t`${name} can’t be read. In Excel, save it as CSV UTF-8 and add that.`;
    }
    return t`${name} can’t be read. Use a PDF, Word, text or CSV file.`;
  }
  return files.length > chatFilesPerQuestionMax ||
    files.reduce((sum, { size }) => sum + size, 0) > referenceBytes
    ? t`Choose up to five files of 10 MB together.`
    : undefined;
};

/** A file with a request, and the address it was added for once that is known: for another it doesn't go along unasked. */
export interface Attached {
  file: File;
  whom?: string;
}

/** The files with the new ones, a newer one in place of its namesake. */
export const withFiles = (
  files: readonly Attached[],
  added: readonly File[]
): Attached[] => {
  const names = new Set(added.map(({ name }) => name));
  return [
    ...files.filter(({ file }) => !names.has(file.name)),
    ...added.map((file) => ({ file })),
  ];
};

/** Their bytes, never more than core takes however large one says it is. */
export const readFiles = async (
  files: readonly File[]
): Promise<Input<"assign">["files"]> => {
  const read: Input<"assign">["files"] = [];
  let room = referenceBytes;
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- each takes what room the last one left
    const bytes = await readAtMost(file.stream(), room);
    if (bytes === undefined) {
      throw new Error(t`Choose up to five files of 10 MB together.`);
    }
    room -= bytes.byteLength;
    read.push({ name: file.name, bytes });
  }
  return read;
};
