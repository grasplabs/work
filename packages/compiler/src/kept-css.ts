/**
 * The CSS of the compiler isolate's latest builds (worker.ts `buildCss`),
 * by a key of the classes each was made for, the least recently asked for
 * let go of first. Every App's builds of a release share the isolate and
 * its memory, and a page's own `[…]` values make as many classes as it
 * writes, so what is kept is bounded by count and by size, together and
 * for one build: one past `buildChars` is made again when asked again.
 */
export class KeptCss {
  readonly #builds = new Map<string, string>();
  readonly #most: number;
  readonly #totalChars: number;
  readonly #buildChars: number;
  /** The characters of CSS kept. */
  #held = 0;

  constructor({
    most = 8,
    totalChars = 2 * 1024 * 1024,
    buildChars = 512 * 1024,
  }: {
    /**
     * How many builds: enough for a few Apps' next builds that change no
     * class, each 50 kB (the kit's font and theme alone) to 300 kB (every
     * kit module's classes; December 2026).
     */
    most?: number;
    totalChars?: number;
    buildChars?: number;
  } = {}) {
    this.#most = most;
    this.#totalChars = totalChars;
    this.#buildChars = buildChars;
  }

  /** The CSS kept for `key`, if any, then the most recent. */
  get(key: string): string | undefined {
    const css = this.#builds.get(key);
    if (css !== undefined) {
      this.#builds.delete(key);
      this.#builds.set(key, css);
    }
    return css;
  }

  /**
   * Keeps `css` for `key` as the most recent, letting go of the least
   * recent past the bounds; none past `buildChars`.
   */
  keep(key: string, css: string): void {
    const before = this.#builds.get(key);
    if (before !== undefined) {
      this.#builds.delete(key);
      this.#held -= before.length;
    }
    if (css.length > this.#buildChars) {
      return;
    }
    this.#builds.set(key, css);
    this.#held += css.length;
    for (const [oldest, kept] of this.#builds) {
      if (this.#builds.size <= this.#most && this.#held <= this.#totalChars) {
        break;
      }
      this.#builds.delete(oldest);
      this.#held -= kept.length;
    }
  }

  /** How many builds are kept, and their characters. */
  get size(): { builds: number; chars: number } {
    return { builds: this.#builds.size, chars: this.#held };
  }
}
