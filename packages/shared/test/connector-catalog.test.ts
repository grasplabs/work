import { describe, expect, it } from "vite-plus/test";

import { canConnect } from "../src/connector-catalog.ts";

// Who may start connecting an app, which the pages offer and core and
// connect hold to: nobody is sent to sign in only to be refused.

type Entry = Parameters<typeof canConnect>[0];

const entry = (source: Entry["source"], more: Partial<Entry> = {}): Entry => ({
  source,
  offered: true,
  auth: "managed",
  ...more,
});

/** Whether an admin, and whether anyone else, may connect `asked`. */
const may = (asked: Entry): [boolean, boolean] => [
  canConnect(asked, { role: "admin" }),
  canConnect(asked, { role: "user" }),
];

describe("who may connect an app", () => {
  it("is anyone for a connector and a native suite", () => {
    expect([
      may(entry("connector")),
      may(entry("native", { suite: true })),
    ]).toStrictEqual([
      [true, true],
      [true, true],
    ]);
  });

  it("is nobody for a native entry the catalog doesn't mark as a suite's, nor for one that isn't offered", () => {
    expect([
      may(entry("native")),
      may(entry("connector", { offered: false })),
    ]).toStrictEqual([
      [false, false],
      [false, false],
    ]);
  });

  it("is admins alone for a connector reached through the company network", () => {
    expect(
      may(
        entry("connector", {
          auth: "key",
          companyNetwork: "http://10.0.0.8:8080",
        })
      )
    ).toStrictEqual([true, false]);
  });
});
