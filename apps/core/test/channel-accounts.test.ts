import {
  channelLinkMs,
  channelLinkPath,
} from "@grasp-os/shared/channel-accounts";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  offerChannelLink,
  personOnChannel,
  sweepChannelLinks,
} from "../src/channels/accounts.ts";
import { stephenReachFor } from "../src/channels/where.ts";
import { slackApp, teamsBot } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
  whoami,
} from "./sign-in.ts";

// Linking a person's chat account to them (Settings › Security). The ways
// it can fail, first: a link that links by being opened (chat apps
// prefetch links), one that links twice, after its time, after a newer
// one, or to a second person; someone linking an account they weren't
// sent, or unlinking another's; a removed person still known on a
// platform; and the platform's id or the secret kept
// where it shouldn't be.

const idp = mockIdp();

/** The address someone signed in with, as their sign-in claimed it. */
const addressOf = (someone: { person: Record<string, unknown> }): string =>
  String(someone.person.email);

/**
 * A Slack account nobody linked, whose address Slack has as `email`, and a
 * link the chat sent it.
 */
const sentLink = async (
  sender: { email?: string; platformUserId?: string; now?: Date } = {}
) => {
  const platformUserId = sender.platformUserId ?? `U${unique()}`;
  const { path, expiresAt } = await offerChannelLink(
    env,
    {
      platform: "slack",
      platformUserId,
      name: "Ada on Slack",
      email: sender.email ?? "ada@acme.test",
    },
    sender.now
  );
  const [, secret = ""] = path.split("#");
  return { platformUserId, path, secret, expiresAt };
};

describe("linking a chat account", { timeout: 60_000 }, () => {
  it("is never Grasp staff's: no link opens or takes for them, and an account under a staff member answers as nobody", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const { userId } = await whoami(session);
    const { core } = await openRpc(session);
    const staff = core.authenticate();
    const { platformUserId, secret } = await sentLink();
    const refused = {
      preview: await outcome(staff.channelAccounts.preview(secret)),
      link: await outcome(staff.channelAccounts.link(secret)),
    };
    // As if one had been kept for them: a chat app's sender is a member's.
    await env.DB.prepare(
      "INSERT INTO channel_accounts (id, platform, platform_user_id, user_id, name, linked_at, linked_how) VALUES (?, 'slack', ?, ?, NULL, ?, 'sign_in_link')"
    )
      .bind(crypto.randomUUID(), platformUserId, userId, Date.now())
      .run();

    expect({
      refused,
      sender: await personOnChannel(env, "slack", platformUserId),
    }).toStrictEqual({
      refused: { preview: "role.forbidden", link: "role.forbidden" },
      sender: null,
    });
  });

  it("links nothing on opening: a preview shows whose it is and leaves it open", async () => {
    const me = await signedInApi(idp, "user");
    const { platformUserId, secret } = await sentLink({ email: addressOf(me) });

    const audited = await auditedDuring(async () => {
      await expect(
        me.api.channelAccounts.preview(secret)
      ).resolves.toMatchObject({
        state: "open",
        offer: {
          platform: "slack",
          platformUserId,
          name: "Ada on Slack",
        },
      });
      await me.api.channelAccounts.preview(secret);
    });

    expect(audited).toStrictEqual([]);
    await expect(me.api.channelAccounts.list()).resolves.toStrictEqual([]);
    await expect(
      personOnChannel(env, "slack", platformUserId)
    ).resolves.toBeNull();
  });

  it("refuse a secret that names no link, changing and recording nothing", async () => {
    const me = await signedInApi(idp, "user");

    const audited = await auditedDuring(async () => {
      const refused = await Promise.all(
        ["", "x".repeat(1000), "A".repeat(43), "not a secret"].map(
          async (secret) => await me.api.channelAccounts.link(secret)
        )
      );
      expect(refused).toStrictEqual(
        Array.from({ length: 4 }, () => ({
          state: "refused",
          reason: "not_found",
        }))
      );
    });

    expect(audited).toStrictEqual([]);
    await expect(me.api.channelAccounts.list()).resolves.toStrictEqual([]);
  });

  it("refuse a link after its time, or once a newer one was sent to the account", async () => {
    const me = await signedInApi(idp, "user");
    const email = addressOf(me);
    const expired = await sentLink({
      email,
      now: new Date(Date.now() - channelLinkMs - 1000),
    });
    const older = await sentLink({ email });
    const newer = await sentLink({
      email,
      platformUserId: older.platformUserId,
    });

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          me.api.channelAccounts.preview(expired.secret),
          me.api.channelAccounts.link(expired.secret),
          me.api.channelAccounts.link(older.secret),
        ])
      ).resolves.toStrictEqual([
        { state: "refused", reason: "expired" },
        { state: "refused", reason: "expired" },
        { state: "refused", reason: "replaced" },
      ]);
    });

    expect(audited).toStrictEqual([]);
    await expect(
      me.api.channelAccounts.link(newer.secret)
    ).resolves.toMatchObject({
      state: "linked",
    });
  });

  it("link once: of two confirmations at once, one links, and the link is used after", async () => {
    const me = await signedInApi(idp, "user");
    const { platformUserId, secret } = await sentLink({ email: addressOf(me) });

    const outcomes = await Promise.all([
      me.api.channelAccounts.link(secret),
      me.api.channelAccounts.link(secret),
    ]);

    expect(outcomes.map(({ state }) => state).toSorted()).toStrictEqual([
      "linked",
      "refused",
    ]);
    await expect(me.api.channelAccounts.link(secret)).resolves.toStrictEqual({
      state: "refused",
      reason: "used",
    });
    await expect(personOnChannel(env, "slack", platformUserId)).resolves.toBe(
      me.userId
    );
  });

  it("open and link for the person signed in with the account's address alone: a forwarded link is one that doesn't exist for anyone else, and says nothing of whose it was", async () => {
    const owner = await signedInApi(idp, "user");
    const colleague = await signedInApi(idp, "admin");
    const { platformUserId, secret } = await sentLink({
      email: addressOf(owner).toUpperCase(),
    });

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          colleague.api.channelAccounts.preview(secret),
          colleague.api.channelAccounts.link(secret),
        ])
      ).resolves.toStrictEqual([
        { state: "refused", reason: "not_found" },
        { state: "refused", reason: "not_found" },
      ]);
    });

    expect(audited).toStrictEqual([]);
    // Slack's spelling of the address is theirs all the same.
    await expect(owner.api.channelAccounts.link(secret)).resolves.toMatchObject(
      { state: "linked" }
    );
    await expect(personOnChannel(env, "slack", platformUserId)).resolves.toBe(
      owner.userId
    );
  });

  it("refuse to link an account someone else has, until they unlink it", async () => {
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const first = await sentLink({ email: addressOf(owner) });
    await owner.api.channelAccounts.link(first.secret);
    // The account's address on Slack is theirs now.
    const second = await sentLink({
      email: addressOf(other),
      platformUserId: first.platformUserId,
    });

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          other.api.channelAccounts.preview(second.secret),
          other.api.channelAccounts.link(second.secret),
        ])
      ).resolves.toStrictEqual([
        { state: "refused", reason: "taken" },
        { state: "refused", reason: "taken" },
      ]);
    });

    expect(audited).toStrictEqual([]);
    await expect(
      personOnChannel(env, "slack", first.platformUserId)
    ).resolves.toBe(owner.userId);
    const [account] = await owner.api.channelAccounts.list();
    await owner.api.channelAccounts.unlink(account?.id ?? "");
    await expect(
      other.api.channelAccounts.link(second.secret)
    ).resolves.toMatchObject({
      state: "linked",
    });
  });

  it("refuse to unlink another person's account, or one that names none", async () => {
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "admin");
    const { secret } = await sentLink({ email: addressOf(owner) });
    await owner.api.channelAccounts.link(secret);
    const [account] = await owner.api.channelAccounts.list();

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          other.api.channelAccounts.unlink(account?.id ?? ""),
          owner.api.channelAccounts.unlink(""),
          owner.api.channelAccounts.unlink("x".repeat(1000)),
          owner.api.channelAccounts.unlink(crypto.randomUUID()),
        ])
      ).resolves.toStrictEqual(Array.from({ length: 4 }, () => "not_found"));
    });

    expect(audited).toStrictEqual([]);
    await expect(owner.api.channelAccounts.list()).resolves.toHaveLength(1);
  });

  it("forget a removed person's accounts, and link none back on a connection checked before the removal", async () => {
    const admin = await signedInApi(idp, "admin");
    const leaves = await signedInApi(idp, "user");
    const { platformUserId, secret } = await sentLink({
      email: addressOf(leaves),
    });
    await leaves.api.channelAccounts.link(secret);
    const later = await sentLink({ email: addressOf(leaves) });
    // Their connection's latest reading still says they are a member.
    await leaves.api.whoami();

    await admin.api.members.remove(leaves.userId);
    const linked = await outcome(leaves.api.channelAccounts.link(later.secret));

    expect(["role.forbidden", "auth.unauthenticated"]).toContain(linked);
    await expect(
      personOnChannel(env, "slack", platformUserId)
    ).resolves.toBeNull();
    const { count } = (await env.DB.prepare(
      "SELECT count(*) AS count FROM channel_accounts WHERE user_id = ?"
    )
      .bind(leaves.userId)
      .first<{ count: number }>()) ?? { count: -1 };
    expect(count).toBe(0);
  });

  it("send no link to a Teams account: Teams people are known by their Entra object id", async () => {
    await expect(
      offerChannelLink(env, {
        platform: "teams",
        platformUserId: `29:${unique()}`,
        name: "Ada on Teams",
        email: "ada@acme.test",
      })
    ).rejects.toThrow("Entra object id");
  });

  it("keep only the hashes of the secret and the address, and never put the platform's id in the audit log", async () => {
    const me = await signedInApi(idp, "user");
    const { platformUserId, secret, path } = await sentLink({
      email: addressOf(me),
      platformUserId: `+4930${unique()}`,
    });

    const audited = await auditedDuring(async () => {
      await me.api.channelAccounts.link(secret);
    });

    expect(path).toBe(`${channelLinkPath}#${secret}`);
    const { results } = await env.DB.prepare(
      "SELECT * FROM channel_links"
    ).all();
    expect(JSON.stringify(results)).not.toContain(secret);
    expect(JSON.stringify(results).toLowerCase()).not.toContain(
      addressOf(me).toLowerCase()
    );
    expect(JSON.stringify(audited)).not.toContain(platformUserId);
    expect(audited).toMatchObject([
      {
        actor: { type: "person", userId: me.userId },
        action: "channel_account.linked",
        target: { type: "channel_account" },
      },
    ]);
  });

  it("delete links a day after they stopped working, used or not, more than D1 binds at once, and keep the rest", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    // More than the 100 values D1 binds to one statement.
    await Promise.all(
      Array.from(
        { length: 120 },
        async () => await sentLink({ now: twoDaysAgo })
      )
    );
    const me = await signedInApi(idp, "user");
    const old = await sentLink({ email: addressOf(me), now: twoDaysAgo });
    const fresh = await sentLink({ email: addressOf(me) });

    await sweepChannelLinks(env, new Date());

    await expect(
      Promise.all([
        me.api.channelAccounts.preview(old.secret),
        me.api.channelAccounts.preview(fresh.secret),
      ])
    ).resolves.toMatchObject([
      { state: "refused", reason: "not_found" },
      { state: "open" },
    ]);
  });
});

describe("a linked chat account", { timeout: 60_000 }, () => {
  it("names its person on that platform alone, and lists for them alone", async () => {
    const me = await signedInApi(idp, "user");
    const someoneElse = await signedInApi(idp, "user");
    const { platformUserId, secret } = await sentLink({ email: addressOf(me) });

    const linked = await me.api.channelAccounts.link(secret);

    expect(linked).toMatchObject({
      state: "linked",
      account: { platform: "slack", platformUserId, name: "Ada on Slack" },
    });
    await expect(personOnChannel(env, "slack", platformUserId)).resolves.toBe(
      me.userId
    );
    await expect(
      personOnChannel(env, "teams", platformUserId)
    ).resolves.toBeNull();
    await expect(someoneElse.api.channelAccounts.list()).resolves.toStrictEqual(
      []
    );
  });

  it("unlinks, audited: the platform account is a stranger again", async () => {
    const me = await signedInApi(idp, "user");
    const { platformUserId, secret } = await sentLink({ email: addressOf(me) });
    await me.api.channelAccounts.link(secret);
    const [account] = await me.api.channelAccounts.list();

    const audited = await auditedDuring(async () => {
      await expect(
        me.api.channelAccounts.unlink(account?.id ?? "")
      ).resolves.toBe("unlinked");
    });

    expect(audited).toStrictEqual([
      expect.objectContaining({
        action: "channel_account.unlinked",
        target: { type: "channel_account", id: account?.id },
      }),
    ]);
    await expect(
      personOnChannel(env, "slack", platformUserId)
    ).resolves.toBeNull();
    await expect(me.api.channelAccounts.list()).resolves.toStrictEqual([]);
  });
});

describe("where to reach Stephen", { timeout: 60_000 }, () => {
  it("lists each chat app set up, with only what the app shows anyone", async () => {
    const me = await signedInApi(idp, "user");

    const reach = await me.api.channelAccounts.reach();

    expect(reach).toStrictEqual([
      {
        platform: "teams",
        href: `https://teams.microsoft.com/l/chat/0/0?users=28:${teamsBot.id}`,
      },
      { platform: "slack", href: null },
    ]);
    expect(JSON.stringify(reach)).not.toContain(slackApp.signingSecret);
  });

  it("leaves out an app that isn't set up", async () => {
    const me = await signedInApi(idp, "user");

    const reach = await stephenReachFor(
      { ...env, SLACK_SIGNING_SECRET: "" },
      me.userId
    );

    expect(reach).toStrictEqual([
      expect.objectContaining({ platform: "teams" }),
    ]);
  });

  it("leaves out an app Stephen doesn't answer them in, and every one while he is off", async () => {
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    // A team of nobody: the person isn't in it.
    const team = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    )
      .bind(team, Date.now())
      .run();
    try {
      await admin.api.connections.setStephenPlace(
        "slack",
        { who: "teams", teams: [team] },
        true
      );
      const narrowed = await me.api.channelAccounts.reach();
      await admin.api.connections.setStephenReach(false, { who: "everyone" });
      const off = await me.api.channelAccounts.reach();

      expect({
        narrowed: narrowed.map(({ platform }) => platform),
        off,
      }).toStrictEqual({
        narrowed: ["teams"],
        off: [],
      });
    } finally {
      await admin.api.connections.setStephenReach(true, { who: "everyone" });
      await admin.api.connections.setStephenPlace(
        "slack",
        { who: "asStephen" },
        true
      );
    }
  });
});
