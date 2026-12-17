import {
  entitiesCursorSchema,
  memoriesCursorSchema,
  refusalPrefix,
  restoringNow,
  staleWriter,
} from "@grasp-os/brain-next/contract";
import type {
  Brain,
  EntityId,
  EntityKind,
  ErasedMemory,
  Memory,
  MemoryId,
  Reader,
  SourceId,
} from "@grasp-os/brain-next/contract";
import { brainCatalog, isBrainRead } from "@grasp-os/runtime/brain";
import type { BrainRead } from "@grasp-os/runtime/brain";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { functionErrors } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { z } from "zod";

import type { PinnedMemory } from "./access.ts";
import { erasedAs } from "./memories.ts";
import { readerOf } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import { sourceRefOf, versionRefOf } from "./source-keys.ts";
import type { SourceVersionRef } from "./source-keys.ts";
import { brain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

// Entities for code (GRA-1837, threat model on the issue): the entities
// an App's action or a workflow's step reads, and their cards. All of it
// in the shared store, read as the company alone (`company`): code never
// reads a person's own store or a team's. Whether code may read at all
// (its grant) is its caller's to decide first (brain-recall.ts).

/**
 * `error` as core gives it: an erased store's or key's as
 * `brain.source_erased` (`erasedAs`); a refusal of the Brain's rules
 * (an id it doesn't name, a cursor it didn't give) as
 * `brain.request_invalid`, the same whatever the rule, so
 * an id the reader may not read is refused as one nobody holds. A store
 * restoring an export, or any other error, as it is: not the caller's to
 * mend.
 */
export const refusedAs = (error: unknown): unknown => {
  if (error instanceof Error && error.message === staleWriter) {
    return functionErrors.create("permission.brain_write_erased");
  }
  const erased = erasedAs(error);
  if (erased !== error) {
    return erased;
  }
  return error instanceof Error &&
    error.message.startsWith(refusalPrefix) &&
    error.message !== restoringNow
    ? brainSourceErrors.create("brain.request_invalid")
    : error;
};

/**
 * Where a page ended, as code holds it: the store's cursor as JSON, in
 * base64, which code passes back untouched and the store checks again.
 */
const cursorTextOf = (cursor: object | undefined): string | null =>
  cursor === undefined ? null : btoa(JSON.stringify(cursor));

/** The moments a store's cursor holds, which JSON wrote as text. */
const cursorMoments = ["at", "learned", "learnedAt"] as const;

/**
 * A cursor `cursorTextOf` wrote, read back as `schema` (the store's own,
 * which the store checks again): refused as `brain.request_invalid` when
 * it isn't one.
 */
const cursorOfText = <T>(schema: z.ZodType<T>, text: string): T => {
  let read: unknown;
  try {
    read = JSON.parse(atob(text));
  } catch {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  if (typeof read !== "object" || read === null || Array.isArray(read)) {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  const cursor: Record<string, unknown> = { ...read };
  for (const moment of cursorMoments) {
    const value = cursor[moment];
    if (typeof value === "string") {
      cursor[moment] = new Date(value);
    }
  }
  return checked(schema, cursor);
};

/**
 * An App's users, as the Brain's group (GRA-1883): what App `appId`'s
 * code remembers is read by it (`rememberForAppAs`). Core puts it in a
 * reader only for that App's own code, and only once core admitted the
 * person the call acts for to the App now (brain-app-writes.ts): who is
 * in it is decided as each call reads, never stored, so someone taken
 * off the App reads none of it, history included, from their next call
 * on. Apart from `appGroup` (`app:<id>`), the App's builders' group for
 * its instruction file: neither ever reads the other's.
 */
export const appUsersGroup = (appId: AppId): string =>
  `app-users:${checked(appIdSchema, appId)}`;

/**
 * Code's reader at `reach` (`CodeReach`), for the member `personId`, and
 * with `appUsers` that App's users' group too (`appUsersGroup`): given
 * only for that App's own code, by a caller that admitted the person to
 * it now.
 */
export const codeReaderOf = async (
  env: ReaderEnv,
  personId: string,
  reach: CodeReach,
  appUsers: AppId | undefined
): Promise<Reader> => {
  // A card or name can rest on a synced file. Exclude the same place
  // groups as SDK recall, before the store finds or matches an entity.
  const reader = await readerOf(env, personId, reach, [], "sdk");
  return appUsers === undefined
    ? reader
    : { ...reader, groups: [...reader.groups, appUsersGroup(appUsers)] };
};

/**
 * Whom code reads entities as, from the shared store alone, never anyone's
 * own: the company alone (`company`), as an App, a workflow and a chat's
 * code anywhere but its person's own chat do; or its person's teams and
 * the company, as no person (`teams`), as a chat's code does in their own
 * chat alone, in Grasp or their direct message on a chat app
 * (agent-brain.ts), the reach its recall reads at there. Set by core,
 * never by the code.
 */
export type CodeReach = Extract<Reach, "teams" | "company">;

/** A memory on a card, its source as core names it. */
export interface CardMemory extends Omit<Memory, "source"> {
  source: SourceVersionRef | null;
}

/** An entity as code reads it. */
export interface CodeEntity {
  id: EntityId;
  kind: EntityKind;
  name: string | null;
}

/**
 * Everything what code is handed rests on (contract `restsOn`,
 * `restsOnMemories`), core's to keep with the run or the chat and never
 * code's to see: each version of a source, and each memory, with what it
 * rests on (`PinnedMemory`), of the shared store; and which of those
 * memories it hands over itself (`handed`), as a card's facts, relations
 * and notes. What a person's erasure takes (her word, her card: GRA-1982)
 * is told by those memories' records, never by the versions, which stay.
 */
export interface CodeRestsOn {
  versions: SourceVersionRef[];
  memories: PinnedMemory[];
  handed: MemoryId[];
}

/**
 * What `answer` of the shared store rests on, as core names it, with the
 * ids of the memories it hands over (`handed`). A version of a kind no
 * producer has fails the read (`sourceRefOf`): what can't be pinned is
 * never handed over.
 */
const codeRestsOnOf = (
  answer: {
    restsOn: readonly { source: SourceId; version: number }[];
    restsOnMemories: readonly ErasedMemory[];
  },
  handed: readonly Memory[] = []
): CodeRestsOn => ({
  versions: answer.restsOn.map(({ source, version }) => ({
    source: sourceRefOf(source),
    version,
  })),
  memories: answer.restsOnMemories.map(({ memory, source, ...basis }) => ({
    store: "shared",
    memory,
    basis: { ...basis, source: source === null ? null : sourceRefOf(source) },
  })),
  handed: handed.map(({ id }) => id),
});

/**
 * A page of an entity's card as code reads it: the shared store's,
 * memories cited as core names sources, with everything what it says
 * rests on (`restsOn`): core's to keep, never code's to see.
 */
export interface CodeCard {
  entity: CodeEntity;
  attributes: {
    attribute: string;
    memories: CardMemory[];
    contested: boolean;
  }[];
  relations: {
    attribute: string | null;
    side: "about" | "object";
    other: CodeEntity;
    memory: CardMemory;
  }[];
  notes: CardMemory[];
  next: string | null;
  restsOn: CodeRestsOn;
}

/** `memory` with its source as core names it. */
const cardMemoryOf = ({ source, ...memory }: Memory): CardMemory => ({
  ...memory,
  source: versionRefOf(source),
});

/**
 * A page of entity `entity`'s card as `reach` may read it (`CodeReach`),
 * and with `appUsers` what that App's code remembered (`codeReaderOf`),
 * for the member `personId`, from the shared store alone, as now or as of
 * `asOf`, after `after` (a page's `next`): null alike when they may see no
 * such entity and when nobody holds one. Refused once `personId` is no
 * longer a member, and as `brain.request_invalid` for a request or cursor
 * that isn't one.
 */
export const codeCardAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  reach: CodeReach,
  request: unknown,
  appUsers?: AppId
): Promise<CodeCard | null> => {
  const { entity, asOf, after } = checked(
    brainCatalog["entities.get"].input,
    request
  );
  const reader = await codeReaderOf(env, personId, reach, appUsers);
  let card: Awaited<ReturnType<Brain["readCard"]>>;
  try {
    card = await brain(env).readCard({
      entity,
      reader,
      ...(asOf === undefined ? {} : { asOf: new Date(asOf) }),
      ...(after === undefined
        ? {}
        : { after: cursorOfText(memoriesCursorSchema, after) }),
    });
  } catch (error) {
    throw refusedAs(error);
  }
  if (card === null) {
    return null;
  }
  return {
    entity: card.entity,
    attributes: card.attributes.map(({ memories, ...attribute }) => ({
      ...attribute,
      memories: memories.map((memory) => cardMemoryOf(memory)),
    })),
    relations: card.relations.map(({ memory, ...relation }) => ({
      ...relation,
      memory: cardMemoryOf(memory),
    })),
    notes: card.notes.map((memory) => cardMemoryOf(memory)),
    next: cursorTextOf(card.next),
    restsOn: codeRestsOnOf(card, [
      ...card.attributes.flatMap(({ memories }) => memories),
      ...card.relations.map(({ memory }) => memory),
      ...card.notes,
    ]),
  };
};

/** A page of entities as code reads it, with everything it rests on (`restsOn`, core's alone). */
interface CodeEntities {
  entities: CodeEntity[];
  next: string | null;
  restsOn: CodeRestsOn;
}

/**
 * A page of the entities `reach` may see (`CodeReach`), and with
 * `appUsers` what that App's code remembered (`codeReaderOf`), that match
 * `request`'s kind, name (whole, folded) or exact identifier, for the
 * member `personId`, from the shared store alone, after `after` (a page's
 * `next`), in the order of the first memory the reader may read that
 * mentions each. Refused once `personId` is no longer a member, and as
 * `brain.request_invalid` for a request or cursor that isn't one.
 */
export const codeEntitiesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  reach: CodeReach,
  request: unknown,
  appUsers?: AppId
): Promise<CodeEntities> => {
  const { after, ...asked } = checked(
    brainCatalog["entities.find"].input,
    request
  );
  const reader = await codeReaderOf(env, personId, reach, appUsers);
  let page: Awaited<ReturnType<Brain["findEntities"]>>;
  try {
    page = await brain(env).findEntities({
      reader,
      ...asked,
      ...(after === undefined
        ? {}
        : { after: cursorOfText(entitiesCursorSchema, after) }),
    });
  } catch (error) {
    throw refusedAs(error);
  }
  return {
    entities: page.entities,
    next: cursorTextOf(page.next),
    restsOn: codeRestsOnOf(page),
  };
};

/** What code asks of the Brain's entities: `ctx.brain.entities.<name>`. */
export type CodeEntitiesOperation = Extract<BrainRead, `entities.${string}`>;

/**
 * Whether `input` is a request code may make of `operation`, as the
 * functions above take it: for core to refuse it before anything else
 * is looked at, as a recall's (`codeRecallOf`).
 */
export const isCodeEntitiesRequest = (
  operation: CodeEntitiesOperation,
  input: unknown
): boolean =>
  isBrainRead(operation) &&
  operation.startsWith("entities.") &&
  brainCatalog[operation].input.safeParse(input).success;
