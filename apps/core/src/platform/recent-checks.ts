/**
 * Checks that passed recently, by key, in this isolate's memory: each
 * holds for `holdsMs` after it passed, and at most `most` are kept, the
 * oldest let go first. Only a check that passed is kept: what fails is
 * asked again every time. What a key names is its caller's to make exact
 * (apps/pages/address-route.ts `moduleGate`): two checks never share one.
 */
export class RecentChecks {
  readonly #most: number;
  readonly #holdsMs: number;
  /** When each passed, by key, the oldest first. */
  readonly #passed = new Map<string, number>();

  constructor(most: number, holdsMs: number) {
    this.#most = most;
    this.#holdsMs = holdsMs;
  }

  /** Whether the check `key` names passed within `holdsMs` before `now`. */
  holds(key: string, now: number): boolean {
    const at = this.#passed.get(key);
    if (at === undefined) {
      return false;
    }
    // Past its time, or from a clock set back: asked again.
    if (now - at >= this.#holdsMs || now < at) {
      this.#passed.delete(key);
      return false;
    }
    return true;
  }

  /** Keeps that the check `key` names passed at `now`, letting the oldest go past `most`. */
  passed(key: string, now: number): void {
    // Kept as the newest, so the oldest is always first.
    this.#passed.delete(key);
    this.#passed.set(key, now);
    for (const oldest of this.#passed.keys()) {
      if (this.#passed.size <= this.#most) {
        break;
      }
      this.#passed.delete(oldest);
    }
  }

  /** Drops the check `key` names, if kept. */
  delete(key: string): void {
    this.#passed.delete(key);
  }

  /** How many checks it keeps now. */
  get size(): number {
    return this.#passed.size;
  }
}
