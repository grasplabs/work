// Slots for loading package files: at most `packageLoadsAtOnce` loads in
// a core isolate at once, one of them an App's at most. Every load is
// counted as one at the cap, so no load waits longer for being large,
// and an App with many calls never holds more than one slot. Takers wait
// in one line, in the order they came: a free slot goes to the first in
// it whose App holds none and who still looks, never to one who came
// later. A slot ends when its holder gives it back, or by itself once
// `slotMs` has passed: a holder whose request ended never runs its own
// clean-up, and nothing of it may hold a slot after. A taker in the line
// looks again on a timer of its own (`lookAgainMs`) until its own
// deadline. One that missed its looks (its request ended, its timers gone
// with it, or its isolate stalled) is passed over at once, and is in its
// place again as soon as it looks; one that can't be waiting any more,
// past the longest wait, is forgotten. None is woken by another's give
// back, which in workerd would run the taker's code in the giver's
// object, where its own I/O is refused. The line is bounded
// (`lineMax`): one more is refused at once.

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
 * only the files it lacks, as their bytes (sandboxed.ts `storedOnHost`).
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
 * with no slot (server-packages.ts).
 */
export const slotMs = 5000;

/**
 * How long a load of package files looks for a slot where its caller has
 * no deadline nearer: an isolate's start, an inspection, a migration's
 * transform, a suite of the App's tests; no taker waits longer. Past it,
 * the App is busy. Half a slot's most: a load holds its slot about half a
 * second and its isolate's first call, so a wait this long means others'
 * loads held every slot meanwhile.
 */
export const packageRoomWaitMs = slotMs / 2;

/**
 * How long a taker may go without looking and keep its turn: two of its
 * looks. One that missed them is passed over until it looks again.
 */
const presentMs = 2 * lookAgainMs;

/**
 * The most takers in the line: as many as the slots could serve in the
 * longest wait were each load over within one look, `packageLoadsAtOnce`
 * × `packageRoomWaitMs` / `lookAgainMs` = 2 × 2,500 / 20 = 250. A taker
 * past it could never be served before its wait ends, so it is refused at
 * once.
 */
export const lineMax = packageLoadsAtOnce * (packageRoomWaitMs / lookAgainMs);

/** A slot taken: whether it is over, and what gives it back. */
export interface Slot {
  /** Whether it ended: given back, or past `slotMs`. */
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

/** A taker in the line: its App, when it came (its place), and when it last looked. */
interface Waiter {
  readonly app: string;
  readonly came: number;
  lookedAt: number;
}

/** `capacity` slots, one an App's at most, each until given back or past `slotMs`, taken in the order takers came. */
export class LoadSlots {
  readonly capacity: number;
  /** When each holder's slot ends, by the App holding it. */
  readonly #held = new Map<string, { readonly endsAt: number }>();
  /** The takers waiting, in the order they came. */
  readonly #line: Waiter[] = [];
  /** How many takers came, the next one's place. */
  #came = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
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
   * A slot for App `app`, once one is free, `app` holds none and no taker
   * before it in the line may take one, looked for until `until` aborts
   * (rejecting with its reason); none, at once, past `lineMax`.
   */
  async take(app: string, until: AbortSignal): Promise<Slot | undefined> {
    this.#forget();
    if (this.#line.length >= lineMax) {
      return undefined;
    }
    const me: Waiter = { app, came: this.#came, lookedAt: Date.now() };
    this.#came += 1;
    this.#line.push(me);
    try {
      for (;;) {
        until.throwIfAborted();
        me.lookedAt = Date.now();
        if (!this.#line.includes(me)) {
          // Forgotten while it couldn't look: in its place again.
          const at = this.#line.findIndex(({ came }) => came > me.came);
          this.#line.splice(at === -1 ? this.#line.length : at, 0, me);
        }
        if (this.held < this.capacity && this.#next() === me) {
          const mine = { endsAt: Date.now() + slotMs };
          this.#held.set(app, mine);
          return {
            over: () =>
              this.#held.get(app) !== mine || mine.endsAt <= Date.now(),
            giveBack: () => {
              if (this.#held.get(app) === mine) {
                this.#held.delete(app);
              }
            },
          };
        }
        // oxlint-disable-next-line no-await-in-loop -- one look after another, until it is its turn
        await lookedAgain(until);
      }
    } finally {
      const at = this.#line.indexOf(me);
      if (at !== -1) {
        this.#line.splice(at, 1);
      }
    }
  }

  /** The first in the line whose App holds no slot and who still looks. */
  #next(): Waiter | undefined {
    this.#forget();
    const now = Date.now();
    return this.#line.find(
      ({ app, lookedAt }) => !this.#held.has(app) && lookedAt + presentMs > now
    );
  }

  /** Forgets the takers that haven't looked for the longest wait: none of them can be waiting still. */
  #forget(): void {
    const now = Date.now();
    for (let at = this.#line.length - 1; at >= 0; at -= 1) {
      if ((this.#line[at]?.lookedAt ?? now) + packageRoomWaitMs <= now) {
        this.#line.splice(at, 1);
      }
    }
  }
}
