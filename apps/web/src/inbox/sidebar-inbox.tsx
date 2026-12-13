import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";

import type { CoreConnection } from "../core-connection.ts";
import { shellStatus } from "../core-connection.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { conflictsWaitingOn } from "./conflicts.ts";
import { readWaitingFeed } from "./read-waiting.ts";

// What waits on the person, as the frame reads it beside every page
// (frame/frame-read.ts) for the sidebar's Home row: core's feed, as the
// person's role shows it, read without marking anything read (only Home,
// which shows them whole, does that). Home's own read keeps it
// (`keepRead`), so the row's count and Home's never disagree: both count
// the feed's open items (`countOpenHomeItems`).

/**
 * Core's feed of what waits on whoever is signed in on `core`, as someone
 * of `role`; none when core couldn't say any of it (the count then shows
 * nothing rather than claim nothing waits). Who that is, the connection
 * says (`shellStatus`): the same person for the connection's life, though
 * the role it last heard may be older or newer than the frame's.
 */
const readFeed = async (
  core: CoreConnection,
  role: Role
): Promise<WaitingFeed | undefined> => {
  let signedIn: Identity | undefined;
  try {
    ({ identity: signedIn } = await shellStatus(core));
  } catch {
    // Core couldn't be reached: say nothing.
    return undefined;
  }
  if (signedIn === undefined) {
    return undefined;
  }
  const feed = await readWaitingFeed(core, { role });
  if (feed.state !== "ready") {
    return undefined;
  }
  const { items, unread } = feed.data;
  // Nothing read and something unread: core couldn't say, so say nothing.
  return items.length === 0 && unread.length > 0 ? undefined : feed.data;
};

/**
 * The frame's read of what waits, one per role and read as that role: what
 * an admin is shown (the permission requests they decide) is read afresh,
 * at once, for someone whose role changed.
 */
const waitingReads = new Map<Role, FrameRead<WaitingFeed | undefined>>();

/** The frame's read of what waits on someone of `role`: Home keeps it with its own read. */
export const waitingFor = (role: Role): FrameRead<WaitingFeed | undefined> => {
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

/** The frame's read of Brain memory disagreements for `role`, kept in sync with Home. */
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

/** Brain memory disagreements waiting on the person, matching Home's open list. */
export const useWaitingConflicts = (
  identity: Identity
): BrainContestedFact[] | undefined =>
  useFrameRead(conflictsFor(identity.role)).value;
