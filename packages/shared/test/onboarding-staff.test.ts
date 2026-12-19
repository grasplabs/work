import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { byIdSchema } from "../src/onboarding-staff.ts";

// A record kept by roster id (`byIdSchema`), read back. The ways it can
// fail: an entry whose key every object has from its prototype
// (`__proto__`, `constructor`) left out, read through to the prototype,
// or let through unchecked; or something that isn't a record read as one.

const minutes = byIdSchema(z.object({ minutes: z.number() }));

/** Whether `json` is refused as a record of minutes by id. */
const refused = (json: string): boolean =>
  !minutes.safeParse(JSON.parse(json)).success;

describe("a record kept by roster id", () => {
  it("keeps every entry it owns, checked, whatever its id", () => {
    const read = minutes.parse(
      JSON.parse(
        '{"__proto__":{"minutes":5},"constructor":{"minutes":7},"mo":{"minutes":9}}'
      )
    );
    expect({
      keys: Object.keys(read).toSorted(),
      proto:
        Object.entries(read).find(([id]) => id === "__proto__")?.[1] ?? null,
      prototype: Object.getPrototypeOf(read) === Object.prototype,
      // Not named `constructor`: an object with its own is never strictly
      // equal to another.
      own:
        Object.entries(read).find(([id]) => id === "constructor")?.[1] ?? null,
    }).toStrictEqual({
      keys: ["__proto__", "constructor", "mo"],
      proto: { minutes: 5 },
      prototype: true,
      own: { minutes: 7 },
    });
  });

  it("refuses an entry that isn't one, whatever its id, and what isn't a record", () => {
    expect({
      proto: refused('{"__proto__":{"minutes":"five"}}'),
      own: refused('{"constructor":{"minutes":"five"}}'),
      list: refused("[]"),
      none: refused("null"),
      empty: refused("{}"),
    }).toStrictEqual({
      proto: true,
      own: true,
      list: true,
      none: true,
      empty: false,
    });
  });
});
