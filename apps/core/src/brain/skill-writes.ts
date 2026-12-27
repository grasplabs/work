import {
  instructionsTextSchema,
  sourceIdSchema,
  staleProposal,
  staleVersion,
} from "@grasp-os/brain/contract";
import type { Access, Reader, SkillProposal } from "@grasp-os/brain/contract";
import { skillCardOf } from "@grasp-os/brain/skills";
import { skillErrors } from "@grasp-os/shared/skills";
import { z } from "zod";

import { companyGroup } from "./readers.ts";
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
import { idSchema, teamGroup, teamPrefix } from "./validation.ts";

/**
 * Whom a shared skill is for: every member (`company`), or one team's
 * members (`team`). Stored by core (skills/shares.ts) as the Brain's own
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
 * reconciler (skills/shares.ts): the release's person, which no member is,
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
 * Writes `audience`'s skill `name` as a decision says (skills/shares.ts):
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
 * shows a skill a person may add (skills/proposals.ts) asks the same.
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
 * a proposal, settlement and writing check the expected prior version
 * together (none for a new skill, the reviewed version for an edit). A
 * change the store already has still answers with the version it made, so
 * a retry of the same add adds nothing twice.
 */
export const addOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  added:
    | { change: string; text: string }
    | { change: string; draft: SkillProposal }
): Promise<SkillAt> => {
  const reader = await skillReaderOf(env, personId, "person");
  const change = skillErrors.parse(
    "skills.invalid",
    changeSchema,
    added.change
  );
  const text = ownSkillTextOf("draft" in added ? added.draft.text : added.text);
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
      "draft" in added
        ? await store.settleSkillProposal({
            person: reader.person,
            draft: added.draft,
            add: { source: key, change },
          })
        : await store.addInstructions({ source: key, change, text, access })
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
      throw skillErrors.create("skills.name_taken");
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
// ending the same way (@grasp-os/brain skill-proposals.ts). Core
// decides when and from which (skills/proposals.ts); here they are named
// for the store, each call for the member core verified alone, in their
// own store alone.

/** A person's open proposal, as core reads it: its card, its text, and the sources it rests on. */
export interface OwnSkillProposal {
  draft: SkillProposal;
  name: string;
  description: string;
  restsOn: SourceRef[];
  refines?: number;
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

const proposalCards = (listed: SkillProposal[]): OwnSkillProposal[] =>
  listed.flatMap((draft) => {
    const card = skillCardOf(draft.text);
    if (card === null) {
      return [];
    }
    const [target] = draft.restsOn;
    const refining =
      target?.source === skillKeyOf({ scope: "person", name: card.name }) &&
      draft.restsOn.length === 1;
    return [
      {
        draft,
        ...card,
        ...(refining ? { refines: target.version } : {}),
        restsOn: refining
          ? []
          : draft.restsOn.map(({ source }) => sourceRefOf(source)),
      },
    ];
  });

/** The member's open proposals while their sources remain current and readable. */
export const ownSkillProposalsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<OwnSkillProposal[]> => {
  const reader = await skillReaderOf(env, personId, "person");
  return proposalCards(
    await ownBrain(env, reader.person).skillProposals({ reader })
  );
};

/** Discovery stops at the first actionable page. Advance by the store's key
 * even if none of its drafts can be read as a skill card.
 * @yields {OwnSkillProposal[]} A bounded page of the member's readable proposal cards.
 */
export const ownSkillProposalPages = async function* ownSkillProposalPages(
  env: BrainEnv & ReaderEnv,
  personId: string,
  chat?: string
) {
  if (chat !== undefined && !sourceIdSchema.safeParse(chat).success) {
    return;
  }
  const reader = await skillReaderOf(env, personId, "person");
  const store = ownBrain(env, reader.person);
  let after: string | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- the previous page supplies the cursor
    const drafts = await store.skillProposals({
      reader,
      discovery: { after, chat },
    });
    const last = drafts.at(-1);
    if (!last) {
      return;
    }
    after = last.key;
    yield proposalCards(drafts);
  }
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
