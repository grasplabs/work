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
const login = {
  offered: true,
  login: { fields: ["user", "password"], account: "user" },
};

describe("signing in again to a connection", () => {
  it("is for a suite's connection, a login app's or a connector's, never another native one's or a Composio connection's", () => {
    const shown: [Shown, typeof offered | typeof login][] = [
      [suite, offered],
      [{ source: "connector", scope: "personal" }, offered],
      [{ source: "native", scope: "shared" }, login],
      // A native connection connect doesn't mark as a suite's, whose entry
      // takes no login: a suite's read-only admin connection, the HR
      // platform's, or an app that signs in with an API key.
      [{ source: "native", scope: "personal" }, offered],
      [{ source: "composio", scope: "personal" }, offered],
    ];
    expect(
      shown.map(([connection, entry]) =>
        canSignInAgain(connection, entry, admin)
      )
    ).toStrictEqual([true, true, true, false, false]);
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
      canSignInAgain(loginShared, login, member),
      canSignInAgain(loginShared, login, admin),
    ]).toStrictEqual([false, true, false, true]);
  });
});
