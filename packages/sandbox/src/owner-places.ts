/**
 * How many of the pool's places each owner holds (an App, a person's Code
 * Mode, core's builder), and each of its sub-owners, and the line its
 * sessions wait in once it holds its share: so no owner takes every
 * process, and none of its sub-owners all of its share.
 */
import type { Socket } from "node:net";

import { placeOf } from "./names.ts";
import type { Settings } from "./settings.ts";

/** One less of `key` in `counts`, forgotten at none. */
const countDown = (counts: Map<string, number>, key: string): void => {
  const left = (counts.get(key) ?? 1) - 1;
  if (left <= 0) {
    counts.delete(key);
  } else {
    counts.set(key, left);
  }
};

/** All of `counts` together. */
const sumOf = (counts: ReadonlyMap<string, number>): number =>
  [...counts.values()].reduce((sum, count) => sum + count, 0);

/** A session in its owner's line: its sub-owner's place, if any, and what hands it its place. */
interface OwnerWaiter {
  readonly sub: string | undefined;
  readonly admit: () => void;
  /** Leaves the line, refused: as the pool stops. */
  readonly leave: () => void;
}

/** Each owner's places, and the sessions waiting for one. */
export class OwnerPlaces {
  /** Sessions each owner holds now, waiting or running. */
  readonly #held = new Map<string, number>();
  /** Places each sub-owner holds, and its sessions waiting, by `placeOf`. */
  readonly #subOwners = new Map<string, number>();
  readonly #subOwnerWaiters = new Map<string, number>();
  /** Each owner's sessions waiting for its room, in the order they came, and all of them. */
  readonly #lines = new Map<string, OwnerWaiter[]>();
  #waiting = 0;
  readonly #maxPerOwner: number;
  /**
   * How many of an owner's sessions wait in its line at most: its share's
   * part of the pool's waiting room, ⌊maxWaiting × maxPerOwner / processes⌋
   * (16 by default: 32 × 2 / 4), at least one. One owner's callers never
   * fill the whole room, so another owner's always find a turn; one past
   * it is refused at once.
   */
  readonly #maxLine: number;
  readonly #maxPerSubOwner: number;
  #stopped = false;

  constructor(settings: Settings) {
    this.#maxPerOwner =
      settings.maxPerOwner ?? Math.ceil(settings.processes / 2);
    this.#maxPerSubOwner =
      settings.maxPerSubOwner ?? Math.max(1, Math.floor(this.#maxPerOwner / 2));
    this.#maxLine = Math.max(
      1,
      Math.floor((settings.maxWaiting * this.#maxPerOwner) / settings.processes)
    );
  }

  /** Sessions waiting for their owner's room. */
  get waiting(): number {
    return this.#waiting;
  }

  /** Owners' places held now, and of those the ones a sub-owner's sessions hold. */
  get held(): { owners: number; subOwners: number } {
    return { owners: sumOf(this.#held), subOwners: sumOf(this.#subOwners) };
  }

  /** Refuses every session waiting in a line, and any that would wait after. */
  stop(): void {
    this.#stopped = true;
    for (const waiter of [...this.#lines.values()].flat()) {
      waiter.leave();
    }
  }

  /** Takes `waiter` out of `owner`'s line: whether it was in it. */
  #outOfLine(owner: string, waiter: OwnerWaiter): boolean {
    const line = this.#lines.get(owner) ?? [];
    const at = line.indexOf(waiter);
    if (at === -1) {
      return false;
    }
    line.splice(at, 1);
    if (line.length === 0) {
      this.#lines.delete(owner);
    }
    return true;
  }

  /** Whether `owner` has a place free for a session of sub-owner place `sub`. */
  #hasRoom(owner: string, sub: string | undefined): boolean {
    return (
      (this.#held.get(owner) ?? 0) < this.#maxPerOwner &&
      (sub === undefined ||
        (this.#subOwners.get(sub) ?? 0) < this.#maxPerSubOwner)
    );
  }

  /** Takes one of `owner`'s places, and of sub-owner place `sub`'s. */
  #hold(owner: string, sub: string | undefined): void {
    this.#held.set(owner, (this.#held.get(owner) ?? 0) + 1);
    if (sub !== undefined) {
      this.#subOwners.set(sub, (this.#subOwners.get(sub) ?? 0) + 1);
    }
  }

  /**
   * Takes a place for one more session of `owner` (and of its `subOwner`,
   * if it names one), or waits for one in the owner's line, in the order
   * sessions came, up to `waitMs` or until the caller leaves; false if
   * none comes. A place an owner's session gives back goes at once to the
   * first in its line it fits (`giveBack`), so a place is free while
   * sessions wait only when none of them fits it. At most `#maxLine`
   * of an owner's sessions wait: one past that is refused at once. A
   * sub-owner holds at most `maxPerSubOwner` of its owner's places, and has
   * at most as many sessions waiting: one App's builds never take the whole
   * builder's share, nor its whole waiting room, so another App's build
   * finds a place or a turn to wait for one.
   */
  async take(
    owner: string,
    subOwner: string | undefined,
    waitMs: number,
    client: Socket,
    stop?: AbortSignal
  ): Promise<boolean> {
    const sub = subOwner === undefined ? undefined : placeOf(owner, subOwner);
    if (this.#hasRoom(owner, sub)) {
      this.#hold(owner, sub);
      return true;
    }
    const line = this.#lines.get(owner) ?? [];
    const subWaiters =
      sub === undefined ? 0 : (this.#subOwnerWaiters.get(sub) ?? 0);
    if (
      line.length >= this.#maxLine ||
      (sub !== undefined && subWaiters >= this.#maxPerSubOwner)
    ) {
      return false;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    // Out of the line as it is settled, in the same turn: a waiter that
    // left is never handed a place, and one handed a place never leaves.
    const waiter: OwnerWaiter = {
      sub,
      admit: () => {
        if (this.#outOfLine(owner, waiter)) {
          resolve(true);
        }
      },
      leave: () => {
        if (this.#outOfLine(owner, waiter)) {
          resolve(false);
        }
      },
    };
    const { leave } = waiter;
    line.push(waiter);
    this.#lines.set(owner, line);
    if (sub !== undefined) {
      this.#subOwnerWaiters.set(sub, subWaiters + 1);
    }
    this.#waiting += 1;
    // Read while it waits, so a caller that leaves is seen (a paused
    // socket never sees its end); what it sent meanwhile is put back,
    // unread, for its session.
    const early: Buffer[] = [];
    const keep = (chunk: Buffer): void => {
      early.push(chunk);
    };
    client.on("data", keep);
    client.once("end", leave);
    client.once("close", leave);
    stop?.addEventListener("abort", leave, { once: true });
    const timer = setTimeout(leave, waitMs);
    if (
      this.#stopped ||
      stop?.aborted === true ||
      client.destroyed ||
      client.readableEnded
    ) {
      leave();
    }
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      client.off("data", keep);
      client.pause();
      for (const chunk of early.toReversed()) {
        client.unshift(chunk);
      }
      client.off("end", leave);
      client.off("close", leave);
      stop?.removeEventListener("abort", leave);
      this.#waiting -= 1;
      if (sub !== undefined) {
        countDown(this.#subOwnerWaiters, sub);
      }
    }
  }

  /**
   * Gives one of `owner`'s places back, for a session that ended or never
   * ran: to the first in the owner's line it fits, taken for it in this
   * same turn, so no session that came later takes it first.
   */
  giveBack(owner: string, subOwner: string | undefined): void {
    countDown(this.#held, owner);
    if (subOwner !== undefined) {
      countDown(this.#subOwners, placeOf(owner, subOwner));
    }
    const next = this.#lines
      .get(owner)
      ?.find(({ sub }) => this.#hasRoom(owner, sub));
    if (next !== undefined) {
      this.#hold(owner, next.sub);
      next.admit();
    }
  }
}
