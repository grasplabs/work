import type { Public } from "@grasp-os/shared/teammates";

import { follow } from "../chat/follow-chat.ts";
import type { CoreConnection } from "../core-connection.ts";

// The Souls whose work is on its way, as core tells of them: that something
// of it changed, and never what. One follow for each Soul in the tab, however
// many places show its work: each of them reads again what it shows.

interface Followed {
  changed: Set<() => void>;
  stop: () => void;
}
const tabs = new WeakMap<CoreConnection, Map<string, Followed>>();

/**
 * Calls `changed` whenever core tells that work of the Soul `teammateId` that
 * the person may see changed, and perhaps as it is followed, also after a
 * drop: what was read before may be behind. One core won't have followed tells nothing. Answers
 * what stops it.
 */
export const followSoul = (
  core: CoreConnection,
  teammateId: Public["teammateId"],
  changed: () => void
): (() => void) => {
  const souls = tabs.get(core) ?? new Map<string, Followed>();
  tabs.set(core, souls);
  let followed = souls.get(teammateId);
  if (followed === undefined) {
    const all = new Set<() => void>();
    followed = {
      changed: all,
      stop: follow(
        core,
        async (session, ended) =>
          await session.teammates.follow(
            { teammateId },
            Object.assign(
              () => {
                for (const each of all) {
                  each();
                }
              },
              { [Symbol.dispose]: ended }
            )
          ),
        () => {
          // Refused or out of reach: what shows its work looks by itself now and then.
        }
      ),
    };
    souls.set(teammateId, followed);
  }
  const { changed: all, stop } = followed;
  all.add(changed);
  return () => {
    all.delete(changed);
    if (all.size === 0 && souls.get(teammateId)?.changed === all) {
      souls.delete(teammateId);
      stop();
    }
  };
};
