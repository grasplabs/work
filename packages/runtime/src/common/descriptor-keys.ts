import type { ValueDescriptor } from "./value-descriptor.ts";

/**
 * The keys each kind adds, in its full form and its compact one alike; a
 * descriptor with any other key is refused.
 */
export const kindKeys: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    array: ["item", "min", "max"],
    boolean: [],
    duration: [],
    enum: ["values"],
    file: [],
    id: ["tableName", "onDelete"],
    json: [],
    literal: ["value"],
    model: [],
    money: [],
    null: [],
    number: ["integer", "min", "max"],
    object: ["fields"],
    person: [],
    record: ["value"],
    schedule: [],
    string: [
      "trim",
      "email",
      "datetime",
      "date",
      "url",
      "segment",
      "min",
      "max",
    ],
    template: [],
    timestamp: [],
    union: ["members"],
  } satisfies Record<ValueDescriptor["kind"], readonly string[]>)
);
