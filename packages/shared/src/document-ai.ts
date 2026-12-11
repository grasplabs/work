// Writing help in a document (`session.documentAi`), for anyone signed in
// who is a member: rewriting the passage they chose, and checking what they
// wrote for mistakes, unclear words, contradictions and claims the
// company's Brain says otherwise. Each call goes to the organization's own
// models through core's model gateway, as the person, and reads the Brain
// as them alone. Nothing is kept: the page applies what it is answered.

import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";

/** The longest passage one rewrite takes, in characters. */
export const documentSelectionMaxLength = 24_000;

/** The most of the document around the passage a rewrite is given, each side. */
export const documentContextMaxLength = 12_000;

/** The longest instruction a person may give a rewrite. */
export const documentInstructionMaxLength = 2000;

/** The longest document one check reads, in characters. */
export const documentCheckMaxLength = 60_000;

/** The longest document title either takes. */
export const documentTitleMaxLength = 300;

/** The most suggestions one check answers with. */
export const documentCheckSuggestionsMax = 20;

/**
 * What a rewrite does to the passage without an instruction of the
 * person's own: improve it; make it shorter or longer; fix its spelling
 * and grammar; set its tone; make it a list or a table; continue it; or
 * translate it (into `targetLanguage`).
 */
export const documentRewritePresets = [
  "improve",
  "shorter",
  "longer",
  "fix_grammar",
  "tone_professional",
  "tone_friendly",
  "tone_direct",
  "tone_executive",
  "bullets",
  "table",
  "continue",
  "translate",
] as const;
export type DocumentRewritePreset = (typeof documentRewritePresets)[number];

/**
 * A rewrite asked for: the passage, what surrounds it, and what to do.
 * With no passage (`selection` empty), it writes new text where the caret
 * stands: `continue` goes on from the text before it, and an instruction
 * of the person's own alone ("Write a summary of our SLA") writes what it
 * asks.
 */
export const documentRewriteInputSchema = z
  .strictObject({
    documentTitle: z.string().max(documentTitleMaxLength),
    beforeContext: z.string().max(documentContextMaxLength),
    selection: z.string().max(documentSelectionMaxLength),
    afterContext: z.string().max(documentContextMaxLength),
    instruction: z.string().trim().max(documentInstructionMaxLength).optional(),
    preset: z.enum(documentRewritePresets).optional(),
    /** The language a `translate` writes in, as a person names it. */
    targetLanguage: z.string().trim().min(1).max(64).optional(),
    /** Whether what the Brain recalls for it, as the person, may inform it. */
    includeBrainContext: z.boolean().optional(),
  })
  .refine(
    ({ instruction, preset }) =>
      preset !== undefined || (instruction !== undefined && instruction !== ""),
    { message: "A rewrite names a preset or an instruction" }
  )
  .refine(
    ({ preset, targetLanguage }) =>
      preset !== "translate" || targetLanguage !== undefined,
    {
      path: ["targetLanguage"],
      message: "A translation names its language",
    }
  )
  .refine(
    ({ preset, instruction, selection }) =>
      selection.trim() !== "" ||
      preset === "continue" ||
      (preset === undefined && instruction !== undefined && instruction !== ""),
    { path: ["selection"], message: "A rewrite has a passage to rewrite" }
  );
export type DocumentRewriteInput = z.input<typeof documentRewriteInputSchema>;

/** A rewrite: the passage's replacement, as Markdown, and the model that wrote it. */
export interface DocumentRewriteResult {
  markdown: string;
  model: string;
}

/** A check asked for: the document's Markdown, and whether to hold it to the Brain. */
export const documentCheckInputSchema = z.strictObject({
  documentTitle: z.string().max(documentTitleMaxLength),
  markdown: z.string().min(1).max(documentCheckMaxLength),
  /** Whether `markdown` is the passage the person chose rather than all of it. */
  selectionOnly: z.boolean().optional(),
  /** Whether its claims are held to what the Brain recalls as the person: yes unless false. */
  checkBrain: z.boolean().optional(),
});
export type DocumentCheckInput = z.input<typeof documentCheckInputSchema>;

/**
 * What a suggestion is about: spelling or grammar, clarity or tone, the
 * document contradicting itself, or a claim the company's Brain says
 * otherwise.
 */
export type DocumentCheckCategory =
  | "spelling_grammar"
  | "clarity_tone"
  | "consistency"
  | "brain_fact";

/** One suggestion of a check. */
export interface DocumentCheckSuggestion {
  id: string;
  category: DocumentCheckCategory;
  /** Exact verbatim substring from the input markdown to underline & replace. */
  quote: string;
  /** Exact replacement substring (clean Markdown). */
  replacement: string;
  /** Concise 1-sentence reason for the suggestion. */
  reason: string;
  /** Present for brain_fact suggestions citing a company Brain source the user may read. */
  citation?: {
    title: string;
    source?: { producer: string; id: string };
  };
}

/**
 * A check: its suggestions, in the order their quotes first appear in the
 * document; whether the Brain was read for it; and the model that checked.
 */
export interface DocumentCheckResult {
  suggestions: DocumentCheckSuggestion[];
  checkedBrain: boolean;
  model: string;
}

/** Writing help in a document, for the person signed in. */
export interface DocumentAiApi {
  /** Rewrites the passage `input` names, as its preset or instruction asks. */
  rewrite: (input: DocumentRewriteInput) => Promise<DocumentRewriteResult>;
  /** Checks `input`'s Markdown, and answers what to change in it. */
  check: (input: DocumentCheckInput) => Promise<DocumentCheckResult>;
}

export const documentAiErrors = defineErrorFamily({
  "document_ai.invalid_input":
    "The writing assistant can't work on this. Choose a shorter passage, or say what to change.",
  /** No AI model to use: no provider connected, or none chosen. */
  "document_ai.not_configured":
    "AI isn't set up for your company yet. An admin can set it up in Settings › AI and spend.",
  "document_ai.failed":
    "The writing assistant couldn't finish this. Try again in a moment.",
});
