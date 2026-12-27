import { z } from "zod";

import { connectionIdSchema, identifierSchema } from "./ids.ts";
import { workflowEventTypeSchema } from "./workflow-resources.ts";
import {
  emailTriggerNameSchema,
  inputMappingSchema,
} from "./workflow-triggers.ts";
import { eventTypeSchema } from "./workflows.ts";

// What a link opens a workflow's Start filled in with (`?start=` on its
// page), for its builder to check, finish and add themselves: what the
// chat's agent hands them in place of adding a trigger (core's
// workflows/start-setup.ts). It is anyone's to write, as any address is, so
// it decides nothing: the form shows it as if it had been typed, and core
// checks what the person then adds as ever. It never holds a value a run
// would start with, nor which mailbox or folder is watched, as an address
// is kept in histories and logs: those are the form's to ask for.

/** Which of an event's or an email's values fill in which input fields, by JSON Pointer. */
const fieldsSchema = inputMappingSchema.shape.fields;

export const startPrefillSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("schedule"),
    cron: z.string().min(1).max(256),
    timeZone: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal("email"),
    name: emailTriggerNameSchema.optional(),
    fields: fieldsSchema,
  }),
  z.strictObject({
    kind: z.literal("connector"),
    connectionId: connectionIdSchema,
    event: eventTypeSchema,
    fields: fieldsSchema,
  }),
  z.strictObject({
    kind: z.literal("webhook"),
    source: identifierSchema,
    type: workflowEventTypeSchema,
  }),
]);

/** A start as a link fills it in. */
export type StartPrefill = z.output<typeof startPrefillSchema>;

/** What a page's `?start=` fills Start in with; none for anything else. */
export const startPrefillOf = (value: unknown): StartPrefill | undefined =>
  startPrefillSchema.safeParse(value).data;

/** The page of workflow `id`, its Start open and filled in with `prefill`. */
export const startPrefillPath = (id: string, prefill: StartPrefill): string =>
  `/workflows/${encodeURIComponent(id)}?${new URLSearchParams({
    start: JSON.stringify(prefill),
  }).toString()}`;
