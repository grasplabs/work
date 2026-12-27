import type { CatalogLogo } from "@grasp-os/shared/connector-catalog";

/** An image as it was found, or that there was none, and how long that holds. */
export interface FoundImage {
  logo: CatalogLogo | null;
  ttlMs: number;
}

interface KeptImage {
  expiresAt: number;
  logo: CatalogLogo | null;
}

const maxEntries = 2000;

/**
 * Images fetched from outside, and which had none, in this isolate's memory:
 * the oldest go once they hold more than `maxBytes`.
 */
export class ImageCache {
  readonly #kept = new Map<string, KeptImage>();
  readonly #maxBytes: number;

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes;
  }

  clear(): void {
    this.#kept.clear();
  }

  /**
   * The image at `key`, loaded unless it is kept. A Worker request cannot
   * await another's I/O, so callers during a load are answered with no image
   * until it finishes, or for `holdMs` should it be cancelled.
   */
  async get(
    key: string,
    holdMs: number,
    load: () => Promise<FoundImage>
  ): Promise<CatalogLogo | null> {
    const cached = this.#kept.get(key);
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached.logo;
    }
    const loading = { logo: null, expiresAt: Date.now() + holdMs };
    this.#kept.delete(key);
    this.#keep(key, loading);
    const { logo, ttlMs } = await load();
    if (this.#kept.get(key) === loading) {
      this.#kept.delete(key);
      this.#keep(key, { logo, expiresAt: Date.now() + ttlMs });
    }
    return logo;
  }

  /**
   * Evict expired results, then the oldest until the new one fits: while only
   * room in bytes is short, images alone, as a miss or a load under way holds
   * none.
   */
  #keep(key: string, value: KeptImage): void {
    const now = Date.now();
    let bytes = value.logo?.bytes.byteLength ?? 0;
    for (const [each, { expiresAt, logo }] of this.#kept) {
      if (expiresAt <= now) {
        this.#kept.delete(each);
      } else {
        bytes += logo?.bytes.byteLength ?? 0;
      }
    }
    for (const [each, { logo }] of this.#kept) {
      const full = this.#kept.size >= maxEntries;
      if (!full && bytes <= this.#maxBytes) {
        break;
      }
      if (full || logo !== null) {
        this.#kept.delete(each);
        bytes -= logo?.bytes.byteLength ?? 0;
      }
    }
    this.#kept.set(key, value);
  }
}
