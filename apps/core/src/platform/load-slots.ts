// Slots for loading package files: at most `packageLoadsAtOnce` loads in
// a core isolate at once, one of them an App's at most. Every load is
// counted as one at the cap, so no load waits longer for being large,
// and an App with many calls never holds more than one slot. A taker
// takes a free slot when its key (an App's) holds none; otherwise it
// looks again on a timer of its own (`lookAgainMs`) until its own
// deadline, then the App is busy. Nothing of a taker is kept while it
// waits, so a request that ends leaves nothing behind; what is given up
// is the order between takers, bounded by their deadline and by one slot
// per key. A slot ends when its holder gives it back, or by itself once
// its time has passed (`slotMs` for a package load): a holder whose
// request ended never runs its own clean-up, and nothing of it may hold
// a slot after. None is woken by another's give back, which in workerd
// would run the taker's code in the giver's object, where its own I/O is
// refused. Extracting a file in core's own Loader takes slots of its own
// the same way (files/extract.ts).

import { serverPackageBytes } from "@grasp-os/shared/packages";

/** A core isolate's memory, in MiB: workerd's limit for an isolate. */
const isolateMiB = 128;

/**
 * What a core isolate holds before any load, in MiB: its heap measured
 * at 43 MiB with its modules loaded and calls running, no package file
 * read.
 */
const baselineMiB = 43;

/**
 * What one load takes at its most, in MiB, its files at the cap
 * together (`serverPackageBytes`, 8 MiB): their bytes as read (8 MiB),
 * their text (16 MiB, two bytes a character where any is past U+00FF)
 * and the copy in flight as it is handed over (16 MiB: the Loader's
 * copy) — 40 MiB. On-prem nothing is loaded here: core sends the sandbox
 * only the files it lacks, as their bytes (sandbox/host-client.ts
 * `storedOnHost`).
 */
const loadMiB = 5 * (serverPackageBytes / (1024 * 1024));

/**
 * How many package loads a core isolate runs at once: as many as fit at
 * the cap beside what it holds anyway, ⌊(128 − 43) / 40⌋ = 2.
 */
export const packageLoadsAtOnce = Math.floor(
  (isolateMiB - baselineMiB) / loadMiB
);

/** How often a taker that found no slot looks again, on a timer of its own. */
export const lookAgainMs = 20;

/**
 * How long a slot lasts at most: it ends by itself then, given back or
 * not. A load reads a server build's few files (8 MiB from R2 in about
 * 0.4 s), checks their SHA-256 and hands their text over (at most 0.1 s
 * to decode), so five seconds is ten times one at the cap. A holder
 * still loading past it fails its own load, as busy, rather than run on
 * with no slot (apps/versions/server-packages.ts).
 */
export const slotMs = 5000;

/**
 * How long a load of package files looks for a slot where its caller has
 * no deadline nearer: an isolate's start, an inspection, a migration's
 * transform, a suite of the App's tests; no taker waits longer. Past it,
 * the App is busy. Half a slot's most: a load holds its slot about half a
 * second and its isolate's start, so a wait this long means others'
 * loads held every slot meanwhile.
 */
export const packageRoomWaitMs = slotMs / 2;

/** A slot taken: whether it is over, and what gives it back. */
export interface Slot {
  /** Whether it ended: given back, or past its time (`slotMs` for a package load). */
  readonly over: () => boolean;
  /** Gives it back: only the first call does anything. */
  readonly giveBack: () => void;
}

/** `lookAgainMs` on, on a timer of the caller's own; `signal`'s reason should it abort first. */
const lookedAgain = async (signal: AbortSignal): Promise<void> => {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<null>();
  const aborted = (): void => {
    reject(signal.reason);
  };
  const timer = setTimeout(() => {
    resolve(null);
  }, lookAgainMs);
  signal.addEventListener("abort", aborted, { once: true });
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", aborted);
  }
};

/**
 * `capacity` slots, one a key's at most, each until given back or past
 * `lastsMs` (`slotMs` unless given).
 */
export class LoadSlots {
  readonly capacity: number;
  readonly #lastsMs: number;
  /** When each holder's slot ends, by the key holding it. */
  readonly #held = new Map<string, { readonly endsAt: number }>();

  constructor(capacity: number, lastsMs: number = slotMs) {
    this.capacity = capacity;
    this.#lastsMs = lastsMs;
  }

  /** How many slots are held now: those past their time are none. */
  get held(): number {
    const now = Date.now();
    for (const [app, { endsAt }] of this.#held) {
      if (endsAt <= now) {
        this.#held.delete(app);
      }
    }
    return this.#held.size;
  }

  /**
   * A slot for the key `app` (an App's), once one is free and `app` holds
   * none, looked for until `until` aborts (rejecting with its reason).
   */
  async take(app: string, until: AbortSignal): Promise<Slot> {
    for (;;) {
      until.throwIfAborted();
      if (this.held < this.capacity && !this.#held.has(app)) {
        const mine = { endsAt: Date.now() + this.#lastsMs };
        this.#held.set(app, mine);
        return {
          over: () => this.#held.get(app) !== mine || mine.endsAt <= Date.now(),
          giveBack: () => {
            if (this.#held.get(app) === mine) {
              this.#held.delete(app);
            }
          },
        };
      }
      // oxlint-disable-next-line no-await-in-loop -- one look after another, until a slot is free
      await lookedAgain(until);
    }
  }
}
