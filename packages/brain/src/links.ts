import { entityIdSchema, memoryIdSchema } from "./contract.ts";
import type {
  Brain,
  EntityId,
  EntityNamesCursor,
  Identifier,
  MemoryId,
  ReadableMemory,
  Reader,
} from "./contract.ts";

/**
 * The names and identifiers of `entity` that `reader` may see in `store`,
 * each page read; with `forgotten`, in their own store, also those only a
 * memory they forgot gave. A correction keeps its original anchors.
 */
export const entityNamesOf = async (
  store: Pick<Brain, "readEntityNames">,
  reader: Reader,
  entity: EntityId,
  { forgotten = false }: { forgotten?: boolean } = {}
): Promise<{ names: string[]; identifiers: Identifier[] }> => {
  const names: string[] = [];
  const identifiers: Identifier[] = [];
  let after: EntityNamesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readEntityNames({
      entity,
      reader,
      ...(after === undefined ? {} : { after }),
      ...(forgotten ? { forgotten } : {}),
    });
    for (const { type, value } of page.names) {
      if (type === "name") {
        names.push(value);
      } else {
        identifiers.push({ type, value });
      }
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined);
  return { names, identifiers };
};

/**
 * The exact identifier a person's own entity carries for the shared
 * entity it stands for. Keep it private and omit it when displaying
 * the identifiers of the personal card.
 */
export const sharedEntityRefPrefix = "grasp:shared-entity:";

/** The identifier of the person's own entity for shared entity `id`. */
export const sharedEntityRefOf = (id: EntityId): Identifier => ({
  type: "ref",
  value: `${sharedEntityRefPrefix}${id}`,
});

/** Whether `identifier` is one `sharedEntityRefOf` made: an entity's id after its prefix, as `sharedMemoryOfRef` reads one. */
export const isSharedEntityRef = ({ type, value }: Identifier): boolean =>
  type === "ref" &&
  value.startsWith(sharedEntityRefPrefix) &&
  entityIdSchema.safeParse(value.slice(sharedEntityRefPrefix.length)).success;

/**
 * A correction names the exact shared memory and the entity the
 * reader saw it on. Keep that pair private, including after Forget,
 * so Undo can never attribute it to a different person.
 */
const sharedMemoryRefPrefix = "grasp:shared-memory:";

/** The identifier a correction of shared memory `memory`, about shared entity `entity`, gives (above). */
export const sharedMemoryRefOf = (
  entity: EntityId,
  memory: MemoryId
): Identifier => ({
  type: "ref",
  value: `${sharedMemoryRefPrefix}${entity}:${memory}`,
});

/** The shared entity and memory `identifier` names, if `sharedMemoryRefOf` made it. */
export const sharedMemoryOfRef = ({
  type,
  value,
}: Identifier): { entity: EntityId; memory: MemoryId } | undefined => {
  if (type !== "ref" || !value.startsWith(sharedMemoryRefPrefix)) {
    return undefined;
  }
  const [entity, memory, ...rest] = value
    .slice(sharedMemoryRefPrefix.length)
    .split(":");
  const ids = {
    entity: entityIdSchema.safeParse(entity),
    memory: memoryIdSchema.safeParse(memory),
  };
  return ids.entity.success && ids.memory.success && rest.length === 0
    ? { entity: ids.entity.data, memory: ids.memory.data }
    : undefined;
};

/**
 * An explicit note stands on its shared entity alone. A correction
 * also needs the exact shared memory, still readable on that entity.
 * Forgotten refs preserve that dependency through Undo. A chat pins
 * the same evidence when handing the correction to the model.
 */
export const standingMemoriesOf = async (
  store: Pick<Brain, "readableMemories">,
  reader: Reader,
  shared: EntityId,
  identifiers: readonly Identifier[]
): Promise<ReadableMemory[] | undefined> => {
  const targets = identifiers.flatMap((each) => sharedMemoryOfRef(each) ?? []);
  const [target] = targets;
  if (target === undefined) {
    return [];
  }
  if (target.entity !== shared || targets.length !== 1) {
    return undefined;
  }
  const kept = await store.readableMemories({
    reader,
    about: shared,
    memories: [target.memory],
  });
  return kept.length === 1 ? kept : undefined;
};
