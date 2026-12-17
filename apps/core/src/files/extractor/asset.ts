/** Separate release assets keep unrelated parsers out of each sandbox. */
export const extractorAssets = {
  html: "_extractor/html.js",
  documents: "_extractor/documents.js",
  pdf: "_extractor/pdf.js",
} as const;

export type ExtractorKind = keyof typeof extractorAssets;

/** The single file part read in chunks on the sandbox host. */
export const extractedPart = "file";
