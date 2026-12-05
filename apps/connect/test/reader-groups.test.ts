import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { accessTokenFor } from "../src/tokens.ts";
import { connectAccount, ownAccount, someone } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import type { Account } from "./oauth-provider.ts";
import { acmeDomain } from "./provider-config.ts";

// Connect's read of the Google groups a person is in (reader-groups.ts),
// for their reader lists: Cloud Identity asked about the person's address,
// a page at a time, then about each group found, and the address proved
// by Google's userinfo before anything read is kept. Only Google is faked;
// core's source-readers tests cover what core makes of the groups.

const providers = fakeProviders();

const cloudIdentityHost = "cloudidentity.googleapis.com";

/** The account whose groups are read, and the two groups it is in. */
let account: Account | undefined;
const groups = ["team-a@acme.test", "team-b@acme.test"];
/** Cloud Identity's answer to every read, while it gives one. */
let instead: (() => Response) | undefined;

/** The member a `searchDirectGroups` query asks about. */
const memberOf = (url: URL): string =>
  /member_key_id == '(?<member>[^']+)'/u.exec(
    url.searchParams.get("query") ?? ""
  )?.groups?.member ?? "";

const internet = fakeInternet((_request, url) => {
  if (url.hostname === "openidconnect.googleapis.com") {
    return Response.json({
      sub: account?.subject,
      email: account?.email,
      email_verified: true,
      hd: acmeDomain,
    });
  }
  if (url.hostname !== cloudIdentityHost) {
    return Response.json({ error: { code: 404 } }, { status: 404 });
  }
  if (instead !== undefined) {
    return instead();
  }
  // The account is directly in both groups, a page each; the groups in
  // none.
  if (memberOf(url) !== account?.email) {
    return Response.json({});
  }
  const second = url.searchParams.get("pageToken") === "2";
  return Response.json({
    memberships: [{ groupKey: { id: groups[second ? 1 : 0] } }],
    ...(second ? {} : { nextPageToken: "2" }),
  });
});

/** One run of the reads, with `requests` to send. */
const run = async (requests: number): Promise<void> => {
  await exports.default.readReaderGroups({
    requests,
    queries: 1000,
    paused: [],
  });
};

/** The connection's groups, its read under way and its pause, as stored. */
const stored = async (id: string) => {
  const row = await env.DB.prepare(
    "SELECT c.reader_groups AS groups, c.reader_groups_reading AS reading, t.paused_until AS paused FROM connections c JOIN connection_tokens t ON t.connection_id = c.id WHERE c.id = ?"
  )
    .bind(id)
    .first();
  return z
    .object({
      groups: z.string().nullable(),
      reading: z.string().nullable(),
      paused: z.number().nullable(),
    })
    .parse(row);
};

/** A stored JSON column, as data. */
const jsonOf = (text: string | null): unknown =>
  text === null ? null : JSON.parse(text);

/** The requests Cloud Identity was sent. */
const asked = (): number =>
  internet.sent.filter(({ host }) => host === cloudIdentityHost).length;

describe("a person's Google groups", () => {
  beforeEach(() => {
    instead = undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("take Google's rate limit by its reason alone as throttling: the connection pauses, and the read waits for its next renewal, not the next runs", async () => {
    const person = someone();
    account = ownAccount(person, "google");
    const id = await connectAccount(providers, person, account);
    // Google's usual rate limit: a 403 whose reason says so, and no
    // `retry-after`.
    instead = () =>
      Response.json(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            errors: [{ domain: "usageLimits", reason: "rateLimitExceeded" }],
          },
        },
        { status: 403 }
      );
    const limitedAt = Date.now();
    await run(100);
    instead = undefined;
    const rateLimited = await stored(id);
    const before = asked();
    // The runs of the next ten minutes, the pause over after the first.
    for (const at of [30_000, 61_000, 120_000, 600_000]) {
      vi.setSystemTime(limitedAt + at);
      // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock's
      await run(100);
    }
    const askedMeanwhile = asked() - before;
    // Due again once the connection's token is renewed: read from the start.
    await env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    )
      .bind(id)
      .run();
    await accessTokenFor(env, id);
    await run(100);
    const whole = await stored(id);
    expect({
      reading: rateLimited.reading,
      pausedFor:
        rateLimited.paused === null ? null : rateLimited.paused - limitedAt,
      askedMeanwhile,
      // Both pages, then each group.
      askedOnRenewal: asked() - before,
      groups: jsonOf(whole.groups),
    }).toStrictEqual({
      reading: null,
      pausedFor: 60_000,
      askedMeanwhile: 0,
      askedOnRenewal: 4,
      groups,
    });
  });
});
