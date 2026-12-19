import {
  changeReused,
  entityIdSchema,
  memoryIdSchema,
  memoryTypes,
  writtenCursorSchema,
} from "@grasp-os/brain/contract";
import type {
  Access,
  Brain,
  Entity,
  EntityId,
  EntityKind,
  Memory,
  MemoryId,
  MemoryType,
  PersonReader,
  RetiredMemory,
  WrittenCursor,
} from "@grasp-os/brain/contract";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { z } from "zod";

import { memberOf } from "../auth/identity.ts";
import { landed } from "../brain-audited.ts";
import { largeEnoughAudiences } from "../brain-share-audiences.ts";
import { erasedAs, keptMemory, placedMemory } from "./memories.ts";
import { storedMemories } from "./memory-listing.ts";
import type { StoredMemory } from "./memory-listing.ts";
import { companyGroup, personReaderOf, teamGroup } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { brain, ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema, teamPrefix } from "./validation.ts";

// Sharing a memory (GRA-1815, threat model on the issue): a person
// widens one of their own memories on purpose, as a new memory in the
// shared store, in their own word, for a team they are in or the
// company. Their own stays as it is, theirs alone: nothing only one
// person may read leaves their own store but the text they confirmed.
// Only the person, on their own session, shares (brain-memories-rpc.ts):
// no agent, App or workflow reaches this.

/** The types a person may share: what is true, never how Grasp acts for them. */
const shareableTypes: ReadonlySet<MemoryType> = new Set(["fact", "decision"]);

/**
 * The attributes a person never shares, whatever its type: how Grasp acts
 * for them (contract.ts `isPersonsOwnWordOnly`), which would steer
 * colleagues' agents.
 */
const personalAttributes: ReadonlySet<string> = new Set([
  "instruction",
  "preference",
]);

/** A moment as the page shows it and sends it back: ISO 8601, or null for none. */
const shownMoment = z.iso.datetime().nullable();

const shareSchema = z.strictObject({
  memory: z.strictObject({ entity: entityIdSchema, memory: memoryIdSchema }),
  shown: z.strictObject({
    about: z.string(),
    attribute: z.string().nullable(),
    type: z.enum(memoryTypes),
    value: z.string().nullable(),
    statement: z.string(),
    validFrom: shownMoment,
    validUntil: shownMoment,
  }),
  audience: z.union([z.literal("company"), z.strictObject({ team: idSchema })]),
  // Minted once by the page when the person opens the share.
  change: z.uuid(),
});

/** A share, as `publishAs` takes it. */
export type Share = z.input<typeof shareSchema>;

/**
 * What `publishAs` shared: the new memory and its entity, in the shared
 * store, and the change and stored time that made it (one audit event per
 * share, however often it is repeated).
 */
export interface Shared {
  memory: MemoryId;
  entity: EntityId;
  once: { change: string; at: Date };
}

/**
 * Whether `memory`, about an entity of kind `kind`, is of a kind a person
 * may share: a fact or decision naming no second entity, never how Grasp
 * acts for them, and never about a person (a colleague, a contact, or
 * themselves): what may be said of a person to others is the owner's to
 * decide first, so none is shared for now.
 */
const isShareable = (
  { object, type, attribute }: Memory,
  kind: EntityKind
): boolean =>
  kind !== "person" &&
  object === null &&
  shareableTypes.has(type) &&
  (attribute === null || !personalAttributes.has(attribute));

/** `at` as the page shows a moment (`shownMoment`). */
const momentShown = (at: Date | null): string | null =>
  at === null ? null : at.toISOString();

/**
 * Memory `ref` of `reader`'s own store, what a share of it copies: the
 * memory, its entity's kind and its entity's own earliest name, read now.
 * Null alike when there is none current, when it isn't of a kind shared
 * (`isShareable`), when its entity has no name of its own (none at all, or
 * only one borrowed from the shared entity it stands for: `liveNamed`),
 * and when its name, value, statement or dates aren't exactly what
 * `shown` says.
 */
const toShare = async (
  env: BrainEnv,
  reader: PersonReader,
  ref: { entity: EntityId; memory: MemoryId },
  shown: z.infer<typeof shareSchema>["shown"]
): Promise<{ read: Memory; kind: EntityKind; name: string } | null> => {
  const own = ownBrain(env, reader.person);
  let read: Memory | undefined;
  let entity: Entity | null;
  try {
    [read, entity] = await Promise.all([
      keptMemory(own, reader, ref.entity, ref.memory, { history: false }),
      own.readEntity({ entity: ref.entity, reader }),
    ]);
  } catch (error) {
    throw erasedAs(error);
  }
  // Named only by its own names: one that takes its name from a shared
  // entity it stands for (a correction made it, `liveNamed`) would carry
  // a name others said, read by whoever may read it there, to readers who
  // may not: never shared, as one with no name isn't.
  const name = entity?.name ?? null;
  if (
    read === undefined ||
    entity === null ||
    name === null ||
    !isShareable(read, entity.kind)
  ) {
    return null;
  }
  // Every field the copy carries, each as the page showed it: what it is
  // about, its attribute and type, its value, statement and dates.
  const asShown =
    name === shown.about &&
    read.attribute === shown.attribute &&
    read.type === shown.type &&
    read.value === shown.value &&
    read.statement === shown.statement &&
    momentShown(read.validFrom) === shown.validFrom &&
    momentShown(read.validUntil) === shown.validUntil;
  return asShown ? { read, kind: entity.kind, name } : null;
};

/**
 * Whom the member `personId` may share a memory with (`publishAs`): the
 * company, when it has at least `shareAudienceMembersMin` members, and
 * the teams they are in now with as many, by name. Refused once they are
 * no longer a member.
 */
export const shareAudiencesAs = async (
  env: ReaderEnv,
  personId: string
): Promise<{ company: boolean; teams: { id: string; name: string }[] }> => {
  const member = await memberOf(env, checked(idSchema, personId));
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const large = await largeEnoughAudiences(
    env.DB,
    member.teams.map(({ id }) => id)
  );
  return {
    company: large.company,
    teams: member.teams
      .filter(({ id }) => large.teams.has(id))
      .map(({ id, name }) => ({ id, name })),
  };
};

/**
 * The member `personId` shares a memory of their own store with a team
 * they are in now, or the company: a new memory in the shared store, in
 * their own word (speaker and writer them), readable by that group, with
 * its own history. Their own memory keeps its readers and its history.
 *
 * Only a current fact or decision about a named entity that isn't a
 * person, naming no second entity (`isShareable`), and only while it says
 * exactly what `shown` says they were shown: what it is about (the name
 * the page shows for its entity, `liveNamed`), its value, its statement
 * and the dates it is true. What is shared is those and the entity's
 * kind, its attribute and type, so a time-bound fact ends for its readers
 * when it ends for them: never the quote it rests on (their chat's words,
 * a mail's), its source, the entity's other names or exact identifiers,
 * nor core's link to a shared entity. So its entity links only on that
 * one name, within the audience's own readers (the Brain's `coveredSql`).
 *
 * Null alike when there is no such memory of theirs (someone else's, a
 * shared one, one ended, erased or out of use), when it is of a kind
 * never shared, and when it no longer says what was shown. Refused with
 * `brain.audience_not_yours` for a team they aren't in, alike whether the
 * team exists; with `brain.share_reused` for a change shared before with
 * other content (another audience, say); with `brain.share_taken_back`
 * for a change whose share they took back since, or that a newer share of
 * theirs replaced. The same `change` again answers what it shared, while
 * the memory still says what was shown. Refused once they are no longer a
 * member.
 */
export const publishAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  share: Share | Readonly<Record<string, unknown>>
): Promise<Shared | null> => {
  const { memory, shown, audience, change } = checked(shareSchema, share);
  const reader = await personReaderOf(env, personId);
  const group =
    audience === "company" ? companyGroup : teamGroup(audience.team);
  // Their teams as core counts them now, and the company.
  if (!reader.groups.includes(group)) {
    throw brainMemoryErrors.create("brain.audience_not_yours");
  }
  const shared = await toShare(env, reader, memory, shown);
  if (shared === null) {
    return null;
  }
  // Each large enough that a reader can't tell who shared it
  // (`largeEnoughAudiences`): refused as a team they aren't in is.
  const large = await largeEnoughAudiences(
    env.DB,
    audience === "company" ? [] : [audience.team]
  );
  const largeEnough =
    audience === "company" ? large.company : large.teams.has(audience.team);
  if (!largeEnough) {
    throw brainMemoryErrors.create("brain.audience_not_yours");
  }
  const { read, kind, name } = shared;
  const { person } = reader;
  let added: Awaited<ReturnType<Brain["addMemories"]>>;
  try {
    added = await landed(
      async () =>
        await brain(env).addMemories({
          // One share of one person: another's key can't answer theirs.
          change: `publish:${person}:${change}`,
          access: { kind: "audience", group },
          entities: [{ key: "about", kind, names: [name] }],
          memories: [
            {
              about: "about",
              // Each optional field on its own: a value may stand without an
              // attribute, and is copied as it was shown.
              ...(read.attribute === null ? {} : { attribute: read.attribute }),
              ...(read.value === null ? {} : { value: read.value }),
              type: read.type,
              statement: read.statement,
              ...(read.validFrom === null ? {} : { validFrom: read.validFrom }),
              ...(read.validUntil === null
                ? {}
                : { validUntil: read.validUntil }),
              speaker: { kind: "internal", person },
              basis: { kind: "writer", writer: person },
            },
          ],
        })
    );
  } catch (error) {
    if (error instanceof Error && error.message === changeReused) {
      throw brainMemoryErrors.create("brain.share_reused");
    }
    throw erasedAs(error);
  }
  const [saved] = added.memories;
  const { about } = added.entities;
  if (saved === undefined || about === undefined) {
    throw new Error("The Brain kept no memory");
  }
  // A replay of a share taken back since answers the copy the change
  // made, which they retired: said so, never answered as shared. One
  // another share of theirs ended since (two at once, or a newer one) is
  // still theirs, and answered as shared: it was. On the entity it is on
  // now: a recount of links may have parted it from the one it was
  // linked to by its name (`placedMemory`).
  const store = brain(env);
  const [placed, readable] = await Promise.all([
    placedMemory(store, reader, about, saved),
    store.readableMemories({ memories: [saved], reader }),
  ]);
  if (
    placed === undefined ||
    !readable.some((found) => found.memory === saved)
  ) {
    throw brainMemoryErrors.create("brain.share_taken_back");
  }
  return {
    memory: saved,
    entity: placed.entity,
    once: { change: `publish:${person}:${change}`, at: placed.kept.learnedAt },
  };
};

/**
 * The member `personId` takes back a memory they shared (`publishAs`),
 * whoever may read it now, themselves included (they may have left the
 * team they shared it with): it is retired in the shared store by their
 * own lineage alone (the Brain's `retireWritten`), with every older copy
 * of theirs it ended, current for nobody from then on, and stays as
 * history for its readers: when and by which change, the same again for
 * one taken back before. Nothing of it is read. Null alike when there is
 * no such memory and when it isn't their own word. Refused once they are
 * no longer a member.
 */
export const unpublishAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: string
): Promise<RetiredMemory | null> => {
  const id = checked(memoryIdSchema, memory);
  const { person } = await personReaderOf(env, personId);
  try {
    return await landed(
      async () =>
        await brain(env).retireWritten({
          memory: id,
          writer: person,
          // One take-back of one memory of theirs: a retry is the same change.
          change: `unpublish:${person}:${id}`,
        })
    );
  } catch (error) {
    throw erasedAs(error);
  }
};

/** Whom a memory a person shared is read by: a team, by its id, the company, or neither. */
export type SharedAudience = { team: string } | "company" | null;

/**
 * A memory a person shared and hasn't taken back: its id, whom it is
 * shared with, when, and the memory as they read it now (`StoredMemory`),
 * or null when they may no longer read it (out of the team): then its id,
 * audience and time alone.
 */
export interface SharedMemory {
  id: MemoryId;
  audience: SharedAudience;
  sharedAt: Date;
  memory: StoredMemory | null;
}

/** A page of what a person shared, and where it goes on: null at the last. */
export interface SharedPage {
  memories: SharedMemory[];
  next: WrittenCursor | null;
}

/** The audience a share's `access` names (`publishAs`). */
const sharedAudienceOf = (access: Access | null): SharedAudience => {
  if (access?.kind !== "audience") {
    return null;
  }
  if (access.group === companyGroup) {
    return "company";
  }
  return access.group.startsWith(teamPrefix)
    ? { team: access.group.slice(teamPrefix.length) }
    : null;
};

/**
 * A page of what the member `personId` shared and hasn't taken back
 * (`publishAs`: their own word in the shared store), after `after`, by
 * when they shared it: each with whom it is shared with, and the memory
 * itself only while they may read it. Refused once they are no longer a
 * member.
 */
export const sharedAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  after?: unknown
): Promise<SharedPage> => {
  const cursor =
    after === undefined || after === null
      ? undefined
      : checked(writtenCursorSchema, after);
  const reader = await personReaderOf(env, personId);
  const store = brain(env);
  const page = await store.listWritten({
    writer: reader.person,
    reader,
    ...(cursor === undefined ? {} : { after: cursor }),
  });
  const readable = page.memories.flatMap(({ memory }) =>
    memory === null ? [] : [memory]
  );
  const stored = await storedMemories(store, "shared", reader, readable);
  const shown = new Map(stored.map((each) => [each.id, each]));
  return {
    memories: page.memories.map(({ id, access, learnedAt }) => ({
      id,
      audience: sharedAudienceOf(access),
      sharedAt: learnedAt,
      memory: shown.get(id) ?? null,
    })),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};
