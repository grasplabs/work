// A counting semaphore of bytes: memory taken for work in flight, given
// out first come, first served. A taker asks for its bytes, waits in
// order while they don't fit, and gives them back exactly once when its
// work is done; nothing is kept between. A waiter whose signal aborts
// leaves the line with nothing taken, and the ones behind it move up.

/** Gives back what `take` gave out: only the first call does anything. */
export type GiveBack = () => void;

/** One waiting in line: how much it asks for, and how it is answered. */
interface Waiter {
  readonly bytes: number;
  readonly given: (giveBack: GiveBack) => void;
}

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
    const { promise, resolve, reject } = Promise.withResolvers<GiveBack>();
    const waiter: Waiter = { bytes, given: resolve };
    this.#line.push(waiter);
    if (signal !== undefined) {
      const leave = (): void => {
        const at = this.#line.indexOf(waiter);
        if (at !== -1) {
          this.#line.splice(at, 1);
          reject(signal.reason);
          // The one behind may fit now that this one no longer goes first.
          this.#serve();
        }
      };
      signal.addEventListener("abort", leave, { once: true });
      try {
        return await promise;
      } finally {
        signal.removeEventListener("abort", leave);
      }
    }
    return await promise;
  }

  /** What gives `bytes` back, once. */
  #giveBackOf(bytes: number): GiveBack {
    let given = true;
    return () => {
      if (given) {
        given = false;
        this.#free += bytes;
        this.#serve();
      }
    };
  }

  /** Gives the first in line theirs while they fit, in order. */
  #serve(): void {
    let [first] = this.#line;
    while (first !== undefined && first.bytes <= this.#free) {
      this.#line.shift();
      this.#free -= first.bytes;
      first.given(this.#giveBackOf(first.bytes));
      [first] = this.#line;
    }
  }
}
