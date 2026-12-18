import {
  currentReadMax,
  instructionsTextSchema,
  listPageMax,
} from "@grasp-os/brain-next/contract";
import type {
  Access,
  Brain,
  PersonReader,
  Reader,
  SourceId,
} from "@grasp-os/brain-next/contract";
import { skillCardOf, skillNameSchema } from "@grasp-os/brain-next/skills";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { skillErrors } from "@grasp-os/shared/skills";
import { z } from "zod";

import { memberOf } from "../auth/identity.ts";
import type { Member } from "../auth/identity.ts";
import { allInOrder } from "../in-order.ts";
import { shippedSkills } from "../shipped-skills.ts";
import { skillCards, skillCardsKept } from "../skill-cards.ts";
import type { SkillCardText } from "../skill-cards.ts";
import { homeSkillMetaOf, skillNeedsOf } from "../skill-needs.ts";
import { checkedInParts, ownSkillPrefix } from "./access.ts";
import { companyGroup, teamGroup } from "./readers.ts";
import type { ReaderEnv, SkillsReach } from "./readers.ts";
import {
  skillAtSchema,
  skillKeyOf,
  skillOfKey,
  skillSchema,
  teamSkillPrefix,
} from "./skill-keys.ts";
import type {
  Skill,
  SkillAt,
  SkillListed,
  SkillVersion,
} from "./skill-keys.ts";
import { changeSchema, skillsKind } from "./source-keys.ts";
import { brain, ownBrain, ownOr } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema, whileNotRestoring } from "./validation.ts";

/** Who may read Grasp's skills: every current member. */
const skillAccess: Access = { kind: "audience", group: companyGroup };

/**
 * The group a retired shared skill's last version is readable by: core
 * counts no reader in it (`skillReaderOf`, `readerOf`), so nobody lists,
 * selects or reads a retired skill, and its versions stay in the store as
 * history. Only core's reconciler reads with it (`decisionsReaderOf`),
 * answering versions, never text.
 */
export const retiredGroup = "retired-skills";

/**
 * The release's own reader of skills, to compare what is stored with what
 * it ships: the company's group, which every skill is readable by, and a
 * person no member is (core's person principals are user IDs, which never
 * hold ":"), so it reads nothing but what the company may.
 */
export const releaseReader: PersonReader = {
  person: "grasp:release",
  groups: [companyGroup],
};

/** The names of Grasp's skills this release ships: the only ones it adds. */
const shippedNames: ReadonlySet<string> = new Set(
  shippedSkills.map(({ name }) => name)
);

/** `text` checked as a skill named `name`: `skills.invalid` when it isn't. */
export const skillTextOf = (name: string, text: unknown): string => {
  const checkedText = skillErrors.parse(
    "skills.invalid",
    instructionsTextSchema,
    text
  );
  // Its card names it, and what it says it needs, and of itself for Home,
  // is the format's (skill-needs.ts): a declaration that can't be read is
  // refused here, never read later as needing nothing.
  if (
    skillCardOf(checkedText)?.name !== name ||
    skillNeedsOf(checkedText) === null ||
    homeSkillMetaOf(checkedText) === null
  ) {
    throw skillErrors.create("skills.invalid");
  }
  return checkedText;
};

/**
 * Adds `text` as the next version of the Grasp skill `name`, one this
 * release ships, readable by every member, unless it is the skill's
 * current text already (`changed` false, and nothing written); the one
 * before stays as history. `change` is as `addSource`'s. Refused
 * (`skills.invalid`) for a name the release doesn't ship, and when the
 * text isn't a skill named `name` in the Agent Skills format (what it
 * needs, if it says, included) or is over `instructionsMaxLength` UTF-16
 * units, an instruction file's limit: both fail the same way every time,
 * until another release. While the Brain restores an export, refused with
 * `brain.restoring`, to be made again later. Two adds at once may both
 * say `changed`; the store still keeps one version per text in a row.
 *
 * Grasp's own skills only: the release's install (brain-skills.ts) is its
 * one caller. Nothing here adds a shared skill: that write needs its own
 * authorization and audit (`writeSharedSkill`).
 */
export const addShippedSkill = async (
  env: BrainEnv,
  added: { name: string; change: string; text: string }
): Promise<SkillAt & { changed: boolean }> => {
  const { name, change } = skillErrors.parse(
    "skills.invalid",
    z.strictObject({
      name: skillNameSchema,
      change: changeSchema,
      text: z.string(),
    }),
    added
  );
  if (!shippedNames.has(name)) {
    throw skillErrors.create("skills.invalid");
  }
  const text = skillTextOf(name, added.text);
  const skill: Skill = { scope: "grasp", name };
  const source = skillKeyOf(skill);
  const [current] = await brain(env).readCurrent({
    sources: [source],
    reader: releaseReader,
  });
  if (current?.text === text) {
    return { ...skill, version: current.version, changed: false };
  }
  const { version } = await whileNotRestoring(
    async () =>
      await brain(env).addInstructions({
        source,
        change,
        text,
        access: skillAccess,
      })
  );
  return { ...skill, version, changed: true };
};

/**
 * Most of the company's skills, and of the teams' a reader is in, a
 * listing answers of each: past them, the ones whose current version is
 * oldest are left out. Far more than a company writes.
 */
const sharedSkillsMax = 10 * listPageMax;

/** The isolate's skill cards (skill-cards.ts). */
const cards = skillCards;

const cardKeyOf = (source: SourceId, version: number): string =>
  `${source}\u0000${version}`;

/**
 * Keeps `card` as the card of `source` at `version` in the shared cache,
 * emptying it first when full. A response holds the cards it needs in a
 * map of its own, so emptying the cache never takes one from it.
 */
const keepCard = (
  source: SourceId,
  version: number,
  card: SkillCardText | null
): void => {
  if (cards.size >= skillCardsKept) {
    cards.clear();
  }
  cards.set(cardKeyOf(source, version), card);
};

/**
 * The card `text` declares, with what it needs and what it says of itself
 * for Home, if it is the one `source` names and both are the format's:
 * otherwise none, and the skill is listed nowhere.
 */
const declaredCard = (source: SourceId, text: string): SkillCardText | null => {
  const card = skillCardOf(text);
  const needs = skillNeedsOf(text);
  const home = homeSkillMetaOf(text);
  return card !== null &&
    needs !== null &&
    home !== null &&
    card.name === skillOfKey(source)?.name
    ? { description: card.description, needs, home }
    : null;
};

/** `source` at `version` as a listing gives it, with its card, if it has one. */
const listedOf = (
  source: SourceId,
  version: number,
  card: SkillCardText | null | undefined
): SkillListed[] => {
  const skill = skillOfKey(source);
  return skill === null || card === undefined || card === null
    ? []
    : [
        {
          ...skill,
          version,
          description: card.description,
          needs: card.needs,
          home: card.home,
        },
      ];
};

/**
 * `personId` as a reader of skills (`skillReaderOf`), and the names of the
 * teams it reads as, by their IDs: what a listing names each team's skill
 * by.
 */
const skillReaderWithTeamsOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  reach: SkillsReach,
  /** `personId` as read a moment ago, for the same turn: not read again. */
  read?: Member
): Promise<{
  reader: PersonReader;
  teamNames: ReadonlyMap<string, string>;
}> => {
  const userId = checked(idSchema, personId);
  const member = read?.userId === userId ? read : await memberOf(env, userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const teams = reach === "teams" || reach === "person" ? member.teams : [];
  return {
    reader: {
      person: member.userId,
      groups: [...teams.map(({ id }) => teamGroup(id)), companyGroup],
    },
    teamNames: new Map(teams.map(({ id, name }) => [id, name])),
  };
};

/**
 * `personId` as a reader of skills, as far as `reach` goes (`Reach`): the
 * person, with their teams as core counts them now and the company; or,
 * at the company's reach, the person and the company alone, so no team's
 * skill is ever read. The person is named either way, for their own
 * store, which is addressed only at the person's reach. Refused once they
 * have no current membership.
 */
export const skillReaderOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  reach: SkillsReach
): Promise<PersonReader> => {
  const { reader } = await skillReaderWithTeamsOf(env, personId, reach);
  return reader;
};

/** The current versions of `sources`, whole, a batch at a time, in order. */
const readEachCurrent = async (
  store: Brain,
  reader: Reader,
  sources: readonly SourceId[]
) => {
  const read: Awaited<ReturnType<Brain["readCurrent"]>> = [];
  for (let at = 0; at < sources.length; at += currentReadMax) {
    // oxlint-disable-next-line no-await-in-loop -- a few batches, in order
    const batch = await store.readCurrent({
      sources: sources.slice(at, at + currentReadMax),
      reader,
    });
    read.push(...batch);
  }
  return read;
};

/** The company's or teams' readable skills, newest first. */
const sharedSkillVersions = async (
  store: Brain,
  reader: Reader,
  prefix: string
) => {
  const listed: { source: SourceId; version: number }[] = [];
  let after: { addedAt: Date; source: SourceId } | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, in order
    const page = await store.listSources({
      reader,
      prefixes: [prefix],
      after,
      limit: listPageMax,
    });
    listed.push(...page.sources);
    const last = page.sources.at(-1);
    after =
      page.more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : undefined;
  } while (after !== undefined && listed.length < sharedSkillsMax);
  return listed.slice(0, sharedSkillsMax);
};

/**
 * Grasp's skills by exact key in release order, or the company's or teams'
 * by prefix. Check access and version before using any cached card. The
 * keys name no person, so only the shared store may use this cache.
 */
const sharedSkillsAs = async (
  store: Brain,
  reader: Reader,
  requested: string | readonly SourceId[]
): Promise<SkillListed[]> => {
  const byName = typeof requested !== "string";
  const listed = byName
    ? await checkedInParts(
        requested,
        async (sources) => await store.currentVersionRefs({ sources, reader })
      )
    : await sharedSkillVersions(store, reader, requested);
  // Hold this response's hits even if keeping a miss empties the cache.
  // Grasp's order is fixed, so a newer version read on a miss still
  // belongs in that slot. A newer company or team skill has moved.
  const slot = (source: SourceId, version: number) =>
    byName ? source : cardKeyOf(source, version);
  const known = new Map<string, SkillListed[]>();
  const missing: SourceId[] = [];
  for (const { source, version } of listed) {
    const card = cards.get(cardKeyOf(source, version));
    if (card === undefined) {
      missing.push(source);
    } else {
      known.set(slot(source, version), listedOf(source, version, card));
    }
  }
  const read = await readEachCurrent(store, reader, missing);
  for (const { source, version, text } of read) {
    const card = declaredCard(source, text);
    keepCard(source, version, card);
    known.set(slot(source, version), listedOf(source, version, card));
  }
  return listed.flatMap(
    ({ source, version }) => known.get(slot(source, version)) ?? []
  );
};

/**
 * `reader`'s own skills, from their own store, at their current versions,
 * with their cards, newest first, every page of them: read whole each
 * time, never from the cards kept, whose keys name no person.
 */
const ownSkillsAs = async (
  env: BrainEnv,
  reader: PersonReader
): Promise<SkillListed[]> => {
  const store = ownBrain(env, reader.person);
  const listed: SourceId[] = [];
  let after: { addedAt: Date; source: SourceId } | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, in order
    const page = await store.listSources({
      reader,
      prefixes: [ownSkillPrefix],
      after,
      limit: listPageMax,
    });
    listed.push(...page.sources.map(({ source }) => source));
    const last = page.sources.at(-1);
    after =
      page.more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : undefined;
  } while (after !== undefined);
  const read = await readEachCurrent(store, reader, listed);
  return read.flatMap(({ source, version, text }) =>
    listedOf(source, version, declaredCard(source, text))
  );
};

/**
 * Every skill `personId` may read, as far as `reach` goes (`SkillsReach`),
 * at its current version, with its description and what it needs: Grasp's
 * by the names in `shipped` (this release's), read by name, so however
 * long ago they were installed; the company's, and, beyond the company's
 * reach, their teams' (as the store filters them by the teams core counts
 * them in now), each listed on its own, newest first, at most
 * `sharedSkillsMax`; and, at the person's reach alone, their own, from
 * their own store, which is otherwise never addressed (only where what
 * the skills shape reaches the person alone: their own chat, their own
 * page). Those that declare their own name only. Every one, whatever
 * else has its name: which of one name takes the place of another, and
 * whose needs are met, is brain-skills.ts's to decide. Refused with
 * `permission.person_inactive` once they are no longer a member.
 */
export const listSkillsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  shipped: ReadonlySet<string>,
  {
    reach,
    member,
  }: {
    reach: SkillsReach;
    /**
     * `personId` as a member, read a moment ago for the same turn's setup
     * (chat-turn.ts `memberTakingTurn`): taken in place of reading them again.
     */
    member?: Member;
  }
): Promise<SkillListed[]> => {
  const { reader, teamNames } = await skillReaderWithTeamsOf(
    env,
    personId,
    reach,
    member
  );
  const graspSources = [...shipped].flatMap((name) => {
    const skill = skillSchema.safeParse({ scope: "grasp", name });
    return skill.success ? [skillKeyOf(skill.data)] : [];
  });
  // Open the shared store before starting any reads. If that throws while
  // building the array, allInOrder never sees the reads already started.
  const store = brain(env);
  // Four reads of their own, none reading another's, so all at once, and
  // refused as one after the other would be. Their own part may go
  // missing when their store fails, never the shared part (`ownOr`).
  const [company, listedTeams, grasp, own] = await allInOrder([
    reach === "grasp"
      ? []
      : sharedSkillsAs(store, reader, `${skillsKind}:company:`),
    reach === "teams" || reach === "person"
      ? sharedSkillsAs(store, reader, teamSkillPrefix)
      : [],
    sharedSkillsAs(store, reader, graspSources),
    reach === "person"
      ? ownOr(async () => await ownSkillsAs(env, reader), [])
      : [],
  ]);
  // Each named as the reader's team: only theirs are listed.
  const teams = listedTeams.map((skill) =>
    skill.scope === "team"
      ? { ...skill, teamName: teamNames.get(skill.team) ?? skill.team }
      : skill
  );
  return [...grasp, ...company, ...teams, ...own];
};

/**
 * Read the member's preview texts in batches, under fresh membership.
 * Only pair a listing with its exact version, still current and readable.
 */
export const readListedSkillsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  listed: readonly SkillAt[]
): Promise<(string | null)[]> => {
  if (listed.length === 0) {
    return [];
  }
  const reader = await skillReaderOf(env, personId, "person");
  const pins = skillErrors.parse(
    "skills.invalid",
    z.array(skillAtSchema),
    listed
  );
  const shared: SourceId[] = [];
  const own: SourceId[] = [];
  for (const skill of pins) {
    const sources = skill.scope === "person" ? own : shared;
    sources.push(skillKeyOf(skill));
  }
  const sharedTexts = await readEachCurrent(brain(env), reader, shared);
  const ownTexts =
    own.length === 0
      ? []
      : await ownOr(
          async () =>
            await readEachCurrent(ownBrain(env, personId), reader, own),
          []
        );
  const texts = new Map<string, string>();
  for (const { source, version, text } of [...sharedTexts, ...ownTexts]) {
    texts.set(cardKeyOf(source, version), text);
  }
  return pins.map(
    (skill) => texts.get(cardKeyOf(skillKeyOf(skill), skill.version)) ?? null
  );
};

/** The store `skill` is in for `reader`: their own for their own skills. */
const skillStoreOf = (
  env: BrainEnv,
  reader: PersonReader,
  { scope }: Skill
): Brain => (scope === "person" ? ownBrain(env, reader.person) : brain(env));

/**
 * `skill` at its version, whole, for `personId`, as far as `reach` goes,
 * current or history while they may read its current version (as
 * `readSourceVersionAs`): `null` when there is none, alike. A `person`
 * skill is only ever theirs, and only at the person's reach: their own
 * store is the only one asked, so another person's answers as one that
 * doesn't exist. A team's skill only for its members, beyond the
 * company's reach. Refused with `skills.invalid` for something that isn't
 * a skill at a version, and `permission.person_inactive` once they are no
 * longer a member, whatever is asked.
 */
export const readSkillAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: SkillAt,
  { reach }: { reach: SkillsReach }
): Promise<SkillVersion | null> => {
  const { version, ...skill } = skillErrors.parse(
    "skills.invalid",
    skillAtSchema,
    wanted
  );
  const reader = await skillReaderOf(env, personId, reach);
  if (reach === "grasp" && skill.scope !== "grasp") {
    return null;
  }
  if (skill.scope === "person" && reach !== "person") {
    // Their own store is never addressed short of the person's reach.
    return null;
  }
  const read = await skillStoreOf(env, reader, skill).readVersion({
    source: skillKeyOf(skill),
    version,
    reader,
  });
  return read === null ? null : { ...skill, version, text: read.text };
};

/**
 * `skill` at its current version, whole, for `personId`, as `readSkillAs`
 * reads it at the person's reach: `null` when there is none they may read.
 */
export const readCurrentSkillAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: Skill
): Promise<SkillVersion | null> => {
  const skill = skillErrors.parse("skills.invalid", skillSchema, wanted);
  const reader = await skillReaderOf(env, personId, "person");
  const [current] = await skillStoreOf(env, reader, skill).readCurrent({
    sources: [skillKeyOf(skill)],
    reader,
  });
  return current === undefined
    ? null
    : { ...skill, version: current.version, text: current.text };
};
