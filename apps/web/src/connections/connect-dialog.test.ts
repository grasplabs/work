import type { ListedConnection } from "@grasp-os/shared/connections";
import type { Identity } from "@grasp-os/shared/rpc";
import { describe, expect, it } from "vite-plus/test";

import { signInAgainTarget } from "./connect-dialog.tsx";
import type { Integration } from "./integrations.ts";

// Which of an integration's connections its page asks the person to sign in
// to again: never one they can't.

const integration = (
  source: Integration["source"],
  id: string,
  auth?: Integration["auth"]
): Integration => ({
  key: `${source}:${id}`,
  source,
  id,
  name: id,
  categories: [],
  group: "Other",
  auth,
  logo: null,
  toolCount: 1,
  offered: true,
  // A native entry the catalog lists here is a suite's, as connect marks it.
  ...(source === "native" && { suite: true }),
  listed: true,
  connections: [],
});

const someone = (role: Identity["role"]): Identity => ({
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role,
  teams: [],
  staff: false,
  expiresAt: "2026-10-18T00:00:00.000Z",
});

const connection = (
  id: string,
  scope: ListedConnection["scope"],
  status: ListedConnection["status"]
): ListedConnection => ({
  id,
  source: "native",
  provider: "microsoft",
  suite: true,
  name: "Microsoft 365",
  scope,
  status,
  ownerUserId: scope === "personal" ? "me" : null,
  connectedBy: "me",
  connectedByName: "Me",
  accountName: `${id}@acme.test`,
  createdAt: "2026-10-01T00:00:00.000Z",
});

const withConnections = (...connections: ListedConnection[]): Integration => ({
  ...integration("native", "microsoft", "managed"),
  connections,
});

describe("signing in again from an integration's page", () => {
  it("skips an expired shared connection a member can't sign in to again, for their own expired one", () => {
    const page = withConnections(
      connection("shared", "shared", "needs_reauth"),
      connection("mine", "personal", "needs_reauth")
    );
    expect(signInAgainTarget(page, someone("user"))?.id).toBe("mine");
    expect(signInAgainTarget(page, someone("admin"))?.id).toBe("shared");
  });

  it("offers nothing while every connection is active", () => {
    expect(
      signInAgainTarget(
        withConnections(
          connection("shared", "shared", "active"),
          connection("mine", "personal", "active")
        ),
        someone("admin")
      )
    ).toBeUndefined();
  });
});
