import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";

import { conflictsWaitingOn } from "../brain/conflicts.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { shellStatus } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { readWaitingFeed } from "./read-waiting.ts";

// What waits on the person, as the frame reads it beside every page
// (frame/frame-read.ts) for the sidebar's Home row: core's feed, as the
// person's role shows it, read without marking anything read (only Home,
// which shows them whole, does that). Home's own read stands in for it
// (routes/_shell.inbox.tsx), so the row's count and Home's never disagree:
// both count the feed's open items (`countOpenHomeItems`).

/**
 * Core's feed of what waits on whoever is signed in on `core`, as someone
 * of `role`. Throws when core couldn't say any of it: the count then keeps
 * what it showed, or shows nothing, rather than claim nothing waits
 * (frame-read.ts). Who that is, the connection says (`shellStatus`): the
 * same person for the connection's life, though the role it last heard may
 * be older or newer than the frame's.
 */
const readFeed = async (
  core: CoreConnection,
  role: Role
): Promise<WaitingFeed> => {
  const { identity: signedIn } = await shellStatus(core);
  const feed =
    signedIn === undefined ? undefined : await readWaitingFeed(core, { role });
  if (
    feed?.state !== "ready" ||
    // Nothing read and something unread.
    (feed.data.items.length === 0 && feed.data.unread.length > 0)
  ) {
    throw new Error("What waits couldn't be read.");
  }
  return feed.data;
};

/**
 * The frame's read of what waits, one per role and read as that role: what
 * an admin is shown (the permission requests they decide) is read afresh,
 * at once, for someone whose role changed.
 */
const waitingReads = new Map<Role, FrameRead<WaitingFeed>>();

/** The frame's read of what waits on someone of `role`: Home keeps it with its own read. */
export const waitingFor = (role: Role): FrameRead<WaitingFeed> => {
  let read = waitingReads.get(role);
  if (read === undefined) {
    read = {
      name: `waiting-${role}`,
      read: async (core) => await readFeed(core, role),
    };
    waitingReads.set(role, read);
  }
  return read;
};

/** Core's feed of what waits on the person; `undefined` until core says. */
export const useWaitingFeed = (identity: Identity): WaitingFeed | undefined =>
  useFrameRead(waitingFor(identity.role)).value;

const conflictReads = new Map<Role, FrameRead<BrainContestedFact[]>>();

/**
 * The frame's read of the facts sources disagree on that are for someone of
 * `role` to settle: the Memories page's To check reads it (brain/memories-page.tsx).
 */
export const conflictsFor = (role: Role): FrameRead<BrainContestedFact[]> => {
  let read = conflictReads.get(role);
  if (read === undefined) {
    read = {
      name: `waiting-conflicts-${role}`,
      read: async (core) => {
        const result = await conflictsWaitingOn(
          async (next) =>
            await loadFromCore(
              core,
              async (session) => await session.brainMemories.contested(next)
            ),
          { role }
        );
        if (result.state !== "ready") {
          // Nothing answered: the count keeps what it showed (frame-read.ts).
          throw new Error("The disagreements couldn't be read.");
        }
        return result.data;
      },
    };
    conflictReads.set(role, read);
  }
  return read;
};
