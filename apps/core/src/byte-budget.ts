// A budget of bytes held as leases: memory taken for a short piece of
// work, a read and its hand-over. Taking succeeds at once or not at all;
// there is no line. A lease ends when its taker gives it back, or by
// itself once `leaseMs` has passed: a taker whose request ended never
// runs its own clean-up, and nothing of it may hold the budget after.
// A taker that finds no room looks again on a timer of its own
// (`lookAgainMs`) until its own deadline: one whose request ended simply
// stops looking. None is woken by another's give back, which in workerd
// would run the taker's code in the giver's object, where its own I/O is
// refused.

/** Gives back what `take` gave out: only the first call does anything. */
export type GiveBack = () => void;

/** How often a taker that found no room looks again, on a timer of its own. */
export const lookAgainMs = 20;

/**
 * How long a lease lasts at most: it ends by itself then, given back or
 * not. A lease covers reading a few files, checking their SHA-256 and
 * handing their text over (8 MiB read from R2 in about 0.4 s, decoded in
 * at most 0.1 s), so ten seconds is well past any that ends.
 */
export const leaseMs = 10_000;

/** Bytes taken, until they are given back or `expiresAt` passes. */
interface Lease {
  readonly bytes: number;
  readonly expiresAt: number;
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

/** A budget of `capacity` bytes, leased out while there is room. */
export class ByteBudget {
  readonly capacity: number;
  readonly #leases = new Set<Lease>();

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  /** The bytes no lease holds now: those past their time hold none. */
  get free(): number {
    const now = Date.now();
    let held = 0;
    for (const lease of this.#leases) {
      if (lease.expiresAt <= now) {
        this.#leases.delete(lease);
      } else {
        held += lease.bytes;
      }
    }
    return this.capacity - held;
  }

  /**
   * A lease of `bytes`, once there is room for them, looked for until
   * `until` aborts (rejecting with its reason): what gives it back.
   * `undefined` for more than the whole budget, which never fits.
   */
  async take(bytes: number, until: AbortSignal): Promise<GiveBack | undefined> {
    if (!Number.isFinite(bytes) || bytes < 0) {
      throw new RangeError(`Can't take ${bytes} bytes.`);
    }
    if (bytes > this.capacity) {
      return undefined;
    }
    for (;;) {
      until.throwIfAborted();
      if (bytes <= this.free) {
        const lease: Lease = { bytes, expiresAt: Date.now() + leaseMs };
        this.#leases.add(lease);
        return () => {
          this.#leases.delete(lease);
        };
      }
      // oxlint-disable-next-line no-await-in-loop -- one look after another, until there is room
      await lookedAgain(until);
    }
  }
}
