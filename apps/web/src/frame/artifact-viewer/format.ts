// The file the Artifact workspace downloads a text as, whatever opened it.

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

/** `name` as no system refuses it: no slashes, nor other characters a file system keeps for itself. */
const fileNameOf = (name: string): string =>
  name.replaceAll(/[\\/:*?"<>|]/gu, " ").trim();

/**
 * The file a text downloads as: its title when that names a text file,
 * else its title (without a binary file's extension, whose bytes aren't
 * kept) as text; either way a name no system refuses (`fileNameOf`).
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
  const binary = extension !== undefined && binaryExtensions.has(extension);
  const base = fileNameOf(
    type === undefined && binary ? (found?.base ?? title) : title
  );
  if (type !== undefined) {
    // Its extension is letters and digits alone: it stays as it was.
    return { name: base, type };
  }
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
