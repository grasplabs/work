import { describe, expect, it } from "vite-plus/test";

import { canSignInAgain } from "../src/connect.ts";
import type { ListedConnection } from "../src/connect.ts";

// Who may sign in again to a connection whose access ran out: core lists
// it as waiting on them (waiting-rpc.ts) and the web offers the button by
// this one rule, so neither offers a flow core or connect would refuse.

type Shown = Pick<ListedConnection, "source" | "scope" | "suite">;

const member = { role: "user", staff: false };
const admin = { role: "admin", staff: false };
const staff = { role: "admin", staff: true };

const suite: Shown = { source: "native", scope: "personal", suite: true };

describe("signing in again to a connection", () => {
  it("is for a suite's connection or a connector's, never another native one's, a Composio or an HTTP connection's", () => {
    const shown: Shown[] = [
      suite,
      { source: "connector", scope: "personal" },
      // A native connection connect doesn't mark as a suite's: a suite's
      // read-only admin connection, the HR platform's, or any other.
      { source: "native", scope: "personal" },
      { source: "composio", scope: "personal" },
      { source: "http", scope: "personal" },
    ];
    expect(
      shown.map((connection) => canSignInAgain(connection, true, member))
    ).toStrictEqual([true, true, false, false, false]);
  });

  it("waits for its entry to be offered again", () => {
    expect([
      canSignInAgain(suite, false, member),
      canSignInAgain(suite, false, admin),
    ]).toStrictEqual([false, false]);
  });

  it("is a shared connection's for admins alone, and never Grasp staff's", () => {
    const shared: Shown = { ...suite, scope: "shared" };
    expect([
      canSignInAgain(shared, true, member),
      canSignInAgain(shared, true, admin),
      canSignInAgain(suite, true, staff),
    ]).toStrictEqual([false, true, false]);
  });
});
