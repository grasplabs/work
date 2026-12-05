import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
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
/**
 * Cloud Identity's answer instead to the asks `asks` names, in order: the
 * account's second page (`page 2`), or a group by its address. An ask
 * the first of them names is answered so, and drops it.
 */
let refusing: { asks: string[]; answer: () => Response } | undefined;
/** What happens at Cloud Identity's first ask, before it answers. */
let meanwhile: (() => Promise<void>) | undefined;

/** Google's usual rate limit: a 403 whose reason says so, and no `retry-after`. */
const rateLimitByReason = (): Response =>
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

/** The member a `searchDirectGroups` query asks about. */
const memberOf = (url: URL): string =>
  /member_key_id == '(?<member>[^']+)'/u.exec(
    url.searchParams.get("query") ?? ""
  )?.groups?.member ?? "";

const internet = fakeInternet(async (_request, url) => {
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
  if (meanwhile !== undefined) {
    const before = meanwhile;
    meanwhile = undefined;
    await before();
  }
  const member = memberOf(url);
  const second = url.searchParams.get("pageToken") === "2";
  const ask = member === account?.email && second ? "page 2" : member;
  if (refusing !== undefined && refusing.asks[0] === ask) {
    refusing.asks.shift();
    return refusing.answer();
  }
  // The account is directly in both groups, a page each; the groups in
  // none.
  if (member !== account?.email) {
    return Response.json({});
  }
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

/**
 * The connection's groups and when their read began, its read under way,
 * when a turn was last taken, and its pause, as stored.
 */
const stored = async (id: string) => {
  const row = await env.DB.prepare(
    "SELECT c.reader_groups AS groups, c.reader_groups_at AS groupsAt, c.reader_groups_reading AS reading, c.reader_groups_tried_at AS triedAt, t.paused_until AS paused FROM connections c JOIN connection_tokens t ON t.connection_id = c.id WHERE c.id = ?"
  )
    .bind(id)
    .first();
  return z
    .object({
      groups: z.string().nullable(),
      groupsAt: z.number().nullable(),
      reading: z.string().nullable(),
      triedAt: z.number().nullable(),
      paused: z.number().nullable(),
    })
    .parse(row);
};

/** A stored JSON column, as data. */
const jsonOf = (text: string | null): unknown =>
  text === null ? null : JSON.parse(text);

/** Where a stored read under way stands, and how often it was rate limited in a row. */
const whereOf = (text: string | null) =>
  z
    .object({
      found: z.array(z.string()),
      page: z.string().nullable(),
      throttled: z.number(),
    })
    .nullable()
    .parse(jsonOf(text));

/** Where a stored read under way stands. */
const positionOf = (text: string | null) =>
  z
    .object({ found: z.array(z.string()), page: z.string().nullable() })
    .nullable()
    .parse(jsonOf(text));

/** The requests Cloud Identity was sent. */
const asked = (): number =>
  internet.sent.filter(({ host }) => host === cloudIdentityHost).length;

/** The account's first pages Cloud Identity was asked for. */
const firstPagesAsked = (): number =>
  internet.sent.filter(({ host, path }) => {
    const url = new URL(path, `https://${host}`);
    return (
      host === cloudIdentityHost &&
      memberOf(url) === account?.email &&
      !url.searchParams.has("pageToken")
    );
  }).length;

/** Renews connection `id`'s access token now, as a call on it would. */
const renew = async (id: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
  )
    .bind(id)
    .run();
  await accessTokenFor(env, id);
};

describe("a person's Google groups", () => {
  beforeEach(() => {
    refusing = undefined;
    meanwhile = undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keep where a rate-limited read stood, try it less often each time Google limits it again, and finish it from there once the limit lifts", async () => {
    const person = someone();
    account = ownAccount(person, "google");
    const id = await connectAccount(providers, person, account);
    // Rate limited by its reason alone: the second page twice, then, once
    // that page is read, the first group.
    refusing = {
      asks: ["page 2", "page 2", groups[0] ?? ""],
      answer: rateLimitByReason,
    };
    const start = Date.now();
    await run(100);
    const first = await stored(id);
    const pausedFor = [first.paused === null ? null : first.paused - start];
    // The clock's runs of the next twenty minutes, a second past each.
    const tries: number[] = [];
    let third: string | null = null;
    for (let minute = 1; minute <= 20; minute += 1) {
      vi.setSystemTime(start + minute * 60_000 + 1000);
      // A renewal while the read waits doesn't hurry it.
      if (minute === 4) {
        // oxlint-disable-next-line no-await-in-loop -- at its minute
        await renew(id);
      }
      const before = asked();
      // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock's
      await run(100);
      if (asked() > before) {
        tries.push(minute);
        // oxlint-disable-next-line no-await-in-loop -- what this try left
        const { paused, reading } = await stored(id);
        if (paused !== null && paused > Date.now()) {
          pausedFor.push(paused - Date.now());
        }
        if (tries.length === 2) {
          third = reading;
        }
      }
    }
    const whole = await stored(id);
    expect({
      first: whereOf(first.reading),
      third: whereOf(third),
      pausedFor,
      tries,
      // The first page once, the second three times, the first group
      // twice, the second once.
      asked: asked(),
      firstPagesAsked: firstPagesAsked(),
      reading: whole.reading,
      groups: jsonOf(whole.groups),
      // The whole read counts from when it began.
      groupsFrom: whole.groupsAt === null ? null : whole.groupsAt - start,
    }).toStrictEqual({
      first: { found: [groups[0]], page: "2", throttled: 1 },
      // The third turn read the second page before the limit: kept, and
      // the wait after it still the longer one.
      third: { found: groups, page: null, throttled: 3 },
      // Each time the minute Google's rate limit asks of every caller, not
      // the read's own longer wait.
      pausedFor: [60_000, 60_000, 60_000],
      // A minute, two, then four.
      tries: [1, 3, 7],
      asked: 7,
      firstPagesAsked: 1,
      reading: null,
      groups,
      groupsFrom: 0,
    });
  });

  it.each([
    [
      "a 429 whose retry-after is 0",
      () =>
        Response.json(
          { error: { code: 429 } },
          { status: 429, headers: { "retry-after": "0" } }
        ),
    ],
    [
      "a 503 without retry-after",
      () => Response.json({ error: { code: 503 } }, { status: 503 }),
    ],
  ])(
    "wait a minute after %s, which pauses nothing, before the read goes on",
    async (_answer, answer) => {
      const person = someone();
      account = ownAccount(person, "google");
      const id = await connectAccount(providers, person, account);
      refusing = { asks: ["page 2"], answer };
      const start = Date.now();
      await run(100);
      const limited = await stored(id);
      vi.setSystemTime(start + 30_000);
      const before = asked();
      await run(100);
      const askedAt30s = asked() - before;
      vi.setSystemTime(start + 60_000);
      await run(100);
      const whole = await stored(id);
      expect({
        paused: limited.paused,
        kept: whereOf(limited.reading),
        askedAt30s,
        // The second page, then each group.
        askedAtAMinute: asked() - before,
        groups: jsonOf(whole.groups),
      }).toStrictEqual({
        paused: null,
        kept: { found: [groups[0]], page: "2", throttled: 1 },
        askedAt30s: 0,
        askedAtAMinute: 3,
        groups,
      });
    }
  );

  it("start a read over once it began a day ago: nothing it found would count by the time it was whole", async () => {
    const person = someone();
    account = ownAccount(person, "google");
    const id = await connectAccount(providers, person, account);
    const start = Date.now();
    // A turn costs three requests; one is left for the first page.
    await run(4);
    const partial = await stored(id);
    vi.setSystemTime(start + readerProofMaxAgeMs);
    const before = asked();
    await run(100);
    const whole = await stored(id);
    expect({
      partial: positionOf(partial.reading),
      // Both pages, then each group.
      asked: asked() - before,
      groups: jsonOf(whole.groups),
      groupsFrom: whole.groupsAt === null ? null : whole.groupsAt - start,
    }).toStrictEqual({
      partial: { found: [groups[0]], page: "2" },
      asked: 4,
      groups,
      groupsFrom: readerProofMaxAgeMs,
    });
  });

  it("start a read over when Google refuses the page it stood at, and read it whole at the next renewal", async () => {
    const person = someone();
    account = ownAccount(person, "google");
    const id = await connectAccount(providers, person, account);
    await run(4);
    // A page token Google no longer takes.
    refusing = {
      asks: ["page 2"],
      answer: () =>
        Response.json(
          { error: { code: 400, status: "INVALID_ARGUMENT" } },
          { status: 400 }
        ),
    };
    await run(100);
    const refused = await stored(id);
    vi.setSystemTime(Date.now() + 1000);
    await renew(id);
    const before = asked();
    await run(100);
    const whole = await stored(id);
    expect({
      reading: refused.reading,
      paused: refused.paused,
      // Both pages, then each group.
      askedOnRenewal: asked() - before,
      groups: jsonOf(whole.groups),
    }).toStrictEqual({
      reading: null,
      paused: null,
      askedOnRenewal: 4,
      groups,
    });
  });

  it("write nothing of a turn another run's turn of the same read wrote over meanwhile", async () => {
    const person = someone();
    account = ownAccount(person, "google");
    const id = await connectAccount(providers, person, account);
    const other = JSON.stringify({ written: "by the other run" });
    const otherAt = Date.now() + 1000;
    meanwhile = async () => {
      await env.DB.prepare(
        "UPDATE connections SET reader_groups_reading = ?, reader_groups_tried_at = ? WHERE id = ?"
      )
        .bind(other, otherAt, id)
        .run();
    };
    await run(100);
    const after = await stored(id);
    expect({
      groups: after.groups,
      reading: after.reading,
      triedAt: after.triedAt,
    }).toStrictEqual({ groups: null, reading: other, triedAt: otherAt });
  });
});
