import {
  recallQuestionSchema,
  wellFormedString,
  sourceIdMaxLength,
} from "@grasp-os/shared/brain-code";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { skillNameSchema } from "@grasp-os/shared/skills";
import { z } from "zod";

import { principalSchema } from "./common.ts";
import { recallRequestSchema } from "./recall.ts";
import {
  sourceListRequestSchema,
  sourceIdSchema,
  personReaderSchema,
  versionSchema,
  currentReadMax,
  instructionsTextSchema,
  changeKeySchema,
} from "./sources.ts";
import type { SourceId } from "./sources.ts";

export const skillListRequestSchema = sourceListRequestSchema.pick({
  reader: true,
  prefixes: true,
  after: true,
});
export type SkillListRequest = z.infer<typeof skillListRequestSchema>;

/** Prefixes in descending override order. Only a personal store returns
 * override names, so shared results can exclude them before truncation. */
export const skillSelectionRequestSchema = skillListRequestSchema
  .omit({ after: true })
  .extend({
    task: recallQuestionSchema,
    meaning: recallRequestSchema.shape.meaning,
    shipped: z.array(skillNameSchema),
    overrides: z.array(skillNameSchema),
    held: z.array(
      z.strictObject({ provider: z.string(), tools: z.array(z.string()) })
    ),
  });
export type SkillSelectionRequest = z.infer<typeof skillSelectionRequestSchema>;

export interface SkillSelection {
  skills: (IndexedSkill & { score: number })[];
  overrides: string[];
}

export interface IndexedSkill {
  source: SourceId;
  version: number;
  updatedAt: Date;
  title: string;
  summary: string;
  requirements: string | null;
  home: string | null;
}
export interface SkillList {
  skills: IndexedSkill[];
  more: boolean;
}

/**
 * The keys of Grasp's own skills, shipped with each release (core's
 * `addShippedSkill`): never in an export, as each release adds them again.
 */
export const shippedSkillsPrefix = "skill:grasp:";

/**
 * Skill proposals (skill-proposals.ts), in a person's own store alone: a
 * draft of a skill of theirs, written by the host's model from sources of
 * theirs that keep ending the same way. Its key is the host's, for what
 * those sources have in common: the SHA-256 of it, as hex, so the store
 * never names it.
 */
export const proposalKeySchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * A proposal to draft for `person` under `key`, unless one was drafted
 * under it already: of what the host queued it for (`subject`, the host's
 * own words, which name no source), and what the host says the sources
 * have in common (`about`), as long as an instruction file at most. It
 * names no source: the draft asks the host which, as it runs
 * (`ProposalSources`).
 */
export const proposalRequestSchema = z.strictObject({
  person: principalSchema,
  key: proposalKeySchema,
  about: wellFormedString().min(1).max(instructionsMaxLength),
  subject: wellFormedString().min(1).max(sourceIdMaxLength),
});
export type ProposalRequest = z.infer<typeof proposalRequestSchema>;

/**
 * The sources a draft is to be drawn from, as the host picks them at the
 * moment it runs, for what it queued it for (`subject`): at most a read
 * of current versions (`currentReadMax`); none when its rule doesn't hold
 * now. Only a person's own store's alarm is given it (`AlarmHost`).
 */
export type ProposalSources = (subject: string) => Promise<SourceId[]>;

/** The open proposals of a person's own store, asked by that person. */
export const proposalsRequestSchema = z.strictObject({
  /** A small page of readable drafts, optionally only for a particular chat group. */
  discovery: z
    .strictObject({
      after: proposalKeySchema.optional(),
      chat: sourceIdSchema.optional(),
    })
    .optional(),
  reader: personReaderSchema,
});
export type ProposalsRequest = z.infer<typeof proposalsRequestSchema>;

/** The exact draft shown to a person, including its source versions. */
export const proposalBasisSchema = z
  .array(z.strictObject({ source: sourceIdSchema, version: versionSchema }))
  .max(currentReadMax);

const skillProposalSchema = z.strictObject({
  key: proposalKeySchema,
  text: instructionsTextSchema,
  restsOn: proposalBasisSchema,
  draftedAt: z.date(),
});
export type SkillProposal = z.infer<typeof skillProposalSchema>;

/** A stale decision must never settle a replacement under the same key. */
export const staleProposal =
  "The Brain refused it: the proposal is no longer open";

/** Dismiss this draft, or save it as a new private skill in the same transaction. */
export const proposalSettleSchema = z.strictObject({
  person: principalSchema,
  draft: skillProposalSchema,
  add: z
    .strictObject({
      source: sourceIdSchema.refine((source) =>
        source.startsWith("skill:person:")
      ),
      change: changeKeySchema,
    })
    .optional(),
});
export type ProposalSettle = z.infer<typeof proposalSettleSchema>;
