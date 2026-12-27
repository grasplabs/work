import { env } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { openTo } from "../src/apps/settings.ts";
import { activeMember, organizationId } from "../src/auth/membership-sql.ts";
import {
  appMembers,
  apps,
  members,
  teamMembers,
  teams,
} from "../src/db/core/schema.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";

// The membership conditions every role check builds on (membership-sql.ts
// `activeMember`, apps/settings.ts `openTo`), given a column of the very
// table they read: a query on `members` asking which of its own rows are
// active admins, or one on `apps`, `app_members` or `team_members` asking
// whose person may open an App.
// Unaliased, the helper's own read would take the caller's column for its
// own row, and the condition would hold for every row once one qualifies.

const idp = mockIdp();

describe(
  "the membership conditions, on a caller's own table",
  { timeout: 60_000 },
  () => {
    it("judge each of a caller's members rows by its own member, never by any other's", async () => {
      const [admin, user, removed] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      // Removed while its membership row still stands, as between a
      // removal's ban and the batch after it.
      await env.DB.prepare(
        "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ? WHERE id = ?"
      )
        .bind(Date.now(), removed.userId)
        .run();
      const rows = await drizzle(env.DB)
        .select({ userId: members.userId })
        .from(members)
        .where(
          and(
            eq(members.organizationId, organizationId),
            inArray(members.userId, [
              admin.userId,
              user.userId,
              removed.userId,
            ]),
            activeMember(env, members.userId, ["admin"])
          )
        );

      expect(rows.map(({ userId }) => userId)).toStrictEqual([admin.userId]);
    });

    it("judge each of a caller's apps rows by its own owner, never by any other's", async () => {
      const [owner, stranger] = await Promise.all([
        signedInApi(idp, "builder"),
        signedInApi(idp, "builder"),
      ]);
      const { id: mine } = await owner.api.apps.create({ name: "Mine" });
      const { id: theirs } = await stranger.api.apps.create({ name: "Theirs" });
      // Whose owner may open `mine`: its own owner, not the other App's.
      const rows = await drizzle(env.DB)
        .select({ id: apps.id })
        .from(apps)
        .where(
          and(inArray(apps.id, [mine, theirs]), openTo(env, apps.ownerId, mine))
        );

      expect(rows.map(({ id }) => id)).toStrictEqual([mine]);
    });

    it("judge each of a caller's app_members rows by its own person, never by any other's", async () => {
      const [owner, shared, unrelated] = await Promise.all([
        signedInApi(idp, "builder"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const { id: mine } = await owner.api.apps.create({ name: "Mine" });
      const { id: theirs } = await owner.api.apps.create({ name: "Theirs" });
      const db = drizzle(env.DB);
      const share = {
        memberType: "person" as const,
        role: "user" as const,
        addedBy: owner.userId,
        addedAt: new Date(),
      };
      // `mine` is shared with one person; the other has a share of another App.
      await db.insert(appMembers).values([
        { ...share, appId: mine, memberId: shared.userId },
        { ...share, appId: theirs, memberId: unrelated.userId },
      ]);
      const rows = await db
        .select({ memberId: appMembers.memberId })
        .from(appMembers)
        .where(
          and(
            inArray(appMembers.memberId, [shared.userId, unrelated.userId]),
            openTo(env, appMembers.memberId, mine)
          )
        );

      expect(rows.map(({ memberId }) => memberId)).toStrictEqual([
        shared.userId,
      ]);
    });

    it("judge each of a caller's team_members rows by its own person, never by any other's", async () => {
      const [owner, inTeam, unrelated] = await Promise.all([
        signedInApi(idp, "builder"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const { id: mine } = await owner.api.apps.create({ name: "Mine" });
      const db = drizzle(env.DB);
      const now = new Date();
      const [team, other] = [crypto.randomUUID(), crypto.randomUUID()];
      await db.insert(teams).values([
        { id: team, name: "Shared", organizationId, createdAt: now },
        { id: other, name: "Other", organizationId, createdAt: now },
      ]);
      // `mine` is shared with one team; the other person is in another.
      await db.insert(teamMembers).values([
        { id: crypto.randomUUID(), teamId: team, userId: inTeam.userId },
        { id: crypto.randomUUID(), teamId: other, userId: unrelated.userId },
      ]);
      await db.insert(appMembers).values({
        appId: mine,
        memberType: "team",
        memberId: team,
        role: "user",
        addedBy: owner.userId,
        addedAt: now,
      });
      const rows = await db
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(
          and(
            inArray(teamMembers.userId, [inTeam.userId, unrelated.userId]),
            openTo(env, teamMembers.userId, mine)
          )
        );

      expect(rows.map(({ userId }) => userId)).toStrictEqual([inTeam.userId]);
    });
  }
);
