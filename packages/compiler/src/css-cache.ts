/**
 * An LRU cache of the compiler isolate's latest CSS builds (worker.ts
 * `buildCss`), keyed by the classes each was made for. Every App's builds
 * of a release share the isolate and its memory, and a page's own `[…]`
 * values make as many classes as it writes, so the cache is bounded by
 * entry count, by total size, and per entry: one past `maxEntryChars` is
 * never cached.
 */
export class CssCache {
  readonly #entries = new Map<string, string>();
  readonly #maxEntries: number;
  readonly #maxTotalChars: number;
  readonly #maxEntryChars: number;
  #totalChars = 0;

  constructor({
    maxEntries = 8,
    maxTotalChars = 2 * 1024 * 1024,
    maxEntryChars = 512 * 1024,
  }: {
    /**
     * Enough for a few Apps' next builds that change no class, each 50 kB
     * (the kit's font and theme alone) to 300 kB (every kit module's
     * classes; December 2026).
     */
    maxEntries?: number;
    maxTotalChars?: number;
    maxEntryChars?: number;
  } = {}) {
    this.#maxEntries = maxEntries;
    this.#maxTotalChars = maxTotalChars;
    this.#maxEntryChars = maxEntryChars;
  }

  /** The CSS cached for `key`, if any, which becomes the most recent. */
  get(key: string): string | undefined {
    const css = this.#entries.get(key);
    if (css !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, css);
    }
    return css;
  }

  /**
   * Caches `css` for `key` as the most recent, evicting the least recent
   * past the bounds; never caches one past `maxEntryChars`.
   */
  set(key: string, css: string): void {
    const previous = this.#entries.get(key);
    if (previous !== undefined) {
      this.#entries.delete(key);
      this.#totalChars -= previous.length;
    }
    if (css.length > this.#maxEntryChars) {
      return;
    }
    this.#entries.set(key, css);
    this.#totalChars += css.length;
    for (const [oldest, evicted] of this.#entries) {
      if (
        this.#entries.size <= this.#maxEntries &&
        this.#totalChars <= this.#maxTotalChars
      ) {
        break;
      }
      this.#entries.delete(oldest);
      this.#totalChars -= evicted.length;
    }
  }

  /** How many entries are cached, and their characters. */
  get size(): { entries: number; chars: number } {
    return { entries: this.#entries.size, chars: this.#totalChars };
  }
}
