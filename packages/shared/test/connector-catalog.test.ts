import { describe, expect, it } from "vite-plus/test";

import { canConnect, signsInAtOnce } from "../src/connector-catalog.ts";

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

describe("what takes its sign-in alone", () => {
  const outlook = { id: "microsoft", auth: "managed" } as const;
  const asks = (more: Partial<Parameters<typeof signsInAtOnce>[0]>) =>
    signsInAtOnce({ ...outlook, ...more });

  it("is an app that signs in with nothing to type first, the company's client entered or none needed", () => {
    expect([asks({}), asks({ companyClient: "entered" })]).toStrictEqual([
      true,
      true,
    ]);
  });

  it.each<[string, Parameters<typeof asks>[0]]>([
    ["takes a key", { auth: "key" }],
    ["needs the company's client first", { companyClient: "needed" }],
    ["is in the company's network", { companyNetwork: "http://10.0.0.8:8080" }],
    ["asks for its address", { hosts: [{ template: "{host}", under: null }] }],
    ["asks for a login", { login: { fields: ["User"], account: "User" } }],
    ["takes one region's accounts only", { region: "US" }],
    ["is connected for the company alone", { sharedOnly: true }],
    ["was added by its address", { id: `mcp_${"0123456789abcdef".repeat(2)}` }],
  ])("is no app that %s", (_why, more) => {
    expect(asks(more)).toBeFalsy();
  });
});
