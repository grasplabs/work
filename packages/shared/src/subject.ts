import { z } from "zod";

// What a draft, a version, a question or a chat's work is about: an App, a
// workflow or a client's own connector, by its ID. They share one draft
// system and one set of versions (core's apps/drafts/drafts.ts and
// versions/publish.ts), each named by this.

/** The kinds of thing that have a draft and versions of their own. */
export const subjectKinds = ["app", "workflow", "connector"] as const;
export type SubjectKind = (typeof subjectKinds)[number];

/** One App, workflow or client connector, by its kind and ID. */
export const subjectSchema = z.strictObject({
  kind: z.enum(subjectKinds),
  id: z.string().min(1).max(256),
});
export type Subject = z.infer<typeof subjectSchema>;

/**
 * The kinds of subject a chat works on and is asked about: an App or a
 * workflow. A client connector's draft, which a chat's agent writes too,
 * is no chat's work: no chat lists it or is asked about it.
 */
export const chatSubjectKinds = [
  "app",
  "workflow",
] as const satisfies readonly SubjectKind[];
export type ChatSubjectKind = (typeof chatSubjectKinds)[number];

/** One App or workflow a chat is about, by its kind and ID. */
export const chatSubjectSchema = subjectSchema.extend({
  kind: z.enum(chatSubjectKinds),
});
export type ChatSubject = z.infer<typeof chatSubjectSchema>;

/**
 * The teammate a chat is with, by its ID. No subject (`Subject`): nobody
 * makes, drafts, publishes or changes one through a chat, so nothing that
 * takes a subject takes a teammate.
 */
export const chatTeammateSchema = z.strictObject({
  kind: z.literal("teammate"),
  id: subjectSchema.shape.id,
});

/** What a chat is about: the App or workflow it works on, or the teammate it is with. */
export const chatAboutSchema = z.union([chatSubjectSchema, chatTeammateSchema]);
export type ChatAbout = z.infer<typeof chatAboutSchema>;

/** The kinds of thing a chat is about, as a database keeps them. */
export const chatAboutKinds = [
  ...chatSubjectKinds,
  "teammate",
] as const satisfies readonly ChatAbout["kind"][];
