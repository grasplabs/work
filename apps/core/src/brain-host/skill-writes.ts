import {
  instructionsTextSchema,
  staleProposal,
  staleVersion,
} from "@grasp-os/brain-next/contract";
import type {
  Access,
  Reader,
  SkillProposal,
} from "@grasp-os/brain-next/contract";
import { skillCardOf } from "@grasp-os/brain-next/skills";
import { skillErrors } from "@grasp-os/shared/skills";
import { z } from "zod";

import { companyGroup, teamGroup } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { skillKeyOf, skillSchema } from "./skill-keys.ts";
import type { Skill, SkillAt } from "./skill-keys.ts";
import {
  releaseReader,
  retiredGroup,
  skillReaderOf,
  skillTextOf,
} from "./skills.ts";
import { changeSchema, sourceRefOf } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { brain, keptIn, ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { idSchema, teamPrefix } from "./validation.ts";

/**
 * Whom a shared skill is for: every member (`company`), or one team's
 * members (`team`). Stored by core (skill-shares.ts) as the Brain's own
 * name of that group (`audienceKeyOf`), and read back only through
 * `audienceOf`, which never takes a missing or malformed one for the
 * company.
 */
export type SkillAudience =
  | { kind: "company" }
  | { kind: "team"; team: string };

const audienceSchema = z.union([
  z.strictObject({ kind: z.literal("company") }),
  z.strictObject({ kind: z.literal("team"), team: idSchema }),
]);

/** The group `audience` reads as, which is also how core stores it. */
export const audienceKeyOf = (audience: SkillAudience): string => {
  const checkedAudience = skillErrors.parse(
    "skills.invalid",
    audienceSchema,
    audience
  );
  return checkedAudience.kind === "company"
    ? companyGroup
    : teamGroup(checkedAudience.team);
};

/**
 * `stored` (`audienceKeyOf`) as the audience it names, or null for
 * anything else, a missing one among them: never the company unless it
 * says so.
 */
export const audienceOf = (stored: unknown): SkillAudience | null => {
  if (stored === companyGroup) {
    return { kind: "company" };
  }
  if (typeof stored !== "string" || !stored.startsWith(teamPrefix)) {
    return null;
  }
  const team = idSchema.safeParse(stored.slice(teamPrefix.length));
  return team.success ? { kind: "team", team: team.data } : null;
};

/** The shared skill `name` for `audience`, as the skill a reader names. */
const sharedSkillOf = (audience: SkillAudience, name: string): Skill =>
  skillErrors.parse(
    "skills.invalid",
    skillSchema,
    audience.kind === "company"
      ? { scope: "company", name }
      : { scope: "team", team: audience.team, name }
  );

/**
 * Core's own reader of `audience`'s skills, live and retired, for the
 * reconciler (skill-shares.ts): the release's person, which no member is,
 * so it acts for nobody; it reads versions alone, never answering text.
 */
const decisionsReaderOf = (audience: SkillAudience): Reader => ({
  person: releaseReader.person,
  groups: [audienceKeyOf(audience), retiredGroup],
});

/**
 * The current version of `audience`'s skill `name`, live or retired; null
 * while it has none. What the reconciler writes over (`after`).
 */
export const sharedSkillVersion = async (
  env: BrainEnv,
  { audience, name }: { audience: SkillAudience; name: string }
): Promise<number | null> => {
  // The newest version listed, live or retired, is the current one: read
  // without its text, which nothing here needs.
  const { versions } = await brain(env).listVersions({
    source: skillKeyOf(sharedSkillOf(audience, name)),
    reader: decisionsReaderOf(audience),
    limit: 1,
  });
  return versions[0]?.version ?? null;
};

/**
 * The version of `audience`'s skill `name` its change `change` made, live
 * or retired, if it made one: a number alone, never text. How the
 * reconciler learns what a decision did in the Brain, whether or not a
 * reply ever came back.
 */
export const sharedChangeVersion = async (
  env: BrainEnv,
  asked: { audience: SkillAudience; name: string; change: string }
): Promise<number | null> =>
  await brain(env).changeVersion({
    source: skillKeyOf(sharedSkillOf(asked.audience, asked.name)),
    change: skillErrors.parse("skills.invalid", changeSchema, asked.change),
    reader: decisionsReaderOf(asked.audience),
  });

/**
 * Writes `audience`'s skill `name` as a decision says (skill-shares.ts):
 * `text` as its next version, readable by the audience's members (every
 * member, or the team's), or `retired`, readable by no one (its versions
 * stay as history). Under `change`, the decision's own, so a retry writes
 * nothing twice (the store answers a change it has with the version it
 * made, first); and only while the current version is still `after`
 * (`sharedSkillVersion`, null for none), checked in the store's own
 * transaction: otherwise `stale`, and nothing written. Answers the
 * version it made.
 *
 * Who may decide is checked where the decision is written, in core's
 * database; this only writes what a recorded decision says. The one way
 * a shared skill is written.
 */
export const writeSharedSkill = async (
  env: BrainEnv,
  written: {
    audience: SkillAudience;
    name: string;
    change: string;
    text: string;
    retired: boolean;
    after: number | null;
  }
): Promise<number | "stale"> => {
  const source = skillKeyOf(sharedSkillOf(written.audience, written.name));
  try {
    const { version } = await brain(env).addInstructions({
      source,
      change: skillErrors.parse("skills.invalid", changeSchema, written.change),
      text: skillTextOf(written.name, written.text),
      access: {
        kind: "audience",
        group: written.retired ? retiredGroup : audienceKeyOf(written.audience),
      },
      after: written.after,
    });
    return version;
  } catch (error) {
    if (error instanceof Error && error.message === staleVersion) {
      return "stale";
    }
    throw error;
  }
};

/**
 * `text` as a person's own skill takes it (`addOwnSkill`): a skill in the
 * Agent Skills format whose card names it, what it needs readable, at
 * most an instruction file's length; `skills.invalid` otherwise. What
 * shows a skill a person may add (skill-proposals.ts) asks the same.
 */
export const ownSkillTextOf = (text: unknown): string => {
  const name = skillCardOf(
    skillErrors.parse("skills.invalid", instructionsTextSchema, text)
  )?.name;
  if (name === undefined) {
    throw skillErrors.create("skills.invalid");
  }
  return skillTextOf(name, text);
};

/**
 * Adds `text` as the next version of the member `personId`'s own skill of
 * the name its frontmatter gives, in their own store (`keptIn`, with
 * `owner` access), readable by them alone; the one before stays as
 * history. `change` as `writeSharedSkill`'s. Refused (`skills.invalid`)
 * for text that isn't a skill (what it needs, if it says, included),
 * (`skills.name_erased`) for a name of theirs they erased, and
 * `permission.person_inactive` once they are no longer a member. With
 * a proposal, settled and written only while they have no skill of that
 * name, checked in the same transaction (`after: null`), and refused
 * (`skills.name_taken`) otherwise, nothing written: so it never makes
 * text of theirs history, however a save of theirs lands meanwhile. With
 * an `update` of the proposal (its `text`, written over the skill's
 * current version `after`), or `after` for text of their own (a
 * restore), written only while that is still the current version:
 * `skills.changed` otherwise, nothing written. A change the store already
 * has still answers with the version it made, so a retry of the same add
 * adds nothing twice.
 */
export const addOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  added:
    | { change: string; text: string; after?: number }
    | {
        change: string;
        draft: SkillProposal;
        update?: { text: string; after: number };
      }
): Promise<SkillAt> => {
  const reader = await skillReaderOf(env, personId, "person");
  const change = skillErrors.parse(
    "skills.invalid",
    changeSchema,
    added.change
  );
  const proposed = "draft" in added ? added : undefined;
  const asked =
    "draft" in added
      ? {
          after: added.update?.after,
          text: added.update?.text ?? added.draft.text,
        }
      : { after: added.after, text: added.text };
  const { after } = asked;
  const text = ownSkillTextOf(asked.text);
  const name = skillCardOf(text)?.name;
  if (name === undefined) {
    throw skillErrors.create("skills.invalid");
  }
  const skill = { scope: "person", name } as const;
  const key = skillKeyOf(skill);
  const access: Access = { kind: "owner", person: reader.person };
  // A name they erased stays erased for good (`eraseOwnSkill`): its key
  // is closed, so a pin of one of its versions never means other text.
  if ((await ownBrain(env, reader.person).keyState(key)) === "erased") {
    throw skillErrors.create("skills.name_erased");
  }
  try {
    const saved = await keptIn(env, key, access, async (store) =>
      proposed === undefined
        ? await store.addInstructions({
            source: key,
            change,
            text,
            access,
            ...(after === undefined ? {} : { after }),
          })
        : await store.settleSkillProposal({
            person: reader.person,
            draft: proposed.draft,
            add: {
              source: key,
              change,
              ...(after === undefined ? {} : { update: { text, after } }),
            },
          })
    );
    if (saved === null) {
      throw skillErrors.create("skills.not_found");
    }
    return { ...skill, version: saved.version };
  } catch (error) {
    if (error instanceof Error && error.message === staleProposal) {
      throw skillErrors.create("skills.not_found");
    }
    if (error instanceof Error && error.message === staleVersion) {
      throw skillErrors.create(
        after === undefined ? "skills.name_taken" : "skills.changed"
      );
    }
    throw error;
  }
};

/**
 * Erases the member `personId`'s own skill `name` for good, every version,
 * from their own store; its key is closed there, as `eraseSource` closes
 * one. Answers alike whether they had it. Safe to repeat; a call that
 * failed must be repeated until it returns, as `eraseSource`'s. Refused
 * once they are no longer a member (an erasure of the person erases their
 * whole store: `erasePerson`).
 *
 * The one erasure from an own store not closed in the shared ledger
 * (`erasedFromOwnStore`): a person's skill's key (`skill:person:<name>`)
 * names no person, so every member's skill of that name has the same key,
 * and closing it there would make staff's lookup of that key answer
 * erased for anyone's, once one member deleted theirs, and tell staff
 * that someone had a skill of that name. Staff's lookup answers "not
 * erased" for it, with its hedge.
 */
export const eraseOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  name: string
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  const skill = skillErrors.parse("skills.invalid", skillSchema, {
    scope: "person",
    name,
  });
  await ownBrain(env, person).eraseSource({
    source: skillKeyOf(skill),
    reason: "deleted",
  });
};

// Skill proposals (GRA-1756): a draft of a person's own skill, which the
// Brain's model writes in their own store from sources of theirs that keep
// ending the same way (@grasp-os/brain-next skill-proposals.ts). Core
// decides when and from which (skill-proposals.ts); here they are named
// for the store, each call for the member core verified alone, in their
// own store alone.

/** A person's open proposal, as core reads it: its card, its text, and the sources it rests on. */
export interface OwnSkillProposal {
  draft: SkillProposal;
  name: string;
  description: string;
  restsOn: SourceRef[];
}

/**
 * Asks the member `personId`'s own store to draft a skill under `key`,
 * for `subject` (core's words: the draft asks core which sources as it
 * runs, `alarmHostOf`) and `about`, unless it drafted one under it
 * already. Refused once they are no longer a member.
 */
export const proposeOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { key, about, subject }: { key: string; about: string; subject: string }
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  await ownBrain(env, person).proposeSkill({ person, key, about, subject });
};

/**
 * The member `personId`'s open proposals, each only while every source
 * version it rests on is still current and theirs to read, as their own
 * store lists them. Refused once they are no longer a member.
 */
export const ownSkillProposalsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<OwnSkillProposal[]> => {
  const reader = await skillReaderOf(env, personId, "person");
  const listed = await ownBrain(env, reader.person).skillProposals({ reader });
  return listed.flatMap((draft) => {
    const card = skillCardOf(draft.text);
    return card === null
      ? []
      : [
          {
            draft,
            name: card.name,
            description: card.description,
            restsOn: draft.restsOn.map(({ source }) => sourceRefOf(source)),
          },
        ];
  });
};

/** Dismisses the exact draft shown to this member, only while still open. */
export const settleOwnSkillProposal = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  draft: SkillProposal
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  try {
    await ownBrain(env, person).settleSkillProposal({ person, draft });
  } catch (error) {
    if (error instanceof Error && error.message === staleProposal) {
      throw skillErrors.create("skills.not_found");
    }
    throw error;
  }
};

/**
 * That the exact `draft` shown to the member `personId` is still open,
 * resting on runs they may still read, and their own skill `name` is still
 * at `version`, decided together in their own store as it answers
 * (`checkSkillProposal`): `skills.not_found` for a draft they may no longer
 * decide or a skill they no longer have, `skills.changed` for one saved
 * meanwhile. Refused once they are no longer a member.
 */
export const checkOwnSkillProposal = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  draft: SkillProposal,
  { name, version }: { name: string; version: number }
): Promise<void> => {
  const reader = await skillReaderOf(env, personId, "person");
  const skill = skillErrors.parse("skills.invalid", skillSchema, {
    scope: "person",
    name,
  });
  let current: number | null;
  try {
    current = await ownBrain(env, reader.person).checkSkillProposal({
      reader,
      draft,
      skill: skillKeyOf(skill),
    });
  } catch (error) {
    if (error instanceof Error && error.message === staleProposal) {
      throw skillErrors.create("skills.not_found");
    }
    throw error;
  }
  if (current === null) {
    throw skillErrors.create("skills.not_found");
  }
  if (current !== version) {
    throw skillErrors.create("skills.changed");
  }
};
