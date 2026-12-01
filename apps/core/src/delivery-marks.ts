import { z } from "zod";

// What a conversation's object delivers to a destination outside it (its
// person's chat list, the audit log and core's turn records, a chat app's
// thread), as one mark a destination in the object's key-value storage:
// when the next try is due, and since when tries fail. A delivery goes at
// once; one that fails is tried again from the object's alarm (`next`),
// later each time, until the destination takes it, at least once, as each
// destination takes what it is given again. How far a destination got
// (its cursor: the list's last message, a thread's last post) is its own,
// beside its mark.

/** Where delivery to one destination stands. */
const markSchema = z.strictObject({
  /** When it is due next, in ms. */
  at: z.number(),
  /** Since when tries fail, and how many failed in a row. */
  failing: z
    .strictObject({ since: z.number(), tries: z.int().positive() })
    .optional(),
});
export type DeliveryMark = z.infer<typeof markSchema>;

/** How a failing delivery fails: since when, and how many tries in a row. */
export type Failing = NonNullable<DeliveryMark["failing"]>;

/** The key-value storage prefix of every mark. */
const prefix = "delivery:";

/** The marks of the object whose key-value storage is `kv`. */
export class DeliveryMarks {
  readonly #kv: DurableObjectStorage["kv"];

  constructor(kv: DurableObjectStorage["kv"]) {
    this.#kv = kv;
  }

  /** Where delivery to `destination` stands; none while nothing is due. */
  of(destination: string): DeliveryMark | undefined {
    return markSchema.safeParse(this.#kv.get(`${prefix}${destination}`)).data;
  }

  /**
   * Delivery to `destination` is due, by `at` should the object stop
   * before it goes: kept so its alarm delivers it then. A delivery that
   * fails keeps the time its next try waits for.
   */
  due(destination: string, at: number): void {
    const mark = this.of(destination);
    if (mark?.failing === undefined) {
      this.#kv.put(`${prefix}${destination}`, {
        at: Math.max(at, (mark?.at ?? 0) + 1),
      });
    }
  }

  /**
   * A try of `destination` failed now: due again after the pause
   * `pauseOf` gives for how it fails, counted with the tries before. What
   * it fails as now.
   */
  failed(destination: string, pauseOf: (failing: Failing) => number): Failing {
    const now = Date.now();
    const was = this.of(destination)?.failing;
    const failing = { since: was?.since ?? now, tries: (was?.tries ?? 0) + 1 };
    this.#kv.put(`${prefix}${destination}`, {
      at: now + pauseOf(failing),
      failing,
    });
    return failing;
  }

  /**
   * `destination` took what was due: due no more, unless due again since
   * the mark was `seen` (none: whatever it is now).
   */
  done(destination: string, seen?: DeliveryMark): void {
    if (
      seen === undefined ||
      JSON.stringify(this.of(destination)) === JSON.stringify(seen)
    ) {
      this.#kv.delete(`${prefix}${destination}`);
    }
  }

  /** When the earliest delivery is due, of every destination; none for none. */
  next(): number | undefined {
    let earliest: number | undefined;
    for (const [, value] of this.#kv.list({ prefix })) {
      const mark = markSchema.safeParse(value).data;
      if (
        mark !== undefined &&
        (earliest === undefined || mark.at < earliest)
      ) {
        earliest = mark.at;
      }
    }
    return earliest;
  }
}
