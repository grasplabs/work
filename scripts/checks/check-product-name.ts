/**
 * The apps, the packages, the end-to-end tests and the README name the
 * product Grasp, never Grasp Work or Grasp OS (GRA-143), in every file:
 * the translation catalogs' messages, the pages, manifests, skills and
 * templates clients read, the built-in Apps' files, and the code with its
 * comments and tests, so neither name comes back where we read it either.
 * A catalog's translator comments are not read: they come from the source
 * comments, which are. Code names (`grasp-os`) are never matched. The lint
 * (`grasp/no-old-product-name`) says the same of a string as it is written.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { findOldProductNames } from "../lint/old-product-name.ts";

/**
 * The files held to the name: everything in the apps, the packages and the
 * end-to-end tests, and the repository's README.
 */
const readFiles = /^(?:(?:apps|packages|e2e)\/|README\.md$)/u;

/** The line of `text` its character `index` is on. */
const lineIn = (text: string, index: number): number =>
  text.slice(0, index).split("\n").length;

/** A field of a PO entry, its name and its first quoted part. */
const poField =
  /^(?<name>msgctxt|msgid|msgid_plural|msgstr(?:\[\d+\])?)\s+"(?<part>.*)"\s*$/u;

/** A quoted part that continues the field above it. */
const poPart = /^"(?<part>.*)"\s*$/u;

/** C's escapes, which PO strings use: named, octal (`\040`) and hex (`\x20`). */
const poEscape =
  /\\(?:(?<octal>[0-7]{1,3})|x(?<hex>[0-9a-fA-F]{1,2})|(?<named>.))/gu;

const namedEscapes: Readonly<Record<string, string>> = {
  a: "\u0007",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

/** One escape of a PO string as it reads. */
const unescaped = (
  _escape: string,
  octal: string | undefined,
  hex: string | undefined,
  named: string | undefined
): string => {
  if (octal !== undefined) {
    return String.fromCodePoint(Number.parseInt(octal, 8));
  }
  if (hex !== undefined) {
    return String.fromCodePoint(Number.parseInt(hex, 16));
  }
  return namedEscapes[named ?? ""] ?? named ?? "";
};

/** A quoted PO part as it reads, its escapes decoded. */
const decoded = (part: string): string => part.replaceAll(poEscape, unescaped);

/**
 * The messages of a PO catalog as people read them, each with the line
 * it starts on: its parts joined with nothing between them and their
 * escapes decoded. Comments, obsolete entries (`#~`) and contexts
 * (`msgctxt`, which tells messages apart and is never shown) are no one's.
 */
const poMessages = (text: string): { value: string; line: number }[] => {
  const messages: { value: string; line: number }[] = [];
  // The field a quoted part continues, while there is one.
  let open: { value: string; line: number } | undefined;
  for (const [index, line] of text.split("\n").entries()) {
    const field = poField.exec(line)?.groups;
    const part = poPart.exec(line)?.groups?.part;
    if (field?.part !== undefined) {
      open = { value: decoded(field.part), line: index + 1 };
      if (field.name !== "msgctxt") {
        messages.push(open);
      }
    } else if (part !== undefined && open !== undefined) {
      open.value += decoded(part);
    } else {
      // Anything else ends the field: a comment, a blank line.
      open = undefined;
    }
  }
  return messages;
};

/**
 * What people read in a file, each piece with the line it starts on, and
 * whether it is source, whose comments may wrap a name over their lines.
 */
const readPieces = (
  path: string,
  text: string
): { value: string; source: boolean; lineOf: (index: number) => number }[] =>
  path.endsWith(".po")
    ? poMessages(text).map(({ value, line }) => ({
        value,
        source: false,
        lineOf: () => line,
      }))
    : [{ value: text, source: true, lineOf: (index) => lineIn(text, index) }];

/** Which of `paths` are held to the name: those `readFiles` names. */
export const readPaths = (paths: readonly string[]): string[] =>
  paths.filter((path) => readFiles.test(path));

/**
 * Each place in `files` that names the old product, with what it found
 * and on which line it starts: a name wrapped across lines counts too.
 */
export const oldProductNames = (
  files: readonly { path: string; text: string }[]
): string[] =>
  files.flatMap(({ path, text }) =>
    readPieces(path, text).flatMap(({ value, source, lineOf }) =>
      findOldProductNames(value, { source }).map(
        ({ found, index }) =>
          `${path}:${lineOf(index)}: ${JSON.stringify(found)}`
      )
    )
  );

const main = (): void => {
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf-8" }
  )
    .split("\0")
    // A tracked file deleted and not yet staged is listed, but not there.
    .filter((path) => path !== "" && existsSync(path));
  const found = oldProductNames(
    readPaths(paths)
      .map((path) => ({ path, text: readFileSync(path, "utf-8") }))
      // Binary files (images, WebAssembly, model weights) are no one's text.
      .filter(({ text }) => !text.includes("\0"))
  );
  if (found.length > 0) {
    console.error(
      `The product is Grasp; these name it by an old name, write "Grasp":\n${found.map((line) => `  ${line}`).join("\n")}`
    );
    process.exit(1);
  }
};

if (import.meta.main) {
  main();
}
