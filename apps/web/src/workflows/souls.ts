import { teammateErrors } from "@grasp-os/shared/teammates";
import type { Public } from "@grasp-os/shared/teammates";

import type { CoreConnection } from "../core/core-connection.ts";

// The Souls a workflow's step may ask for a draft (`teammate` in the
// workflow's file): who works now, as every colleague sees them. A step
// names its Soul by ID, so a rename changes nothing.

/** A Soul as a list to choose from shows it. */
export type Soul = Pick<
  Public,
  "teammateId" | "name" | "role" | "hue" | "shape" | "variant"
>;

/** Every Soul that takes work now: none for who has no place among them, as Grasp's staff. */
export const readSouls = async (core: CoreConnection): Promise<Soul[]> =>
  await core.withSession(async (session) => {
    const souls: Soul[] = [];
    let cursor: string | undefined;
    try {
      do {
        // oxlint-disable-next-line no-await-in-loop -- a page tells where the next starts
        const page = await session.teammates.list({
          view: "directory",
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        });
        souls.push(...page.items.filter(({ state }) => state === "active"));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
    } catch (error) {
      if (teammateErrors.codeOf(error) !== "teammate.forbidden") {
        throw error;
      }
    }
    return souls;
  });
