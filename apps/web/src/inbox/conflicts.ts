import type {
  BrainContestedFact,
  BrainContestedPage,
  BrainEntityRef,
  BrainMemoryAttribute,
  BrainMemoryPageNext,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";

import { decidesRequests } from "./waiting.ts";
import type { Viewer } from "./waiting.ts";

// The facts sources disagree on, as the inbox lists them: one item each,
// for the person it is theirs to settle. Pure, so the Memories page links
// to the same item the inbox lists.

/** The inbox's item of the fact `attribute` of `entity`, as the address names it. */
export const conflictItemId = (
  entity: BrainEntityRef,
  attribute: BrainMemoryAttribute
): string => `conflict:${entity.store}:${entity.id}#${attribute}`;

/** Whether nobody settled the fact yet: a confirmed side settles it, its sides staying current. */
export const isUnsettled = ({
  sides,
}: {
  sides: readonly Pick<BrainMemoryShown, "confirmed">[];
}): boolean => sides.every(({ confirmed }) => confirmed === null);

/**
 * Whether a fact of `entity` with `sides` is someone's to settle: what is
 * theirs alone always, and what the company shares when they `decide` for
 * it (an admin) or wrote one of its sides. Anyone else may read it but is
 * not asked about it.
 */
export const isConflictFor = (
  entity: BrainEntityRef,
  sides: readonly Pick<BrainMemoryShown, "yours">[],
  decides: boolean
): boolean =>
  entity.store === "own" || decides || sides.some(({ yours }) => yours);

/** Whether `fact` waits in the viewer's inbox: unsettled, and theirs to settle. */
export const isConflictForViewer = (
  fact: Pick<BrainContestedFact, "about" | "sides">,
  viewer: Viewer
): boolean =>
  isUnsettled(fact) &&
  isConflictFor(fact.about.entity, fact.sides, decidesRequests(viewer));

/**
 * Every fact waiting on the viewer (`isConflictForViewer`), read page after page from `contested`
 * until its last: a page full of settled facts, or of others' to settle, never hides one behind
 * it. Each once, by its inbox item, should a fact move between pages while they are read. What
 * Home lists and what the sidebar counts both read it so.
 */
export const conflictsWaitingOn = async (
  contested: (next: BrainMemoryPageNext | null) => Promise<BrainContestedPage>,
  viewer: Viewer
): Promise<BrainContestedFact[]> => {
  const waiting = new Map<string, BrainContestedFact>();
  let next: BrainMemoryPageNext | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page: BrainContestedPage = await contested(next);
    for (const fact of page.facts) {
      const item = conflictItemId(fact.about.entity, fact.attribute);
      if (!waiting.has(item) && isConflictForViewer(fact, viewer)) {
        waiting.set(item, fact);
      }
    }
    ({ next } = page);
  } while (next !== null);
  return [...waiting.values()];
};
