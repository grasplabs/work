import { uploadExtensionOf } from "@grasp-os/shared/uploads";

// A source's text as a document: one title, and the body under it. Core
// keeps an upload's text as its file's name, a blank line, then what the
// file said (`textOf` in core's brain-uploads.ts), and a document Grasp
// saved says its title again as its first heading. The page shows the
// title once, above the body, and saves it back the same way, so the next
// version reads as this one did.

/** A source's text, split into its title and its body. */
export interface SourceDocument {
  /** The title the page shows once, above the body. */
  heading: string;
  /** The text under it, as Markdown, the title not repeated. */
  body: string;
  /** The name of the file it was read from, when its text starts with it. */
  fileName: string | undefined;
}

/** `name` without its extension, when it is a file's: `Guideline.docx` → `Guideline`. */
export const stemOf = (name: string): string =>
  uploadExtensionOf(name) === undefined
    ? name
    : name.replace(/\.[A-Za-z]+$/u, "");

/** Words compared as people read them: case, spacing and Markdown's emphasis aside. */
const sameWords = (one: string, other: string): boolean =>
  one
    .replaceAll(/[*_\s]+/gu, " ")
    .trim()
    .toLowerCase() ===
  other
    .replaceAll(/[*_\s]+/gu, " ")
    .trim()
    .toLowerCase();

/** The title a line gives, if it is a title: `# Title` or `**Title**`. */
const titleLine = (line: string): string | undefined => {
  const heading = /^#\s+(?<words>.+?)\s*#*\s*$/u.exec(line)?.groups?.words;
  if (heading !== undefined) {
    return heading;
  }
  return /^\*\*(?<words>[^*]+)\*\*\s*$/u.exec(line)?.groups?.words?.trim();
};

/** `lines` from the first that holds anything. */
const fromFirstWords = (lines: readonly string[]): string[] => {
  const first = lines.findIndex((line) => line.trim() !== "");
  return first === -1 ? [] : lines.slice(first);
};

/**
 * `text` split into one title and its body: a first line that is the
 * file's name (`fallbackTitle`, or any name an upload may have) goes, and
 * a line under it that says the same as the name's stem (`# Title`,
 * `**Title**`, or its words alone) becomes the title; else the stem is.
 */
export const splitSourceDocument = (
  text: string,
  fallbackTitle: string
): SourceDocument => {
  let lines = fromFirstWords(text.split(/\r?\n/u));
  const first = lines[0]?.trim() ?? "";
  const named =
    first !== "" &&
    titleLine(first) === undefined &&
    (first === fallbackTitle.trim() || uploadExtensionOf(first) !== undefined);
  const fileName = named ? first : undefined;
  if (named) {
    lines = fromFirstWords(lines.slice(1));
  }
  const stem = stemOf(fileName ?? fallbackTitle.trim());
  const top = lines[0]?.trim() ?? "";
  // A title line, or the stem's own words on a line of their own.
  const titled =
    titleLine(top) ?? (stem !== "" && sameWords(top, stem) ? top : undefined);
  if (
    titled !== undefined &&
    (fileName === undefined || stem === "" || sameWords(titled, stem))
  ) {
    return {
      heading: titled,
      body: fromFirstWords(lines.slice(1)).join("\n").trimEnd(),
      fileName,
    };
  }
  return { heading: stem, body: lines.join("\n").trimEnd(), fileName };
};

/** `words` as a file's name may hold them: none of the characters links use, one line, at most 190. */
const nameWords = (words: string): string => {
  const kept = words
    // oxlint-disable-next-line no-control-regex -- control characters are what it drops
    .replaceAll(/[\u0000-\u001F\u007F/\\[\]#|]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 190)
    .trim();
  return kept === "." || kept === ".." ? "" : kept;
};

/** The name a document titled `heading` is saved under, as Markdown: `fallback`'s when the title has no words. */
export const markdownFileName = (heading: string, fallback: string): string =>
  `${nameWords(heading) || nameWords(fallback) || "Document"}.md`;

/** The Markdown a document titled `heading` is saved as: its title as its first heading, then its body. */
export const markdownOfDocument = (heading: string, body: string): string => {
  const title = heading.replaceAll(/\s+/gu, " ").trim();
  const text = body.trim();
  if (title === "") {
    return `${text}\n`;
  }
  return text === "" ? `# ${title}\n` : `# ${title}\n\n${text}\n`;
};
