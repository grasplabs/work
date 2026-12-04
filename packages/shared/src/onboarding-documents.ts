import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { interviewLocaleSchema } from "./onboarding.ts";
import { uploadMaxBytes, uploadNameSchema } from "./uploads.ts";

// Documents the company's admin shares in the onboarding (core's
// onboarding/documents.ts): each is read at once for what it is about, the
// tools and teams it names, and what it leaves open about the work, which
// Stephen asks the people who do it. The reading is the onboarding's; the
// file is kept in the Brain for the admin who shared it alone.
// From the prototype's `lib/document-reading.ts`.

/**
 * The Knowledge collection the onboarding kept shared documents in before
 * GRA-1889: kept out of the Brain's export until the cutover (GRA-1735)
 * removes Knowledge whole.
 */
export const onboardingDocumentsCollection = "onboarding-documents";

/** The longest text of one document that is read, in characters. */
export const documentTextMaxLength = 120_000;

/** The most a document's reading holds of each. */
export const documentReadingMost = {
  about: 220,
  tools: 12,
  teams: 8,
  unclear: 3,
  word: 60,
  /** A team's name, as long as the staff list lets one be. */
  team: 80,
  line: 200,
} as const;

/** What Stephen took from a document. */
export interface DocumentReading {
  /** What it is and what work it covers: one short sentence. */
  about: string;
  /** The software and systems it names, as written. */
  tools: string[];
  /** The teams it is about. */
  teams: string[];
  /** What it leaves open about the work, for the people who do it. */
  unclear: string[];
}

/** A document shared in the onboarding. */
export interface OnboardingDocument {
  /** Its ID: its file's upload's, in the Brain of the admin who shared it. */
  id: string;
  name: string;
  /** ISO 8601. */
  at: string;
  reading: DocumentReading;
}

/** A document shared: its file, and the language it is read in. */
export const shareDocumentSchema = z.strictObject({
  locale: interviewLocaleSchema,
  // An upload's rule for a file name, checked before any reading.
  name: uploadNameSchema,
  bytes: z
    .instanceof(Uint8Array)
    .refine((bytes) => bytes.byteLength <= uploadMaxBytes, {
      message: "The file is too large",
    }),
});
export type ShareDocumentInput = z.input<typeof shareDocumentSchema>;

/** What the company's admin does with documents in the onboarding. */
export interface OnboardingDocumentsApi {
  documents: () => Promise<OnboardingDocument[]>;
  /**
   * Reads the file at once and keeps its reading; the file itself is kept
   * in the Brain for the admin who shared it alone.
   */
  shareDocument: (input: ShareDocumentInput) => Promise<OnboardingDocument>;
  /**
   * Forgets a document's reading and what was drawn with it, and erases
   * its file when the admin removing it shared it. Can't be undone.
   */
  removeDocument: (id: string) => Promise<void>;
}

/** Why a shared document was refused. */
export const documentErrors = defineErrorFamily({
  "document.old_format":
    "This is an old Office file. Save it as .docx, .xlsx or PDF and add it again.",
  "document.slides":
    "Grasp can't read slides yet. Save them as a PDF and add that instead.",
  "document.unsupported":
    "Grasp can't read this kind of file. Add a PDF, a Word, Excel or PowerPoint file, a web page or a text file.",
  "document.too_large":
    "This file is larger than 10 MB. Choose a smaller file.",
  "document.empty":
    "This file has no text Grasp can read. If it's a scan, save it with text recognition (OCR) first.",
  "document.too_complex":
    "Grasp can't read this file: it's too large or complex. Try a smaller or simpler file.",
  "document.not_read":
    "The document couldn't be read just now. Try again in a moment.",
  "document.not_found": "This document is no longer there. Reload the page.",
  "document.invalid": "That isn't something a document takes.",
});
