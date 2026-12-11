// Saving a file the page made (a Word file, a document's Markdown) or one
// core serves (an upload's original), as the browser's own download.

/** Saves `blob` as a file named `name`. */
export const saveBlob = (name: string, blob: Blob): void => {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
  // After the click has taken it: a revoke at once may cancel the save.
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 0);
};

/** Saves the file core serves at `url` (same origin), named `name`. */
export const saveFrom = (url: string, name: string): void => {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
};
