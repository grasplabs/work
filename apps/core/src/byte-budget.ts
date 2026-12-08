// A counting semaphore of bytes: memory taken for work in flight, given
// out first come, first served. A taker asks for its bytes, waits in
// order while they don't fit, and gives them back exactly once when its
// work is done; nothing is kept between. A waiter whose signal aborts
// leaves the line with nothing taken, and the ones behind it move up.
//
// A waiter is never woken by another's give back: in workerd a promise
// one request or Durable Object resolves runs what awaits it there, where
// the waiter's own I/O is refused. Each waiter looks again on a timer of
// its own (`lookAgainMs`), and the first in line takes its bytes once
// they fit.

/** Gives back what `take` gave out: only the first call does anything. */
export type GiveBack = () => void;

/** How often a waiter looks again whether its bytes fit, on a timer of its own. */
export const lookAgainMs = 20;

/** One waiting in line: how much it asks for. */
interface Waiter {
  readonly bytes: number;
}

/** `lookAgainMs` on, on a timer of the caller's own; `signal`'s reason should it abort first. */
const lookedAgain = async (signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<null>();
  const aborted = (): void => {
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    resolve(null);
  }, lookAgainMs);
  signal?.addEventListener("abort", aborted, { once: true });
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", aborted);
  }
};

/** A budget of `capacity` bytes, given out in the order asked for. */
export class ByteBudget {
  readonly capacity: number;
  #free: number;
  readonly #line: Waiter[] = [];

  constructor(capacity: number) {
    this.capacity = capacity;
    this.#free = capacity;
  }

  /** The bytes not given out now. */
  get free(): number {
    return this.#free;
  }

  /** How many wait in line now. */
  get waiting(): number {
    return this.#line.length;
  }

  /**
   * `bytes` of the budget, once they fit and everyone who asked before has
   * had theirs: what gives them back. A `signal` that aborts first rejects
   * with its reason, nothing taken. More than the whole budget, which
   * could never fit, is refused at once (`RangeError`).
   */
  async take(bytes: number, signal?: AbortSignal): Promise<GiveBack> {
    if (!Number.isFinite(bytes) || bytes < 0) {
      throw new RangeError(`Can't take ${bytes} bytes.`);
    }
    if (bytes > this.capacity) {
      throw new RangeError(
        `${bytes} bytes are more than the whole budget of ${this.capacity}.`
      );
    }
    signal?.throwIfAborted();
    if (this.#line.length === 0 && bytes <= this.#free) {
      this.#free -= bytes;
      return this.#giveBackOf(bytes);
    }
    const waiter: Waiter = { bytes };
    this.#line.push(waiter);
    try {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one look after another, until its turn
        await lookedAgain(signal);
        if (this.#line[0] === waiter && bytes <= this.#free) {
          this.#line.shift();
          this.#free -= bytes;
          return this.#giveBackOf(bytes);
        }
      }
    } catch (error) {
      // Gave up: out of the line, nothing taken; the one behind looks next.
      this.#line.splice(this.#line.indexOf(waiter), 1);
      throw error;
    }
  }

  /** What gives `bytes` back, once. */
  #giveBackOf(bytes: number): GiveBack {
    let given = true;
    return () => {
      if (given) {
        given = false;
        this.#free += bytes;
      }
    };
  }
}
