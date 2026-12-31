import { z } from "zod";

import {
  isPrivateHost,
  isMetadataHost,
  carriesAddress,
} from "./private-hosts.ts";
import { askLine } from "./visible-text.ts";

/**
 * How much the chat's agent may ask at once (`askQuestions`): a few short
 * questions, each with a few options, plain text, one line each. The
 * person can always answer in their own words, which the page offers
 * itself, or type instead.
 */
export const chatAskLimits = {
  questions: 4,
  optionsMin: 2,
  options: 4,
  headerLength: 24,
  questionLength: 300,
  labelLength: 80,
  descriptionLength: 160,
} as const;

/** An option to pick: a few words, and a line saying what it means. */
const askOptionSchema = z.strictObject({
  label: askLine(chatAskLimits.labelLength),
  description: askLine(chatAskLimits.descriptionLength).optional(),
});

/**
 * A question with options to pick from: one, or several (`multiple`),
 * the agent's own pick marked (`recommended`, an option's index). A short
 * `header` names what it is about.
 */
const choiceAskSchema = z
  .strictObject({
    kind: z.literal("choice"),
    header: askLine(chatAskLimits.headerLength).optional(),
    question: askLine(chatAskLimits.questionLength),
    options: z
      .array(askOptionSchema)
      .min(chatAskLimits.optionsMin)
      .max(chatAskLimits.options)
      .refine(
        (options) =>
          new Set(options.map(({ label }) => label)).size === options.length,
        { message: "A question's options all have different labels" }
      ),
    multiple: z.boolean().optional(),
    recommended: z.int().min(0).optional(),
  })
  .refine(
    ({ options, recommended }) =>
      recommended === undefined || recommended < options.length,
    { message: "`recommended` is the index of one of the options" }
  );

const input = { id: askLine(64), label: askLine(80) };

const optionalInput = { ...input, required: z.boolean().optional() };

const placeholder = askLine(120).optional();

const askSchema = z.discriminatedUnion("kind", [
  choiceAskSchema,
  z.strictObject({
    ...optionalInput,
    kind: z.literal("text"),
    placeholder,
    multiline: z.boolean().optional(),
    maxLength: z.int().positive().max(100_000).optional(),
  }),
  z
    .strictObject({
      ...optionalInput,
      kind: z.literal("number"),
      placeholder,
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().positive().optional(),
    })
    .refine(
      ({ min, max }) => min === undefined || max === undefined || min <= max
    ),
  z.strictObject({
    ...optionalInput,
    kind: z.literal("select"),
    options: z
      .array(z.strictObject({ value: askLine(80), label: askLine(80) }))
      .min(1)
      .max(20)
      .refine(
        (options) =>
          new Set(options.map((o) => o.value)).size === options.length &&
          new Set(options.map((o) => o.label)).size === options.length
      ),
  }),
  z.strictObject({
    ...input,
    kind: z.literal("boolean"),
    description: askLine(160).optional(),
    defaultValue: z.boolean().optional(),
  }),
]);

const httpsUrlSchema = askLine(2048).refine((value) => {
  const url = URL.parse(value);
  if (!url) {
    return false;
  }
  const host = url.hostname.replace(/\.+$/u, "");
  return (
    host.length > 0 &&
    /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/iu.test(value) &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !isPrivateHost(host) &&
    !isMetadataHost(host) &&
    !carriesAddress(host)
  );
});

export const chatSecretFieldSchema = z.strictObject({
  name: askLine(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/u)
    .refine((name) => name !== "constructor" && name !== "prototype"),
  label: askLine(80),
  placeholder,
  secret: z.boolean(),
});

export const chatSecretInputSchema = z.strictObject({
  target: askLine(80),
  label: askLine(100),
  reason: askLine(300),
  helpUrl: httpsUrlSchema.optional(),
  fields: z
    .array(chatSecretFieldSchema)
    .min(1)
    .max(4)
    .refine(
      (fields) =>
        fields.some((f) => f.secret) &&
        new Set(fields.map((f) => f.name)).size === fields.length
    ),
});

export type ChatSecretInput = z.infer<typeof chatSecretInputSchema>;

export const chatSecretRequestSchema = chatSecretInputSchema.extend({
  callId: askLine(512),
  readOutside: z.boolean(),
  state: z.enum(["pending", "saved", "declined"]),
  masks: z.record(z.string(), z.string()).optional(),
});

export type ChatSecretRequest = z.infer<typeof chatSecretRequestSchema>;

export type ChatAskItem = z.infer<typeof askSchema>;

/** What the agent asks the person at once, as it calls `askQuestions`. */
export const chatAskSchema = z.strictObject({
  questions: z
    .array(askSchema)
    .min(1)
    .max(chatAskLimits.questions)
    .refine((questions) => {
      const ids = questions.flatMap((item) =>
        item.kind === "choice" ? [] : [item.id]
      );
      return new Set(ids).size === ids.length;
    }),
});

export type ChatAsk = z.infer<typeof chatAskSchema>;

/**
 * Questions the agent asked the person: data, never commands. An option
 * only says what the person may answer; their answer is their own next
 * message, and anything the agent then changes still waits for them to
 * confirm it in Grasp.
 */
export interface ChatAsked extends ChatAsk {
  /** The call that asked them. */
  callId: string;
}
