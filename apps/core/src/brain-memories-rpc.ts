import { actorOf } from "@grasp-os/shared/audit";
import type {
  BrainContestedPage,
  BrainCorrected,
  BrainCorrection,
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoriesApi,
  BrainMemoryAttribute,
  BrainMemoryOutcome,
  BrainMemoryPage,
  BrainMemoryPageNext,
  BrainMemoryPlace,
  BrainMemoryShown,
  BrainRemembered,
  BrainRemembering,
  BrainShare,
  BrainShared,
  BrainSharedPage,
  BrainShareAudiences,
  BrainShelfEntity,
  BrainShelfPage,
  BrainStoreCursor,
  RepeatedRequest,
} from "@grasp-os/shared/brain-memories";

import {
  addFor,
  confirmFor,
  correctFor,
  forgetFor,
  publishFor,
  unpublishFor,
} from "./brain-memories.ts";
import type { MemoryCaller } from "./brain-memories.ts";
import {
  contestedAs,
  memoriesAs,
  ownEntityIdAs,
  repeatedChatRequestsAs,
  sharedAs,
  shareAudiencesAs,
  shelfAs,
} from "./brain-next.ts";
import type {
  ShelfEntity,
  StoredEntity,
  StoredMemory,
  StorePlace,
} from "./brain-next.ts";
import { workspace } from "./durable-objects.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A person's memories over `/rpc` (`session.brainMemories`): the chat's
// notice undoes one the agent saved for them (`forget`), and the Brain's
// Memories page (GRA-1746) lists the entities they may see as a shelf,
// what the Brain remembers about one, history included, and the facts
// sources disagree on, and takes their settling of one, correction, or
// memory of their own (`remember`), and their
// share of a memory of their own with a team or the company, the list of
// what they shared, and its take-back (GRA-1815): the one way a memory
// widens, the person's own act on what they were shown. Each call acts
// as the signed-in person, from what they may read alone (brain-next.ts,
// brain-memories.ts): what they may not read answers as what doesn't
// exist. Reads aren't audited per read, as the Sources page's aren't;
// every change is (brain-memories.ts).

/** The fields of the Brain's cursors that hold a moment. */
const momentFields = new Set(["at", "learned", "learnedAt"]);

/** A field of a store's cursor as the page holds it: a moment as ISO 8601. */
const fieldOut = (value: unknown): string | boolean | null => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === "string" || typeof value === "boolean" ? value : null;
};

/** A store's cursor as the page holds it (`fieldOut`). */
export const cursorOut = (cursor: object): BrainStoreCursor =>
  Object.fromEntries(
    Object.entries(cursor).map(([field, value]: [string, unknown]) => [
      field,
      fieldOut(value),
    ])
  );

/**
 * A cursor as the page sent it back, its moments as dates again, for the
 * Brain's own schema to check (brain-next.ts): anything else as it came,
 * refused there.
 */
export const cursorIn = (cursor: unknown): unknown =>
  typeof cursor === "object" && cursor !== null && !Array.isArray(cursor)
    ? Object.fromEntries(
        Object.entries(cursor).map(([field, value]: [string, unknown]) => [
          field,
          momentFields.has(field) && typeof value === "string"
            ? new Date(value)
            : value,
        ])
      )
    : cursor;

/**
 * Where a listing goes on, as the page sent it back, for brain-next.ts to
 * check: null and absent are its start.
 */
const placeIn = (
  next: BrainMemoryPageNext | null | undefined
): Record<string, unknown> => {
  if (next === undefined || next === null) {
    return {};
  }
  if (typeof next !== "object" || next.after === undefined) {
    return { from: next };
  }
  return { from: { ...next, after: cursorIn(next.after) } };
};

const placeOut = (
  place: StorePlace<object> | null
): BrainMemoryPageNext | null =>
  place === null
    ? null
    : {
        store: place.store,
        ...(place.after === undefined ? {} : { after: cursorOut(place.after) }),
      };

/** An attribute as the page names it: the Brain's own, which shared's list names (brain-next.ts holds them equal). */
const attributeOut = (attribute: string): BrainMemoryAttribute =>
  // SAFETY: the Brain files a memory only under an attribute of its own
  // list, and brain-next.ts holds shared's list equal to it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  attribute as BrainMemoryAttribute;

export const entityOut = ({
  store,
  id,
  kind,
  name,
  unreadable,
  borrowed,
  standsFor,
}: StoredEntity): BrainEntityListed => ({
  entity: { store, id },
  kind,
  name,
  unreadable,
  borrowed,
  ...(standsFor === undefined ? {} : { standsFor }),
});

const shelvedOut = ({
  you,
  count,
  more,
  preview,
  contested,
  ...entity
}: ShelfEntity): BrainShelfEntity => ({
  ...entityOut(entity),
  you,
  count,
  more,
  preview,
  contested,
});

export const memoryOut = (
  person: string,
  memory: StoredMemory
): BrainMemoryShown => ({
  store: memory.store,
  id: memory.id,
  about: memory.about,
  // The Brain's attributes, which the shared list names (brain-memories.ts).
  attribute: memory.attribute === null ? null : attributeOut(memory.attribute),
  object: memory.object,
  value: memory.value,
  type: memory.type,
  statement: memory.statement,
  quote: memory.quote,
  source: memory.source,
  yours: memory.writer === person,
  learnedAt: memory.learnedAt.toISOString(),
  endedAt: memory.endedAt?.toISOString() ?? null,
  confirmed:
    memory.confirmed === null
      ? null
      : {
          at: memory.confirmed.at.toISOString(),
          byYou: memory.confirmed.by === person,
        },
  contested: memory.contested,
  validFrom: memory.validFrom?.toISOString() ?? null,
  validUntil: memory.validUntil?.toISOString() ?? null,
});

export class BrainMemoriesRpc
  extends CoreRpcTarget
  implements BrainMemoriesApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  /** `act` as the signed-in person, a caller of brain-memories.ts. */
  async #asCaller<T>(act: (caller: MemoryCaller) => Promise<T>): Promise<T> {
    return await withPerson(
      this.#check,
      async (person) =>
        await act({ person: person.userId, actor: actorOf(person) })
    );
  }

  async forget(memory: string): Promise<BrainMemoryOutcome> {
    return await this.#asCaller(
      async (caller) => await forgetFor(this.#env, caller, memory)
    );
  }

  async shelf(
    search?: string | null,
    next?: BrainMemoryPageNext | null
  ): Promise<BrainShelfPage> {
    return await withPerson(this.#check, async (person) => {
      const page = await shelfAs(this.#env, person.userId, {
        // No search, null alike: the whole shelf.
        ...(search === undefined || search === null ? {} : { search }),
        ...placeIn(next),
      });
      return {
        entities: page.items.map(shelvedOut),
        next: placeOut(page.next),
      };
    });
  }

  async memories(
    entity: BrainEntityRef,
    next?: BrainStoreCursor | null
  ): Promise<BrainMemoryPage> {
    return await withPerson(this.#check, async (person) => {
      const page = await memoriesAs(this.#env, person.userId, {
        entity,
        ...(next === undefined || next === null
          ? {}
          : { after: cursorIn(next) }),
      });
      return {
        entity: page.entity === null ? null : entityOut(page.entity),
        memories: page.memories.map((each) => memoryOut(person.userId, each)),
        next: page.next === null ? null : cursorOut(page.next),
      };
    });
  }

  async contested(
    next?: BrainMemoryPageNext | null
  ): Promise<BrainContestedPage> {
    return await withPerson(this.#check, async (person) => {
      const page = await contestedAs(this.#env, person.userId, placeIn(next));
      return {
        facts: page.items.map(({ about, attribute, sides, more }) => ({
          about: entityOut(about),
          attribute: attributeOut(attribute),
          sides: sides.map((each) => memoryOut(person.userId, each)),
          more,
        })),
        next: placeOut(page.next),
      };
    });
  }

  async confirm(memory: BrainMemoryPlace): Promise<BrainMemoryOutcome> {
    return await this.#asCaller(
      async (caller) => await confirmFor(this.#env, caller, memory)
    );
  }

  async #request(action?: { kind: "explore" | "dismiss"; key: string }) {
    return await withPerson(this.#check, async ({ userId }) => {
      const requests = await repeatedChatRequestsAs(this.#env, userId);
      const candidates =
        action === undefined
          ? requests
          : requests.filter(({ key }) => key === action.key);
      if (candidates.length === 0) {
        return null;
      }
      return await workspace(
        this.#env,
        personalWorkspaceId(userId)
      ).repeatedRequest(userId, candidates, action?.kind);
    });
  }

  async repeatedRequest(): Promise<RepeatedRequest | null> {
    const found = await this.#request();
    return found?.request ?? null;
  }

  async exploreRequest(key: string): Promise<string | null> {
    const found = await this.#request({ kind: "explore", key });
    return found?.chatId ?? null;
  }

  async dismissRequest(key: string): Promise<void> {
    await this.#request({ kind: "dismiss", key });
  }

  async ownEntity(): Promise<string | null> {
    return await withPerson(
      this.#check,
      async (person) => await ownEntityIdAs(this.#env, person.userId)
    );
  }

  async correct(correction: BrainCorrection): Promise<BrainCorrected> {
    return await this.#asCaller(async (caller) => {
      const saved = await correctFor(this.#env, caller, correction);
      return saved === null
        ? null
        : { memory: saved.memory, entity: saved.entity };
    });
  }

  async remember(remembering: BrainRemembering): Promise<BrainRemembered> {
    return await this.#asCaller(async (caller) => {
      const saved = await addFor(this.#env, caller, remembering);
      return saved === null
        ? null
        : { memory: saved.memory, entity: saved.entity };
    });
  }

  async publish(share: BrainShare): Promise<BrainShared> {
    return await this.#asCaller(async (caller) => {
      const shared = await publishFor(this.#env, caller, share);
      return shared === null
        ? null
        : { memory: shared.memory, entity: shared.entity };
    });
  }

  async shareAudiences(): Promise<BrainShareAudiences> {
    return await withPerson(
      this.#check,
      async (person) => await shareAudiencesAs(this.#env, person.userId)
    );
  }

  async unpublish(memory: string): Promise<BrainMemoryOutcome> {
    return await this.#asCaller(
      async (caller) => await unpublishFor(this.#env, caller, memory)
    );
  }

  async shared(next?: BrainStoreCursor | null): Promise<BrainSharedPage> {
    return await withPerson(this.#check, async (person) => {
      const page = await sharedAs(
        this.#env,
        person.userId,
        next === undefined || next === null ? null : cursorIn(next)
      );
      return {
        memories: page.memories.map(({ id, audience, sharedAt, memory }) => ({
          id,
          audience,
          sharedAt: sharedAt.toISOString(),
          memory: memory === null ? null : memoryOut(person.userId, memory),
        })),
        next: page.next === null ? null : cursorOut(page.next),
      };
    });
  }
}
