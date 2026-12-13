import { defaultLook } from "@grasp-os/shared/backdrop";
import { guestRole } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  whoami,
} from "./sign-in.ts";

// A person's own chat background, kept on their account. The ways it can
// fail, first:
//
// - It staying in one browser: another session of theirs, a new sign-in,
//   not finding it.
// - Someone changing a look not theirs: the call names no one, so it can
//   only be the caller's own; another person's look stays.
// - A look Grasp doesn't offer (a backdrop, pattern or colour it doesn't
//   have, a field more or less, not a look at all) kept, and drawn as
//   nothing on every browser after.
// - A look kept since removed from Grasp's lists: the first is shown, not
//   a broken one.
// - Someone removed since their session was read keeping one; a guest,
//   who reaches only what guest-access.ts opens to them.

const idp = mockIdp();

/** `userId`'s look as stored. */
const stored = async (userId: string): Promise<string | null> =>
  await env.DB.prepare("SELECT backdrop FROM users WHERE id = ?")
    .bind(userId)
    .first<string | null>("backdrop");

describe("a person's own chat background", { timeout: 60_000 }, () => {
  it("is the first until they choose one, then theirs on every session, and no one else's", async () => {
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");

    const first = await me.api.backdrop();
    await me.api.setBackdrop({
      backdrop: "dusk",
      pattern: "grid",
      tone: "lime",
    });
    // The same look again keeps it.
    await me.api.setBackdrop({
      backdrop: "dusk",
      pattern: "grid",
      tone: "lime",
    });
    // Another browser of theirs: a new sign-in, its own connection.
    const elsewhere = await signedIn(idp, "microsoft", me.person);
    const { core } = await openRpc(elsewhere);
    const onAnother = await core.authenticate().backdrop();

    expect({
      first,
      onAnother,
      kept: await stored(me.userId),
      theirs: await other.api.backdrop(),
      theirsKept: await stored(other.userId),
    }).toStrictEqual({
      first: defaultLook,
      onAnother: { backdrop: "dusk", pattern: "grid", tone: "lime" },
      kept: "dusk:grid:lime",
      theirs: defaultLook,
      theirsKept: null,
    });
  });

  it("takes only a look Grasp offers, and keeps the one before", async () => {
    const me = await signedInApi(idp, "user");
    await me.api.setBackdrop({ backdrop: "wave", pattern: "mix", tone: "ink" });
    const refused = await Promise.all(
      [
        { backdrop: "lava", pattern: "bayer", tone: "aurora" },
        { ...defaultLook, backdrop: "https://example.com/image.jpg" },
        { ...defaultLook, backdrop: "a".repeat(4096) },
        { ...defaultLook, userId: "another-person" },
        { backdrop: "dusk", pattern: "stripes", tone: "aurora" },
        { backdrop: "dusk", pattern: "bayer", tone: "red" },
        { backdrop: "dusk", pattern: "bayer" },
        { backdrop: "dusk", pattern: "bayer", tone: "lime", extra: true },
        { backdrop: "dusk:bayer:lime", pattern: "bayer", tone: "lime" },
        "dusk:bayer:lime",
        null,
      ].map(
        async (look) =>
          // SAFETY: what a caller could send over the wire, not what the
          // type allows: core checks it at the boundary.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          await outcome(me.api.setBackdrop(look as never))
      )
    );

    expect({
      refused: new Set(refused),
      kept: await stored(me.userId),
      read: await me.api.backdrop(),
    }).toStrictEqual({
      refused: new Set(["member.backdrop_invalid"]),
      kept: "wave:mix:ink",
      read: { backdrop: "wave", pattern: "mix", tone: "ink" },
    });
  });

  it("reads a look Grasp no longer offers as the first", async () => {
    const me = await signedInApi(idp, "user");
    await env.DB.prepare("UPDATE users SET backdrop = ? WHERE id = ?")
      .bind("lava:bayer:aurora", me.userId)
      .run();

    await expect(me.api.backdrop()).resolves.toStrictEqual(defaultLook);
  });

  it("is Grasp staff's own too", async () => {
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await whoami(staffSession);
    const { core } = await openRpc(staffSession);
    const api = core.authenticate();
    await api.setBackdrop({
      backdrop: "fuji",
      pattern: "bayer",
      tone: "aurora",
    });

    expect({
      read: await api.backdrop(),
      kept: await stored(staff.userId),
    }).toStrictEqual({
      read: { backdrop: "fuji", pattern: "bayer", tone: "aurora" },
      kept: "fuji:bayer:aurora",
    });
  });

  it("is refused to a member removed since their session was read, and to a guest", async () => {
    const me = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const guest = await signedInApi(idp, "user");
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(guestRole, guest.userId)
      .run();
    const { core: guestCore } = await openRpc(guest.session);
    const guestApi = guestCore.authenticate();
    const look = { backdrop: "dots", pattern: "grid", tone: "mint" } as const;

    // Their connection reads who they are now, and holds that reading on
    // a held clock, so the call below is answered from it, removed or not.
    await me.api.whoami();
    vi.useFakeTimers({ toFake: ["Date"] });
    let removed: string;
    let removedRead: string;
    try {
      await admin.api.members.remove(me.userId);
      removedRead = await outcome(me.api.backdrop());
      removed = await outcome(me.api.setBackdrop(look));
    } finally {
      vi.useRealTimers();
    }

    expect({
      removed,
      removedRead,
      guest: await outcome(guestApi.setBackdrop(look)),
      guestRead: await outcome(guestApi.backdrop()),
      kept: [await stored(me.userId), await stored(guest.userId)],
    }).toStrictEqual({
      removed: "auth.unauthenticated",
      removedRead: "auth.unauthenticated",
      guest: "auth.unauthenticated",
      guestRead: "auth.unauthenticated",
      kept: [null, null],
    });
  });
});
