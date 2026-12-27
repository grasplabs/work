import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { revocationsListed } from "@grasp-os/shared/connections";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { givenUpShownMs } from "../src/credentials/revocations-by-hand.ts";
import { owedForMs, stuckAttempts } from "../src/credentials/revocations.ts";
import { connectApp, fakeApps } from "./app-provider.ts";
import {
  auditEvents,
  connectAccount,
  outcome,
  ownAccount,
  runMaintenance,
  someone,
} from "./connect.ts";
import { sampleOAuthAuthHost } from "./fixtures/sample-oauth-connector.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The revokes at a provider connect couldn't make, shown to the company's
// admins to make by hand (GRA-1197), from its threat model first:
// - a list that tells more than it must: a personal connection's account,
//   a token, anything a connection read;
// - someone else reading it, or Grasp's staff reading it unseen;
// - alert fatigue: a revoke listed on its first failed try, or one given
//   up listed for ever;
// - cutting live access: a revoke listed whose grant a connection holds
//   again, which removing by hand would end.

const providers = fakeProviders();
const apps = fakeApps();
const audit = auditEvents();

const revokeAt = `https://${sampleOAuthAuthHost}/oauth/revoke`;

/** The app's revocation endpoint, down for good. */
const providerDown = () => {
  const through =
    vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { url } = new Request(input, init);
    return url.startsWith(revokeAt)
      ? new Response("Down", { status: 503 })
      : await through(input, init);
  });
};

/** A connection of the app for `person`, disconnected while its revoke failed. */
const owedFor = async (
  person: ConnectionPerson,
  scope: "personal" | "shared" = "personal"
) => {
  const account = apps.account("sample-oauth", person.email);
  const connectionId = await connectApp(apps, person, account, scope);
  const refreshToken =
    apps.issued.findLast((token) => token.startsWith("app-refresh-")) ?? "";
  providerDown();
  await exports.default.disconnect({ person, connectionId });
  return { account, connectionId, refreshToken };
};

/** Connection `id`'s owed revoke, failed `attempts` times. */
const failed = async (id: string, attempts: number): Promise<void> => {
  await env.DB.prepare(
    "UPDATE token_revocations SET attempts = ?, retry_at = ? WHERE connection_id = ?"
  )
    .bind(attempts, Date.now() + 60 * 60 * 1000, id)
    .run();
};

/** Connection `id`'s owed revoke, owed so long it is given up. */
const giveUp = async (id: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE token_revocations SET created_at = ?, retry_at = 0 WHERE connection_id = ?"
  )
    .bind(Date.now() - owedForMs - 1000, id)
    .run();
  const logged = vi.spyOn(console, "error").mockReturnValue();
  await runMaintenance();
  logged.mockRestore();
};

/** What an admin is shown for connection `id`. */
const shownFor = async (id: string) => {
  const listed = await exports.default.revocationsByHand({
    person: someone("admin"),
  });
  return listed.filter(({ connectionId }) => connectionId === id);
};

describe("the revokes to make by hand", () => {
  it("lists a revoke only once it is stuck, a personal connection by its owner, never its account", async () => {
    const person = someone();
    const { account, connectionId, refreshToken } = await owedFor(person);

    await failed(connectionId, stuckAttempts - 1);
    const early = await shownFor(connectionId);
    await failed(connectionId, stuckAttempts);
    const stuck = await shownFor(connectionId);
    const told = JSON.stringify(stuck);

    expect({
      early,
      stuck,
      named: [account.email, account.name, account.id, refreshToken].some(
        (secret) => secret !== undefined && told.includes(secret)
      ),
    }).toMatchObject({
      early: [],
      stuck: [
        {
          connectionId,
          provider: "sample-oauth",
          scope: "personal",
          state: "stuck",
          owedFor: "disconnected",
          attempts: stuckAttempts,
          givenUpAt: null,
          accountName: null,
          ownerUserId: person.userId,
        },
      ],
      named: false,
    });
  });

  it("names a shared connection by its account, as admins see it on Connectors", async () => {
    const admin = someone("admin");
    const { account, connectionId } = await owedFor(admin, "shared");
    await failed(connectionId, stuckAttempts);

    await expect(shownFor(connectionId)).resolves.toMatchObject([
      { scope: "shared", accountName: account.name, ownerUserId: null },
    ]);
  });

  it("says where the account's owner removes the access by hand, as the app's sign-in declares it", async () => {
    const { connectionId } = await owedFor(someone());
    await failed(connectionId, stuckAttempts);

    await expect(shownFor(connectionId)).resolves.toMatchObject([
      { revokeByHand: `https://${sampleOAuthAuthHost}/account/apps` },
    ]);
  });

  it("keeps a revoke given up listed, with nothing to revoke with, and forgets it once it has been for long enough", async () => {
    const person = someone();
    const { connectionId } = await owedFor(person);
    await env.DB.prepare(
      "UPDATE token_revocations SET created_at = ?, retry_at = 0 WHERE connection_id = ?"
    )
      .bind(Date.now() - owedForMs - 1000, connectionId)
      .run();
    const logged = vi.spyOn(console, "error").mockReturnValue();
    await runMaintenance();
    logged.mockRestore();

    const givenUp = await shownFor(connectionId);
    const kept = await env.DB.prepare(
      "SELECT count(*) AS n FROM token_revocations WHERE connection_id = ?"
    )
      .bind(connectionId)
      .first<number>("n");
    await env.DB.prepare(
      "UPDATE given_up_revocations SET given_up_at = ? WHERE connection_id = ?"
    )
      .bind(Date.now() - givenUpShownMs - 1000, connectionId)
      .run();
    await runMaintenance();

    expect({
      givenUp,
      dated: typeof givenUp[0]?.givenUpAt,
      kept,
      later: await shownFor(connectionId),
    }).toMatchObject({
      givenUp: [
        {
          state: "given_up",
          reason: "expired",
        },
      ],
      dated: "string",
      kept: 0,
      later: [],
    });
  });

  it.for(["stuck", "given_up"] as const)(
    "leaves out a %s revoke at Google once the account is connected again, whatever its scope, its grant being the account's",
    async (state) => {
      const admin = someone("admin");
      const account = ownAccount(admin, "google");
      const personal = await connectAccount(providers, admin, account);
      providers.state.revoke = async () =>
        await Promise.resolve(new Response(null, { status: 503 }));
      await exports.default.disconnect({
        person: admin,
        connectionId: personal,
      });
      await (state === "stuck"
        ? failed(personal, stuckAttempts)
        : giveUp(personal));
      const before = await shownFor(personal);

      await connectAccount(providers, admin, account, { scope: "shared" });

      expect({
        before: before.map((each) => each.state),
        after: await shownFor(personal),
      }).toStrictEqual({ before: [state], after: [] });
    }
  );

  it("still lists one to make by hand behind more than a list's worth of older ones whose grant is in use again", async () => {
    const admin = someone("admin");
    const live = await connectAccount(
      providers,
      admin,
      ownAccount(admin, "google")
    );
    const held = await env.DB.prepare(
      "SELECT account_id AS accountId FROM connections WHERE id = ?"
    )
      .bind(live)
      .first<{ accountId: string }>();
    // Older revokes of the same Google account, connected again since: the
    // grant they would end is the live connection's.
    const day = 24 * 60 * 60 * 1000;
    const older = Array.from({ length: revocationsListed + 5 }, (_, index) => ({
      id: `old-${crypto.randomUUID()}`,
      at: Date.now() - 2 * day + index,
    }));
    await env.DB.batch(
      older.flatMap(({ id, at }) => [
        env.DB.prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'disconnected', 'native', 'google-workspace', ?, ?, ?)"
        ).bind(id, admin.userId, held?.accountId ?? "", at, at),
        env.DB.prepare(
          "INSERT INTO token_revocations (id, connection_id, sealed, reason, attempts, retry_at, created_at) VALUES (?, ?, 'sealed', 'disconnected', ?, ?, ?)"
        ).bind(crypto.randomUUID(), id, stuckAttempts, Date.now() + day, at),
      ])
    );
    const { connectionId } = await owedFor(someone());
    await failed(connectionId, stuckAttempts);

    const listed = await exports.default.revocationsByHand({ person: admin });

    expect({
      real: listed.some((each) => each.connectionId === connectionId),
      inUse: listed.filter(({ connectionId: id }) => id.startsWith("old-")),
    }).toStrictEqual({ real: true, inUse: [] });
  });

  it("leaves out a stuck revoke whose token the app handed the account again when it connected again", async () => {
    const person = someone();
    apps.options.sameRefreshToken = true;
    const { account, connectionId } = await owedFor(person);
    await failed(connectionId, stuckAttempts);
    const before = await shownFor(connectionId);

    await connectApp(apps, person, account);

    expect({
      before: before.length,
      after: await shownFor(connectionId),
    }).toStrictEqual({ before: 1, after: [] });
  });

  it("is for the company's admins, each read by Grasp's staff on record; anyone else is refused, on record", async () => {
    const person = someone();
    const { connectionId } = await owedFor(person);
    await failed(connectionId, stuckAttempts);
    const staff = { ...someone("admin"), staff: true };

    const builder = await outcome(
      exports.default.revocationsByHand({ person: someone("builder") })
    );
    const seenByStaff = await exports.default.revocationsByHand({
      person: staff,
    });
    const recorded = await audit.events();

    expect({
      builder,
      staff: seenByStaff.some((each) => each.connectionId === connectionId),
      refused: recorded.some(
        ({ action, detail }) =>
          action === "connection.revocations.viewed" &&
          detail.outcome === "refused" &&
          detail.reason === "role.forbidden"
      ),
      viewed: recorded
        .filter(
          ({ action, detail }) =>
            action === "connection.revocations.viewed" &&
            detail.outcome !== "refused"
        )
        .map(({ actor }) => actor),
    }).toMatchObject({
      builder: "role.forbidden",
      staff: true,
      refused: true,
      viewed: [{ type: "staff", userId: staff.userId }],
    });
  });
});
