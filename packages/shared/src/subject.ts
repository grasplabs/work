import { z } from "zod";

// What a draft, a version, a question or a chat's work is about: an App, a
// workflow or a client's own connector, by its ID. They share one draft
// system and one set of versions (core's drafts.ts and publish.ts), each
// named by this.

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
