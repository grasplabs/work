import { describe, expect, it } from "vite-plus/test";

import { canSignInAgain } from "../src/connect.ts";
import type { ListedConnection } from "../src/connect.ts";

// Who may sign in again to a connection whose access ran out: core lists
// it as waiting on them (waiting-rpc.ts) and the web offers the button by
// this one rule, so neither offers a flow core or connect would refuse.

type Shown = Pick<ListedConnection, "source" | "scope" | "suite">;

const member = { role: "user" };
const admin = { role: "admin" };

const suite: Shown = { source: "native", scope: "personal", suite: true };

const offered = { offered: true };
/** A native app's entry that signs in with what is typed: a key, or a login. */
const typed = { offered: true, auth: "key" as const };
/** One that also takes the address of a server of the company's own. */
const hosted = {
  ...typed,
  hosts: [{ template: "{host}", under: null }],
};

describe("signing in again to a connection", () => {
  it("is for a suite's connection, an app's that signs in with a key or a login, or a connector's, never one at an address of the company's own, another native one's or a Composio connection's", () => {
    const shown: [Shown, typeof offered | typeof typed | typeof hosted][] = [
      [suite, offered],
      [{ source: "connector", scope: "personal" }, offered],
      [{ source: "native", scope: "shared" }, typed],
      // At an address of the company's own, which nothing shows yet: it is
      // connected anew, not started again from empty address fields.
      [{ source: "native", scope: "shared" }, hosted],
      // A native connection connect doesn't mark as a suite's, whose entry
      // takes nothing typed: a suite's read-only admin connection, or the
      // HR platform's.
      [{ source: "native", scope: "personal" }, offered],
      [{ source: "composio", scope: "personal" }, offered],
    ];
    expect(
      shown.map(([connection, entry]) =>
        canSignInAgain(connection, entry, admin)
      )
    ).toStrictEqual([true, true, true, false, false, false]);
  });

  it("waits for its entry to be offered again, or listed", () => {
    expect([
      canSignInAgain(suite, { offered: false }, member),
      canSignInAgain(suite, { offered: false }, admin),
      canSignInAgain(suite, undefined, admin),
    ]).toStrictEqual([false, false, false]);
  });

  it("is a shared connection's for admins alone", () => {
    const shared: Shown = { ...suite, scope: "shared" };
    const loginShared: Shown = { source: "native", scope: "shared" };
    expect([
      canSignInAgain(shared, offered, member),
      canSignInAgain(shared, offered, admin),
      canSignInAgain(loginShared, typed, member),
      canSignInAgain(loginShared, typed, admin),
    ]).toStrictEqual([false, true, false, true]);
  });
});
