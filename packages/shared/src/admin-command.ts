import { z } from "zod";

import { graspAiLimitSchema, graspAiModelSchema } from "./ai-providers.ts";
import { defineErrorFamily } from "./errors.ts";
import { identifierMaxLength } from "./identifier.ts";
import { onboardingFlowSchema } from "./onboarding-flow.ts";
import { gateThresholds } from "./onboarding-gate.ts";
import { orgRulesSchema, stephenSetupSchema } from "./onboarding-staff.ts";
import {
  agreementsSchema,
  onboardingPeopleMax,
  rosterPersonSchema,
  rosterTeamSchema,
} from "./onboarding.ts";

// Steering a client's onboarding from Grasp's admin, and setting what
// Grasp's AI runs on for it: every change staff make to a company's
// onboarding, or to its Grasp's AI, is a command, one envelope core applies
// in one place (core's admin-command.ts), audited as the staff member
// Cloudflare Access let into the admin. Steering is part of setting up a
// deployment, so it lives in the admin, never in the company's own Grasp:
// the agreements with the company included (the DPA and the rest, with
// the days they were signed), which staff record here, never by signing in
// to the company's Grasp. What the company decides in its own Grasp isn't
// steering, and no command changes it: who works where, and deleting
// interviews.
//
// A command is delivered, not called: today the admin posts it straight to
// the company's core, signed with the key both derive from the client's
// admin call secret for this purpose alone, as it asks for the snapshot. An
// on-prem core that only connects out will fetch its pending commands
// instead and hand them to the same handler. So a command never answers
// with data: what changed shows in the next snapshot, and it applies once
// however often it is delivered (by its `id`).
//
// What can go wrong, and what stops it:
//
// - Someone but the admin changing a company's onboarding, or the admin's
//   command for one company applied in another: only an envelope signed
//   with this company's own key for this purpose is taken. A key for the
//   snapshot, the kickoff or another company's opens nothing here.
// - A command delivered twice (a retry, or a delivery caught and sent
//   again): core keeps every id it applied, and applies one only once.
// - A command caught on its way and delivered later for the first time:
//   it carries when it was issued, and core takes it only within a few
//   minutes of that.
// - Grasp steering where the company keeps its staff out: core checks the
//   company's Grasp staff access before it applies one.
// - A malformed or oversized command: the envelope is bounded in bytes and
//   every payload is checked against its type's schema before anything is
//   applied.

/** Where the admin delivers a command to a company's core. Behind the router-secret check. */
export const adminCommandPath = "/platform/admin/command";

/** The purpose the envelope's signing key is derived for (`hkdfHmacKey`). */
export const adminCommandPurpose = "grasp-os admin command key";

/** How far from core's clock a command may have been issued. */
export const adminCommandMaxSkewMs = 5 * 60 * 1000;

/** The most bytes an envelope may have: Stephen's setup at its longest, and room for the rest. */
export const adminCommandMaxBytes = 128 * 1024;

const personId = rosterPersonSchema.shape.id;

/** A piece of work's id, as the team map makes them. */
const workId = z.string().min(1).max(64);

const none = z.strictObject({});

const tokenCount = z.int().nonnegative();

/**
 * What a provider's own records say one request used: its input with the
 * cache's reads and writes among it, and the one-hour writes among those.
 */
export const providerTokens = {
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  cacheReadTokens: tokenCount,
  cacheWriteTokens: tokenCount,
  cacheWriteHourTokens: tokenCount,
};
export type ProviderTokens = z.output<z.ZodObject<typeof providerTokens>>;

/** Whether the cache's tokens fit where `providerTokens` says they are. */
export const cacheTokensFit = (used: ProviderTokens): boolean =>
  used.cacheReadTokens + used.cacheWriteTokens <= used.inputTokens &&
  used.cacheWriteHourTokens <= used.cacheWriteTokens;

/** Every command, by type, with what it carries. */
const commandPayloads = {
  /** Where the agreements stand: until all are in, no link opens or goes out. */
  "onboarding.agreements": z.strictObject({ agreements: agreementsSchema }),
  /** Notes the one reminder for each of these people. */
  "onboarding.remind": z.strictObject({
    people: z.array(personId).min(1).max(onboardingPeopleMax),
  }),
  /** Asks a team that doesn't take part in. */
  "onboarding.ask_in": z.strictObject({ team: rosterTeamSchema.shape.id }),
  /** Sends someone's failed mail again. */
  "onboarding.send_mail_again": z.strictObject({ person: personId }),
  /** Sends now the mail a day's limit holds: staff changed its limit, or started its mail again. */
  "onboarding.deliver_mail": none,
  /** Gives someone who lost their device a new start: what they said goes. */
  "onboarding.new_start": z.strictObject({ person: personId }),
  /** Grasp's go: opens the company's Grasp to everyone. */
  "onboarding.gate.open": none,
  /** Takes the go back: closes it again to all but its admins. */
  "onboarding.gate.close": none,
  /** How much Grasp has to know before it is ready to open, in percent. */
  "onboarding.gate.threshold": z.strictObject({
    threshold: z.union(gateThresholds.map((each) => z.literal(each))),
  }),
  /** Pauses the interviews: no link opens or goes out. */
  "onboarding.pause": none,
  /** Lets the interviews run again. */
  "onboarding.resume": none,
  /** When a piece of work counts as known here; null takes the defaults back. */
  "onboarding.rules": z.strictObject({ rules: orgRulesSchema.nullable() }),
  /** Counts a piece of work as known by hand, or stops doing so. */
  "onboarding.count_as_known": z.strictObject({
    work: workId,
    counted: z.boolean(),
  }),
  /** Draws a piece of work again from what its people agreed to. */
  "onboarding.draw_again": z.strictObject({ work: workId }),
  /** How Stephen is set up here; null takes the kickoff's suggestion back. */
  "onboarding.stephen": z.strictObject({
    setup: stephenSetupSchema.nullable(),
  }),
  /** How much onboarding the company goes through; null takes all of it back. */
  "onboarding.flow": z.strictObject({
    flow: onboardingFlowSchema.nullable(),
  }),
  /**
   * The model Grasp's AI runs on for the company: one its core's catalog
   * offers for Grasp's AI, of a provider Grasp has a key for there.
   */
  "grasp_ai.model": z.strictObject({ model: graspAiModelSchema }),
  /** The most the company's use of Grasp's AI may come to in a month, in whole US dollars. */
  "grasp_ai.limit": z.strictObject({ limitUsd: graspAiLimitSchema }),
  /** Staff allow each kind of customer key independently. */
  "grasp_ai.access": z.strictObject({
    scope: z.enum(["organization", "personal"]),
    allowed: z.boolean(),
  }),
  /**
   * Gives back what one request on Grasp's AI holds of this month's limit,
   * once staff saw in the provider's own records that it billed nothing:
   * its exact ID, one at a time, never inferred.
   */
  "grasp_ai.release": z.strictObject({
    id: z.uuid(),
    confirmedUnbilled: z.literal(true),
  }),
  /**
   * Counts one request on Grasp's AI whose answer broke off at what the
   * provider's own records say it used, in place of core's estimate and of
   * all it holds: the request and the record under its ID, both exact.
   */
  "grasp_ai.settle": z.strictObject({
    id: z.uuid(),
    providerRequestId: z.string().min(1).max(128),
    providerUsage: z
      .strictObject({ ...providerTokens, inputTokens: z.int().positive() })
      .refine(cacheTokensFit, "Cache counts must be subsets of input"),
    confirmedUsage: z.literal(true),
  }),
} as const;

type CommandPayloads = typeof commandPayloads;

/** A command's type. */
export type AdminCommandType = keyof CommandPayloads;

/** One type's command: what the admin's page asks for. */
const commandOf = <T extends AdminCommandType>(type: T) =>
  z.strictObject({ type: z.literal(type), payload: commandPayloads[type] });

/** A command as staff give it, before it is put in its envelope. */
export const adminCommandSchema = z.discriminatedUnion("type", [
  commandOf("onboarding.agreements"),
  commandOf("onboarding.remind"),
  commandOf("onboarding.ask_in"),
  commandOf("onboarding.send_mail_again"),
  commandOf("onboarding.deliver_mail"),
  commandOf("onboarding.new_start"),
  commandOf("onboarding.gate.open"),
  commandOf("onboarding.gate.close"),
  commandOf("onboarding.gate.threshold"),
  commandOf("onboarding.pause"),
  commandOf("onboarding.resume"),
  commandOf("onboarding.rules"),
  commandOf("onboarding.count_as_known"),
  commandOf("onboarding.draw_again"),
  commandOf("onboarding.stephen"),
  commandOf("onboarding.flow"),
  commandOf("grasp_ai.model"),
  commandOf("grasp_ai.limit"),
  commandOf("grasp_ai.access"),
  commandOf("grasp_ai.release"),
  commandOf("grasp_ai.settle"),
]);
/** What the admin asks: a type and what it carries. */
export type AdminCommand = z.input<typeof adminCommandSchema>;

const staffSchema = z.strictObject({
  email: z.email().max(identifierMaxLength).toLowerCase(),
});

/** One type's envelope: the command and what goes with every one. */
const envelopeOf = <T extends AdminCommandType>(type: T) =>
  z.strictObject({
    /** The command's own id: the same id applies once, however often it is delivered. */
    id: z.uuid(),
    type: z.literal(type),
    payload: commandPayloads[type],
    /** The staff member who gave it, as Cloudflare Access verified them, for the audit log. */
    staff: staffSchema,
    /** When it was given. */
    issuedAt: z.iso.datetime(),
  });

/** A command as it is delivered: `{ id, type, payload, staff, issuedAt }`. */
export const adminCommandEnvelopeSchema = z.discriminatedUnion("type", [
  envelopeOf("onboarding.agreements"),
  envelopeOf("onboarding.remind"),
  envelopeOf("onboarding.ask_in"),
  envelopeOf("onboarding.send_mail_again"),
  envelopeOf("onboarding.deliver_mail"),
  envelopeOf("onboarding.new_start"),
  envelopeOf("onboarding.gate.open"),
  envelopeOf("onboarding.gate.close"),
  envelopeOf("onboarding.gate.threshold"),
  envelopeOf("onboarding.pause"),
  envelopeOf("onboarding.resume"),
  envelopeOf("onboarding.rules"),
  envelopeOf("onboarding.count_as_known"),
  envelopeOf("onboarding.draw_again"),
  envelopeOf("onboarding.stephen"),
  envelopeOf("onboarding.flow"),
  envelopeOf("grasp_ai.model"),
  envelopeOf("grasp_ai.limit"),
  envelopeOf("grasp_ai.access"),
  envelopeOf("grasp_ai.release"),
  envelopeOf("grasp_ai.settle"),
]);
export type AdminCommandEnvelope = z.output<typeof adminCommandEnvelopeSchema>;
export type AdminCommandEnvelopeInput = z.input<
  typeof adminCommandEnvelopeSchema
>;

/** What core answers a command it took: applied now, or already before under the same id. */
export const adminCommandAnswerSchema = z.object({
  id: z.uuid(),
  applied: z.enum(["now", "before"]),
});
export type AdminCommandAnswer = z.output<typeof adminCommandAnswerSchema>;

/** Why core didn't apply a command it otherwise took. */
export const adminCommandErrors = defineErrorFamily({
  "admin.command_pending":
    "That command is being applied right now. Try again in a moment.",
});

/** Why core didn't take a change staff made to Grasp's AI. */
export const graspAiErrors = defineErrorFamily({
  "grasp_ai.model_not_offered":
    "That model isn't offered for Grasp's AI on this organization's release. Choose one from its list.",
  "grasp_ai.no_key":
    "Grasp has no key here for that model's provider. Choose a model of a provider Grasp has a key for.",
  "grasp_ai.hold_not_releasable":
    "Nothing was released. Only a reservation from this month, over an hour old and with no recorded usage, can be released. Check its ID.",
  "grasp_ai.hold_not_settleable":
    "Nothing was settled. Only a reservation from this month, over an hour old, with estimated usage and this provider request ID can be settled, at counts that cost no more than was reserved for it. Check both IDs and the counts.",
});
