// What the Artifact workspace reads from a file's text, whatever opened
// it (a source, a skill, a memory): its headings for the outline, its
// slides, and the file it downloads as.

/** A heading of the file, for the outline: its place among the headings drawn, its level and words. */
export interface ArtifactHeading {
  /** Its place among the canvas's headings, from 0: the outline jumps to the heading drawn there. */
  index: number;
  level: number;
  text: string;
}

/** A fence's opening or closing line: three backticks or tildes or more. */
const fence = /^\s{0,3}(?<mark>`{3,}|~{3,})/u;

/** An ATX heading as CommonMark writes it: one to six `#`, a space, its words. */
const atx = /^\s{0,3}(?<marks>#{1,6})\s+(?<words>.*?)(?:\s+#+)?\s*$/u;

/** The Markdown headings of `text`, in order, those inside fenced code left out. */
export const headingsOf = (text: string): ArtifactHeading[] => {
  const headings: ArtifactHeading[] = [];
  let open: string | undefined;
  for (const line of text.split(/\r?\n/u)) {
    const mark = fence.exec(line)?.groups?.mark;
    if (mark !== undefined) {
      if (open === undefined) {
        open = mark;
      } else if (
        mark.startsWith(open.charAt(0)) &&
        mark.length >= open.length
      ) {
        open = undefined;
      }
      continue;
    }
    const found = open === undefined ? atx.exec(line)?.groups : undefined;
    const words = found?.words?.trim();
    if (found?.marks !== undefined && words !== undefined && words !== "") {
      headings.push({
        index: headings.length,
        level: found.marks.length,
        text: words,
      });
    }
  }
  return headings;
};

/** A deck's slides: split at its rules (`---`), else at its top headings; one slide when neither. */
export const slidesOf = (text: string): string[] => {
  const byRule = text
    .split(/^\s*-{3,}\s*$/mu)
    .map((slide) => slide.trim())
    .filter((slide) => slide !== "");
  if (byRule.length > 1) {
    return byRule;
  }
  const byHeading = text
    .split(/^(?=#{1,2}\s)/mu)
    .map((slide) => slide.trim())
    .filter((slide) => slide !== "");
  return byHeading.length > 0 ? byHeading : [text];
};

/** The extensions a text is saved under as it is: the rest is saved as text. */
const textTypes: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  vtt: "text/vtt",
};

/** The extensions of files whose bytes Grasp doesn't keep, only the text read from them. */
const binaryExtensions: ReadonlySet<string> = new Set([
  "doc",
  "docx",
  "rtf",
  "odt",
  "pdf",
  "ppt",
  "pptx",
  "key",
  "odp",
  "xls",
  "xlsx",
  "ods",
]);

/**
 * The file a text downloads as: its title when that names a text file,
 * else its title (without a binary file's extension, whose bytes aren't
 * kept) as text.
 */
export const downloadOf = (title: string): { name: string; type: string } => {
  const found = /^(?<base>.+)\.(?<extension>[a-z0-9]{1,8})$/iu.exec(
    title.trim()
  )?.groups;
  const extension = found?.extension?.toLowerCase();
  const type =
    extension !== undefined && Object.hasOwn(textTypes, extension)
      ? textTypes[extension]
      : undefined;
  if (type !== undefined) {
    return { name: title.trim(), type };
  }
  const binary = extension !== undefined && binaryExtensions.has(extension);
  // A name no system refuses: no slashes, nor other characters a file system keeps for itself.
  const base = ((binary ? found?.base : undefined) ?? title)
    .replaceAll(/[\\/:*?"<>|]/gu, " ")
    .trim();
  return { name: `${base || "file"}.txt`, type: "text/plain" };
};

/** Saves `text` as a file named after `title` (`downloadOf`). */
export const downloadText = (title: string, text: string): void => {
  const { name, type } = downloadOf(title);
  const href = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
  // After the click has taken it: a revoke at once may cancel the save.
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 0);
};
