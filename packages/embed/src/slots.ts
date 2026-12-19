/**
 * Prefer the lowest idle slot, then the shortest queue. The caller's
 * isolate shares counts alone, never stubs or work from another request.
 */
export class EmbedderSlots {
  readonly #slots: { index: number; busy: number }[];

  constructor(size: number) {
    this.#slots = Array.from({ length: size }, (_, index) => ({
      index,
      busy: 0,
    }));
  }

  async run<T>(
    work: (slot: number) => Promise<T>,
    except?: number
  ): Promise<T> {
    let slot;
    for (const candidate of this.#slots) {
      if (
        candidate.index !== except &&
        (slot === undefined || candidate.busy < slot.busy)
      ) {
        slot = candidate;
      }
    }
    if (slot === undefined) {
      throw new RangeError("No embedder slot available");
    }
    slot.busy += 1;
    try {
      return await work(slot.index);
    } finally {
      slot.busy -= 1;
    }
  }
}
