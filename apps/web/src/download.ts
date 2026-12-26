// Files handed to the person to save, made in the browser.

/** How long a download's address is kept: some browsers read the file only after the click returns. */
const downloadKeptMs = 60_000;

/** Saves `file` as `fileName` in the person's downloads. */
export const downloadFile = (fileName: string, file: Blob): void => {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Let go once the browser surely has it, as FileSaver.js does.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, downloadKeptMs);
};

/** Saves `text` as `fileName` in the person's downloads. */
export const downloadText = (
  fileName: string,
  text: string,
  type: string
): void => {
  downloadFile(fileName, new Blob([text], { type }));
};
