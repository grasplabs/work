// The order in which a run's outcomes reach its definition: the one they
// were first journaled in (`settled`, journal.ts), among the calls the
// activation has made (activation.ts, `#inTurn`, says why, and what that
// leaves unordered). Nothing here is journaled: an activation keeps the
// turns of its own calls in memory, and the next one takes them again as
// it replays.

/** The turns of one activation's outcomes, by their number in the journal. */
export class OutcomeOrder {
  readonly #over: () => boolean;
  /**
   * The outcomes this activation's calls have reached and not yet handed
   * to the definition: registered in the synchronous turn a call is made,
   * when its outcome is already journaled, or once it is journaled. An
   * outcome is handed over only once none with a lower number is still
   * owed (`#handOver`).
   */
  readonly #owed = new Set<number>();
  /**
   * Owed outcomes ready to be handed over, by number, each waiting for
   * its turn. Their calls count among those out, never parked: the
   * activation doesn't suspend while one is held.
   */
  readonly #held = new Map<number, () => void>();
  /** Whether `#handOver` is handing outcomes over. */
  #handingOver = false;

  /** `over`: whether the activation is, after which nothing is handed over. */
  constructor(over: () => boolean) {
    this.#over = over;
  }

  /** Registers outcome `number` as owed: the ones after it are held for it. */
  owe(number: number): void {
    this.#owed.add(number);
  }

  /**
   * Gives up outcome `number`, owed but not handed over after all (reading
   * it back threw), so the ones after it aren't held for it. Null for an
   * outcome that has no turn: nothing waits for it.
   */
  forgo(number: number | null): void {
    if (number !== null && this.#owed.delete(number)) {
      void this.#handOver();
    }
  }

  /**
   * Waits for the turn of outcome `number`, owed: once none before it is,
   * and a macrotask after the last handed over.
   */
  async turnOf(number: number): Promise<void> {
    const turn = Promise.withResolvers<true>();
    this.#held.set(number, () => {
      turn.resolve(true);
    });
    void this.#handOver();
    await turn.promise;
  }

  /**
   * Hands held outcomes over in their order, one per macrotask, for as
   * long as the first one owed is held. Runs once at a time.
   */
  async #handOver(): Promise<void> {
    if (this.#handingOver) {
      return;
    }
    this.#handingOver = true;
    try {
      for (;;) {
        const next =
          this.#owed.size === 0 ? undefined : Math.min(...this.#owed);
        const release = next === undefined ? undefined : this.#held.get(next);
        if (this.#over() || next === undefined || release === undefined) {
          break;
        }
        this.#held.delete(next);
        this.#owed.delete(next);
        release();
        // oxlint-disable-next-line no-await-in-loop -- one outcome per macrotask, in order
        await scheduler.wait(0);
      }
    } finally {
      this.#handingOver = false;
    }
  }
}
