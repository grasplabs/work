import {
  currentReadMax,
  instructionsTextSchema,
} from "@grasp-os/brain/contract";
import type {
  Access,
  Brain,
  IndexedSkill,
  PersonReader,
  Reader,
  SkillListRequest,
  SkillSelectionRequest,
  SourceId,
} from "@grasp-os/brain/contract";
import {
  homeMetaFrom,
  homeSkillMetaOf,
  skillLookupOf,
  skillNeedsFrom,
  skillNeedsOf,
} from "@grasp-os/brain/skill-needs";
import type { HeldCapabilities } from "@grasp-os/brain/skill-needs";
import { skillCardOf, skillNameSchema } from "@grasp-os/brain/skills";
import { skillProviderSchema } from "@grasp-os/shared/connect";
import { permissionActionSchema } from "@grasp-os/shared/permissions";
import { skillErrors } from "@grasp-os/shared/skills";
import { z } from "zod";

import type { Member } from "../auth/identity.ts";
import { allInOrder } from "../in-order.ts";
import { shippedSkills } from "../shipped-skills.ts";
import { ownSkillPrefix } from "./access.ts";
import { companyGroup, readerMemberOf } from "./readers.ts";
import type { ReaderEnv, SkillsReach } from "./readers.ts";
import type { Recall } from "./recall-contract.ts";
import { meaningOf } from "./recall.ts";
import {
  shippedSkillsPrefix,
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
import { teamGroup, whileNotRestoring } from "./validation.ts";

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
  // Its card names it, and what it says it needs, looks things up with, and
  // of itself for Home, is the format's (skill-needs.ts): a declaration that
  // can't be read is refused here, never read later as needing nothing.
  const needs = skillNeedsOf(checkedText);
  const home = homeSkillMetaOf(checkedText);
  if (
    skillCardOf(checkedText)?.name !== name ||
    needs === null ||
    home === null ||
    skillLookupOf(checkedText) === null ||
    !needs.connections.every(
      (id) => skillProviderSchema.safeParse(id).success
    ) ||
    ![...needs.tools, ...home.readTools, ...home.writeTools].every(
      (tool) => permissionActionSchema.safeParse(tool).success
    )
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
 * Grasp's own skills only: the release's install (brain/skill-selection.ts) is its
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

const cardKeyOf = (source: SourceId, version: number): string =>
  `${source}\u0000${version}`;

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
  const member = await readerMemberOf(env, personId, read);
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

/** Whether `reach` includes the person's own skills, from their own store. */
const reachesOwn = (reach: SkillsReach): boolean => reach === "person";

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

const listedSkills = (
  cards: (IndexedSkill & { score?: number })[],
  teamNames: ReadonlyMap<string, string>
): SkillListed[] => {
  const listed: SkillListed[] = [];
  for (const card of cards) {
    const skill = skillOfKey(card.source);
    const needs = skillNeedsFrom(
      card.requirements === null ? undefined : JSON.parse(card.requirements)
    );
    const home = homeMetaFrom(
      card.home === null ? undefined : JSON.parse(card.home)
    );
    if (skill?.name === card.title && needs && home) {
      listed.push({
        ...skill,
        version: card.version,
        description: card.summary,
        needs,
        home,
        ...(skill.scope === "team"
          ? { teamName: teamNames.get(skill.team) ?? skill.team }
          : {}),
        ...(card.score === undefined ? {} : { score: card.score }),
      });
    }
  }
  return listed;
};

const indexedSkills = async (
  store: Brain,
  reader: PersonReader,
  prefixes: string[]
): Promise<IndexedSkill[]> => {
  const listed: IndexedSkill[] = [];
  let after: SkillListRequest["after"];
  do {
    // oxlint-disable-next-line no-await-in-loop -- keyset pages for a full listing
    const page = await store.listSkillCards({ reader, prefixes, after });
    listed.push(...page.skills);
    const last = page.skills.at(-1);
    after =
      page.more && last
        ? { addedAt: last.updatedAt, source: last.source }
        : undefined;
  } while (after !== undefined);
  return listed;
};

/**
 * Every skill `personId` may read, as far as `reach` goes (`SkillsReach`),
 * at its current version, with its description and what it needs: Grasp's
 * in this release’s order, however long ago they were installed; the company's, and, beyond the company's
 * reach, their teams' (as the store filters them by the teams core counts
 * them in now), newest first; and, at the person's reach alone, from
 * their own store, which is otherwise never addressed (only where what
 * the skills shape reaches the person alone: their own chat, their own
 * page). A full listing keeps every scope for brain/skill-selection.ts to filter.
 * A task search instead asks each store for its best eligible matches,
 * resolving overrides before the limit applies. Refused with
 * `permission.person_inactive` once they are no longer a member.
 */
export const listSkillsAs = async (
  env: BrainEnv & ReaderEnv & Pick<Env, "MODEL_FILES" | "EMBEDDER">,
  personId: string,
  shipped: ReadonlySet<string>,
  {
    reach,
    member,
    search,
  }: {
    reach: SkillsReach;
    /**
     * `personId` as a member, read a moment ago for the same turn's setup
     * (chat-turn.ts `memberTakingTurn`): taken in place of reading them again.
     */
    member?: Member;
    search?: {
      task: string;
      /** The task's vector, where another search asks for it too (`meaningOf`). */
      meaning?: Recall["meaning"];
      held: () => Promise<HeldCapabilities>;
    };
  }
): Promise<SkillListed[]> => {
  const { reader, teamNames } = await skillReaderWithTeamsOf(
    env,
    personId,
    reach,
    member
  );
  const store = brain(env);
  const prefixes = [
    ...(reach === "teams" || reach === "person" ? [teamSkillPrefix] : []),
    ...(reach === "grasp" ? [] : [`${skillsKind}:company:`]),
    ...(shipped.size === 0 ? [] : [shippedSkillsPrefix]),
  ];
  if (search) {
    const { task } = search;
    const [{ meaning }, held] = await Promise.all([
      search.meaning ?? meaningOf(env, task),
      search.held(),
    ]);
    const request: SkillSelectionRequest = {
      reader,
      task,
      meaning,
      prefixes,
      shipped: [...shipped],
      overrides: [],
      held: held.map(({ provider, tools }) => ({
        provider,
        tools: [...tools],
      })),
    };
    // A personal override can suppress a better-scoring shared match even
    // when it scores zero. Exclude its name before taking the shared five.
    const empty = { skills: [], overrides: [] };
    const own = reachesOwn(reach)
      ? await ownOr(
          async () =>
            await ownBrain(env, reader.person).selectSkillCards({
              ...request,
              prefixes: [ownSkillPrefix],
            }),
          empty
        )
      : empty;
    const shared =
      prefixes.length === 0
        ? empty
        : await store.selectSkillCards({
            ...request,
            overrides: own.overrides,
          });
    return listedSkills([...shared.skills, ...own.skills], teamNames);
  }
  const [shared, personal] = await allInOrder([
    prefixes.length === 0 ? [] : indexedSkills(store, reader, prefixes),
    reachesOwn(reach)
      ? ownOr(
          async () =>
            await indexedSkills(ownBrain(env, reader.person), reader, [
              ownSkillPrefix,
            ]),
          []
        )
      : [],
  ]);
  const cards = listedSkills(shared, teamNames);
  const company = cards.filter(({ scope }) => scope === "company");
  const teams = cards.filter(({ scope }) => scope === "team");
  const grasp = cards.filter(({ scope }) => scope === "grasp");
  const own = listedSkills(personal, teamNames);
  const byName = new Map(grasp.map((skill) => [skill.name, skill]));
  const release = [...shipped].flatMap((name) => byName.get(name) ?? []);
  return [...release, ...company, ...teams, ...own];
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
  if (skill.scope === "person" && !reachesOwn(reach)) {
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
