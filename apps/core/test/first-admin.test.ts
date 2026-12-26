import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import type { Claims } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  entraPerson,
  openRpc,
  outcome,
  signIn,
  signedIn,
  staffPerson,
  whoami,
  withSignIn,
} from "./sign-in.ts";

// The company's first admin (joining.ts `restoreAdmin`). Once the company has
// an admin it always keeps one (migration 0318), but its people may join
// before any admin does, while its gate is open, and its config may then
// name one of them, who joined as a user. Each test file starts with an
// empty database, so this one journey starts with a company nobody has
// joined yet, and no other test here may make an admin before it.

const idp = mockIdp();

/** How many admins the company has. */
const admins = async (): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS count FROM members WHERE role = 'admin'"
  ).first<{ count: number }>();
  return row?.count ?? 0;
};

/** Signs `person` in while the config names them an admin: their session, if any. */
const signedInAsConfigured = async (person: Claims) =>
  await signIn(idp, "microsoft", person, {
    coreEnv: withSignIn({ admins: [person.email] }),
  });

describe("the company's first admin", () => {
  it("is whoever its config names once they sign in, though they joined before as anyone: recorded, never without a record, and never someone removed", async () => {
    // Three people join while nobody is an admin: users, all of them.
    const [first, second, removed] = [
      entraPerson(acmeTenant),
      entraPerson(acmeTenant),
      entraPerson(acmeTenant),
    ];
    await signedIn(idp, "microsoft", first);
    await signedIn(idp, "microsoft", second);
    const { userId: removedId } = await whoami(
      await signedIn(idp, "microsoft", removed)
    );
    // Grasp's staff, admins here but never members, remove one of them.
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    await core.authenticate().members.remove(removedId);

    const removedComesBack = await signedInAsConfigured(removed);
    // A restore that can't be audited doesn't happen: the audit outbox
    // refuses every write while it runs.
    await env.DB.prepare(
      "CREATE TRIGGER audit_outbox_down BEFORE INSERT ON audit_outbox BEGIN SELECT RAISE(ABORT, 'outbox down'); END"
    ).run();
    try {
      await outcome(signedInAsConfigured(first));
    } finally {
      await env.DB.prepare("DROP TRIGGER audit_outbox_down").run();
    }
    const beforeRecorded = await admins();
    let restored: string | undefined;
    const audited = await auditedDuring(async () => {
      ({ session: restored } = await signedInAsConfigured(first));
    });
    // An admin now: the next one the config names stays as they joined.
    const { session: secondAgain } = await signedInAsConfigured(second);
    const [firstNow, secondNow] = await Promise.all([
      whoami(restored),
      whoami(secondAgain),
    ]);

    expect({
      removedComesBack: removedComesBack.session,
      beforeRecorded,
      first: firstNow.role,
      second: secondNow.role,
      admins: await admins(),
      recorded: audited.filter(
        ({ action, detail }) =>
          action === "member.role.updated" && detail?.reason === "no_admin_left"
      ).length,
    }).toStrictEqual({
      removedComesBack: undefined,
      beforeRecorded: 0,
      first: "admin",
      second: "user",
      admins: 1,
      recorded: 1,
    });
  });
});
