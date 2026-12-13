import { guestRole } from "@grasp-os/shared/roles";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { workspace } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { mockIdp } from "./idp.ts";
import { connectorConnection } from "./mail-connection.ts";
import { openRpc, outcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// What a person chose for their Home (home-rpc.ts, workspace.ts
// `homePreferences`), kept in their own Workspace object. The ways it can
// fail, attacks included, first:
//
// - Someone reads or writes another person's choices: by a call that names
//   a person, a field more in what they save, or a core caller handing
//   one person's ID to another's object (a forged owner).
// - Someone chooses a connection they can't use (another person's own),
//   so whatever reads the choices later reads it for them.
// - A connection they lost since (disconnected, gone) still reads as
//   chosen; or, when what they can use can't be read, everything they
//   once chose does.
// - A window that read the choices before another saved overwrites the
//   newer ones, or an undo widens what was narrowed since (a stale save).
// - Choices of any shape kept, or kept ones no longer readable read as
//   more than was chosen.
// - What they chose outlives their erasure.
// - A guest, or a session that expired, reads or writes any of it.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 60_000 };

const none = { enabledConnectionIds: [], focusRules: [], muteRules: [] };

/** A connector connection, `owner`'s own or, without one, the company's. */
const connection = async (owner?: string): Promise<string> => {
  const { id } = await connectorConnection([], owner);
  return id;
};

/** Ends connection `id` in connect, as a disconnect does. */
const disconnected = async (id: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET status = 'disconnected' WHERE id = ?")
    .bind(id)
    .run();
};

describe("a person's Home choices", slow, () => {
  it("are none until saved, then theirs on every connection, and nobody else's", async () => {
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const mine = await connection(me.userId);
    const shared = await connection();

    const first = await me.api.home.preferences();
    const saved = await me.api.home.setPreferences(
      {
        enabledConnectionIds: [mine, shared],
        focusRules: ["Invoices"],
        muteRules: ["Newsletters"],
      },
      0
    );
    const { core } = await openRpc(me.session);

    expect({
      first,
      saved,
      elsewhere: await core.authenticate().home.preferences(),
      theirs: await other.api.home.preferences(),
    }).toStrictEqual({
      first: { preferences: none, version: 0 },
      saved: {
        preferences: {
          enabledConnectionIds: [mine, shared],
          focusRules: ["Invoices"],
          muteRules: ["Newsletters"],
        },
        version: 1,
      },
      elsewhere: saved,
      theirs: { preferences: none, version: 0 },
    });
  });

  it("refuse another person's connection, a person named in what is saved, and a forged owner", async () => {
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const theirs = await connection(other.userId);
    await other.api.home.setPreferences({ ...none, focusRules: ["Theirs"] }, 0);

    const refused = {
      theirConnection: await outcome(
        me.api.home.setPreferences(
          { ...none, enabledConnectionIds: [theirs] },
          0
        )
      ),
      named: await outcome(
        me.api.home.setPreferences(
          // SAFETY: what a page could send, not what the type allows: core
          // checks it at the boundary.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          { ...none, userId: other.userId } as never,
          1
        )
      ),
      // Core handing one person's ID to another's object.
      forgedRead: await outcome(
        workspace(env, personalWorkspaceId(me.userId)).homePreferences(
          other.userId
        )
      ),
      forgedSave: await outcome(
        workspace(env, personalWorkspaceId(me.userId)).saveHomePreferences(
          other.userId,
          none,
          1
        )
      ),
    };

    expect({
      refused,
      mine: await me.api.home.preferences(),
      theirs: await other.api.home.preferences(),
    }).toStrictEqual({
      refused: {
        theirConnection: "home.connection_not_accessible",
        named: "home.invalid_preferences",
        forgedRead: "auth.unauthenticated",
        forgedSave: "auth.unauthenticated",
      },
      mine: { preferences: none, version: 0 },
      theirs: {
        preferences: { ...none, focusRules: ["Theirs"] },
        version: 1,
      },
    });
  });

  it("leave out a connection they lost when read, and refuse to save it again", async () => {
    const me = await signedInApi(idp, "user");
    const kept = await connection(me.userId);
    const lost = await connection(me.userId);
    const lostShared = await connection();
    await me.api.home.setPreferences(
      { ...none, enabledConnectionIds: [kept, lost, lostShared] },
      0
    );

    await disconnected(lost);
    await disconnected(lostShared);
    const read = await me.api.home.preferences();

    expect({
      read,
      again: await outcome(
        me.api.home.setPreferences(
          { ...none, enabledConnectionIds: [kept, lost] },
          read.version
        )
      ),
    }).toStrictEqual({
      read: {
        preferences: { ...none, enabledConnectionIds: [kept] },
        version: 1,
      },
      again: "home.connection_not_accessible",
    });
  });

  it("refuse a stale save, and an undo over newer choices", async () => {
    const me = await signedInApi(idp, "user");
    const tab = await openRpc(me.session);
    const other = tab.core.authenticate();
    const first = await me.api.home.setPreferences(
      { ...none, focusRules: ["Invoices"] },
      0
    );
    // Another window saves on top.
    const second = await other.home.setPreferences(
      { ...none, focusRules: ["Invoices", "Contracts"] },
      first.version
    );

    expect({
      stale: await outcome(
        me.api.home.setPreferences(
          { ...none, focusRules: ["Hiring"] },
          first.version
        )
      ),
      firstAgain: await outcome(
        me.api.home.setPreferences({ ...none, muteRules: ["News"] }, 0)
      ),
      kept: await me.api.home.preferences(),
    }).toStrictEqual({
      stale: "home.preferences_changed",
      firstAgain: "home.preferences_changed",
      kept: second,
    });
  });

  it("keep only choices of the shape Home takes, and refuse ones no longer readable", async () => {
    const me = await signedInApi(idp, "user");
    const tooMany = Array.from({ length: 21 }, (_, n) => `Topic ${n}`);
    const refused = await Promise.all(
      [
        { ...none, focusRules: tooMany },
        { ...none, focusRules: ["a".repeat(201)] },
        { ...none, focusRules: ["Invoices", "invoices"] },
        { ...none, muteRules: [" "] },
        { ...none, enabledConnectionIds: ["x", "x"] },
        { enabledConnectionIds: [], focusRules: [] },
        null,
      ].map(
        async (preferences) =>
          await outcome(
            // SAFETY: what a page could send, not what the type allows.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            me.api.home.setPreferences(preferences as never, 0)
          )
      )
    );
    const badVersions = await Promise.all(
      [-1, 0.5, "1", null].map(
        async (version) =>
          await outcome(
            // SAFETY: as above.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            me.api.home.setPreferences(none, version as never)
          )
      )
    );
    await me.api.home.setPreferences({ ...none, focusRules: ["Kept"] }, 0);
    await runInDurableObject(
      workspace(env, personalWorkspaceId(me.userId)),
      (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE home_preferences SET enabled_connection_ids = '{not json'"
        );
      }
    );

    expect({
      refused: new Set(refused),
      badVersions: new Set(badVersions),
      unreadable: await outcome(me.api.home.preferences()),
    }).toStrictEqual({
      refused: new Set(["home.invalid_preferences"]),
      badVersions: new Set(["home.invalid_preferences"]),
      unreadable: "home.invalid_preferences",
    });
  });

  it("go with their erasure", async () => {
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    await me.api.home.setPreferences(
      {
        ...none,
        enabledConnectionIds: [await connection(me.userId)],
        focusRules: ["Invoices"],
      },
      0
    );
    await admin.api.members.remove(me.userId);

    await admin.api.members.erase(me.userId, String(me.person.name));

    await expect(
      workspace(env, personalWorkspaceId(me.userId)).homePreferences(me.userId)
    ).resolves.toStrictEqual({ preferences: none, version: 0 });
  });

  it("are refused to a guest and to an expired session", async () => {
    const guest = await signedInApi(idp, "user");
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(guestRole, guest.userId)
      .run();
    const { core: guestCore } = await openRpc(guest.session);
    const guestApi = guestCore.authenticate();
    const expired = await signedInApi(idp, "user");
    await expired.api.home.setPreferences({ ...none, focusRules: ["Mine"] }, 0);
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1000, expired.userId)
      .run();
    const { core: expiredCore } = await openRpc(expired.session);
    const expiredApi = expiredCore.authenticate();

    expect({
      guestRead: await outcome(guestApi.home.preferences()),
      guestSave: await outcome(guestApi.home.setPreferences(none, 0)),
      expiredRead: await outcome(expiredApi.home.preferences()),
      expiredSave: await outcome(
        expiredApi.home.setPreferences({ ...none, focusRules: ["Other"] }, 1)
      ),
      kept: await workspace(
        env,
        personalWorkspaceId(expired.userId)
      ).homePreferences(expired.userId),
    }).toStrictEqual({
      guestRead: "auth.unauthenticated",
      guestSave: "auth.unauthenticated",
      expiredRead: "auth.unauthenticated",
      expiredSave: "auth.unauthenticated",
      kept: {
        preferences: { ...none, focusRules: ["Mine"] },
        version: 1,
      },
    });
  });
});
