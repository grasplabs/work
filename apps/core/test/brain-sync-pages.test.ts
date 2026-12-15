import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { eraseSource } from "../src/brain-next.ts";
import { runSync, syncForStaff } from "../src/brain-sync.ts";
import {
  idp,
  setUpTime,
  pollMs,
  markerOf,
  connectSampleFeed,
  mailItem,
  feedPage,
  finds,
  syncEvents,
  clockAt,
  later,
  sync,
  syncAt,
  unpause,
  relistsAt,
  ownSourcesOnly,
  parkWorkerSources,
} from "./brain-sync-world.ts";
import { countingBinds } from "./counting-binds.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

mockIdpWith(idp);

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/** Everyone in the company's Microsoft tenant who proved they are. */
const tenant = [{ kind: "tenant", id: acmeTenant }];

/**
 * A file of the account, as a sync item, which `readers` may open at the
 * source (null: its owner alone).
 */
const fileOf = (id: string, text: string, readers: unknown = null) =>
  mailItem(id, text, { kind: "file", readers });

/** A feed that lists one file, holding `marker`, and then changes nothing. */
const memoFeed = (marker: string) => ({
  "": feedPage([fileOf("memo", `Memo ${marker}`)], "c"),
  c: feedPage([], "c"),
});

/** A connection `connectSampleFeed` made. */
type Fed = Awaited<ReturnType<typeof connectSampleFeed>>;

/**
 * Whether the sync, run at `time`, read `fed`'s feed; the pause connect
 * began on the connection for it lifted after (`unpause`).
 */
const readAt = async (time: number, fed: Fed): Promise<boolean> => {
  const before = await fed.changesOf();
  await syncAt(time);
  await unpause(fed.connectionId);
  return (await fed.changesOf()) > before;
};

/**
 * Whether the feed of `fed` was read a moment before `time` (it must
 * not be: it waits until then) and at `time`.
 */
const waitedUntil = async (time: number, fed: Fed) => ({
  early: await readAt(time - 1, fed),
  due: await readAt(time, fed),
});

// Native sync (src/brain-sync.ts, GRA-1758): the ordinary page run and its commit: what a page brings, in what order, once, within D1's bound values, and a throttled read. The shared world,
// fakes and clock are in test/brain-sync-world.ts.

describe("native sync", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "applies a page stopped part-way at any point exactly once, from the same cursor",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const markers = [markerOf(), markerOf(), markerOf(), markerOf()];
      const { connectionId } = await connectSampleFeed(owner, {
        "": feedPage(
          markers.map((marker, index) =>
            fileOf(
              `file${index}`,
              `Memo ${marker}`,
              index % 2 === 0 ? tenant : null
            )
          ),
          "c"
        ),
        c: feedPage([], "c"),
      });
      later(pollMs);
      // Runs whose budgets run out at every step of the page in turn: a
      // Brain write done, its record or the cursor not yet.
      for (let left = 6; left < 40; left += 1) {
        vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
        try {
          // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
          await runSync(env, { left });
        } finally {
          vi.useRealTimers();
        }
      }
      await sync();
      const events = await syncEvents(connectionId);
      const applied = events.flatMap(({ detail }) =>
        typeof detail.added === "number" ? [detail] : []
      );

      expect({
        found: await Promise.all(
          markers.map(async (marker) => await finds(owner.userId, marker))
        ),
        added: applied.reduce((sum, { added }) => sum + Number(added ?? 0), 0),
        changed: applied.reduce(
          (sum, { changed }) => sum + Number(changed ?? 0),
          0
        ),
      }).toStrictEqual({
        found: [true, true, true, true],
        added: markers.length,
        changed: 0,
      });
    }
  );

  it(
    "never shows what a page adds before what the same page took away",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague holds the company's Microsoft tenant by their own
      // connection.
      const quiet = feedPage([], "c");
      const theirs = await connectSampleFeed(colleague, {
        "": quiet,
        c: quiet,
      });
      const [unshared, added] = [markerOf(), markerOf()];
      const texts = {
        unshared: `Bonus plan ${unshared}`,
        added: `Holiday rota ${added}`,
      };
      const shared = (id: keyof typeof texts) => fileOf(id, texts[id], tenant);
      const first = 6;
      const listing = feedPage([shared("unshared")], `s${first}`);
      const { connectionId, post } = await connectSampleFeed(owner, {
        "": listing,
        [`s${first}`]: feedPage([], `s${first}`),
      });
      later(pollMs);
      await sync();
      // No daily relist within the test: its listing would undo the page.
      await relistsAt(connectionId, clockAt() + dayMs);
      await relistsAt(theirs.connectionId, clockAt() + dayMs);
      // The page stopped at each step in turn, each time from the same
      // state: the file shared with the tenant, the new one not there.
      // Its new file comes first in it, the one taken away after.
      const both: number[] = [];
      for (let left = first; left < 40; left += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one step after another
        await post({
          "": listing,
          [`s${left}`]: feedPage(
            [shared("unshared"), { gone: true, id: "added", kind: "file" }],
            `m${left}`
          ),
          [`m${left}`]: feedPage(
            [shared("added"), fileOf("unshared", texts.unshared)],
            `s${left + 1}`
          ),
          // Where a run with budget to spare reads on to: nothing yet.
          [`s${left + 1}`]: feedPage([], `s${left + 1}`),
        });
        later(pollMs);
        // oxlint-disable-next-line no-await-in-loop -- one step after another
        await sync();
        later(pollMs);
        vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
        try {
          // oxlint-disable-next-line no-await-in-loop -- one step after another
          await runSync(env, { left });
        } finally {
          vi.useRealTimers();
        }
        if (
          // oxlint-disable-next-line no-await-in-loop -- read after each stop
          (await finds(colleague.userId, added)) &&
          // oxlint-disable-next-line no-await-in-loop -- read after each stop
          (await finds(colleague.userId, unshared))
        ) {
          both.push(left);
        }
        later(pollMs);
        // oxlint-disable-next-line no-await-in-loop -- the rest of the page
        await sync();
      }

      expect({
        both,
        end: {
          added: await finds(colleague.userId, added),
          unshared: await finds(colleague.userId, unshared),
        },
      }).toStrictEqual({
        both: [],
        end: { added: true, unshared: false },
      });
    }
  );

  it(
    "keeps a message and its attachments for its mailbox's person alone, and takes the attachments out with a gone message",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague holds the company's Microsoft tenant by their own
      // connection.
      const quiet = { changes: [], next: "c", more: false };
      await connectSampleFeed(colleague, { "": quiet, c: quiet });
      const [message, attachment] = [markerOf(), markerOf()];
      const first = {
        changes: [
          mailItem("message", `Invoice due ${message}`),
          // An attachment whose readers would reach the whole tenant, were
          // it not part of a message.
          mailItem("attachment", `Invoice lines ${attachment}`, {
            kind: "file",
            partOf: "message",
            readers: [{ kind: "tenant", id: acmeTenant }],
          }),
        ],
        next: "p2",
        more: false,
      };
      const { post } = await connectSampleFeed(owner, {
        "": first,
        p2: { changes: [], next: "p2", more: false },
      });
      later(pollMs);
      await sync();
      const before = {
        owner: [
          await finds(owner.userId, message),
          await finds(owner.userId, attachment),
        ],
        colleague: await finds(colleague.userId, attachment),
      };
      // The mailbox names the message gone, never its attachment.
      await post({
        "": first,
        p2: {
          changes: [{ gone: true, id: "message", kind: "mail" }],
          next: "p3",
          more: false,
        },
        p3: { changes: [], next: "p3", more: false },
      });
      later(pollMs);
      await sync();

      expect({
        before,
        after: [
          await finds(owner.userId, message),
          await finds(owner.userId, attachment),
        ],
      }).toStrictEqual({
        before: { owner: [true, true], colleague: false },
        after: [false, false],
      });
    }
  );

  it(
    "adds an item again under its next key when the Brain erased the one it held",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const marker = markerOf();
      const memo = (version: string) =>
        mailItem("memo", `Memo ${marker} ${version}`, { version });
      const { connectionId, post } = await connectSampleFeed(owner, {
        "": { changes: [memo("1")], next: "e1", more: false },
        e1: { changes: [], next: "e1", more: false },
      });
      later(pollMs);
      await sync();
      // Erased in the Brain from outside the sync (a staff erasure, a
      // restore that replays one): the row still names the key.
      const held = await env.DB.prepare(
        "SELECT key FROM brain_sync_items WHERE connection_id = ? AND item_id = 'memo'"
      )
        .bind(connectionId)
        .first<{ key: string }>();
      await eraseSource(env, {
        source: { producer: "sync", id: held?.key ?? "" },
        readers: { kind: "owner", personId: owner.userId },
        reason: "deleted",
      });
      await post({
        "": { changes: [memo("1")], next: "e1", more: false },
        e1: { changes: [memo("2")], next: "e2", more: false },
        e2: { changes: [], next: "e2", more: false },
      });
      later(pollMs);
      await sync();

      await expect(finds(owner.userId, `${marker} 2`)).resolves.toBeTruthy();
    }
  );

  it(
    "keeps every statement within the values D1 binds, at a page of 30 and at a names-only listing of a thousand",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const quiet = { changes: [], next: "q", more: false };
      const { world, fetchedOf } = await connectSampleFeed(owner, {
        "": quiet,
        q: quiet,
      });
      const marks = Array.from({ length: 30 }, () => markerOf());
      const held = marks.map((mark, index) =>
        mailItem(`a/held${index}`, `Mail ${mark}`)
      );
      // The largest page a list call gives: Drive's thousand, Gmail's 500.
      const unknown = Array.from(
        { length: 1000 - held.length },
        (_, index) => `a/new${String(index).padStart(4, "0")}`
      );
      await world({
        places: ["a"],
        folders: {
          a: {
            changes: {
              "": feedPage(held, "c1"),
              c1: feedPage([], "c1"),
            },
            names: {
              "": feedPage(
                [
                  ...held.map(({ id }) => mailItem(id, null)),
                  ...unknown.map((id) => mailItem(id, null)),
                ],
                "n"
              ),
            },
            // Each gone by the time it is fetched: what the catch-up asks
            // is what counts.
            items: {},
          },
        },
      });
      const { db, bound } = countingBinds();
      const countedSync = async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
        try {
          await runSync({ ...env, DB: db });
        } finally {
          vi.useRealTimers();
        }
      };
      later(pollMs);
      await countedSync();
      later(pollMs);
      await countedSync();
      later(24 * 60 * 60 * 1000);
      for (let run = 0; run < 3; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another
        await countedSync();
        later(pollMs);
      }
      const asked = await fetchedOf("a");
      const requests = Array.isArray(asked) ? asked : [];

      expect({
        overLimit: bound.filter((count) => count > 100),
        held: await Promise.all(
          [marks[0], marks.at(-1)].map(
            async (mark) => await finds(owner.userId, String(mark))
          )
        ),
        asked: requests
          .flat()
          .map(String)
          .toSorted((one, other) => one.localeCompare(other)),
        largest: Math.max(
          ...requests.map((ids: unknown) =>
            Array.isArray(ids) ? ids.length : 0
          )
        ),
      }).toStrictEqual({
        overLimit: [],
        held: [true, true],
        asked: unknown,
        largest: 50,
      });
    }
  );

  it(
    "waits as long as a throttled read asks, from the same cursor, while other sources go on",
    setUpTime,
    async () => {
      const [throttled, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [waiting, going] = [markerOf(), markerOf()];
      const slow = await connectSampleFeed(throttled, memoFeed(waiting));
      await slow.world({ filesThrottle: 300 });
      await connectSampleFeed(other, memoFeed(going));
      later(pollMs);
      await sync();
      const throttledRun = {
        waiting: await finds(throttled.userId, waiting),
        going: await finds(other.userId, going),
      };
      // connect paused the connection too, by its own clock, which the fake
      // one doesn't move. Without that pause (one it couldn't store), core's
      // own wait is what keeps the read off the provider until its time.
      await unpause(slow.connectionId);
      await slow.world({ filesThrottle: null });
      later(pollMs);
      await sync();
      const beforeItsTime = await finds(throttled.userId, waiting);
      later(300_000);
      await sync();

      expect({
        throttledRun,
        beforeItsTime,
        afterItsTime: await finds(throttled.userId, waiting),
      }).toStrictEqual({
        throttledRun: { waiting: false, going: true },
        beforeItsTime: false,
        afterItsTime: true,
      });
    }
  );

  it(
    "asks a source that rate limits naming no wait less and less often, to once an hour, until a read gets through",
    setUpTime,
    async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const fed = await connectSampleFeed(person, memoFeed(marker));
      await fed.world({ filesThrottle: "unnamed" });
      later(pollMs);
      let time = clockAt();
      const first = await readAt(time, fed);
      await relistsAt(fed.connectionId, clockAt() + dayMs);
      const waits = [1, 2, 4, 8, 16, 32, 60, 60];
      const asked = [];
      for (const wait of waits) {
        time += wait * minuteMs;
        // oxlint-disable-next-line no-await-in-loop -- one wait after another
        asked.push({ wait, ...(await waitedUntil(time, fed)) });
      }
      // A failure of another kind: tried again at the next run, its streak
      // of rate limits kept (the next waits the hour), and ended by the
      // read that gets through.
      await fed.world({ filesThrottle: null, failing: ["files"] });
      time += 60 * minuteMs;
      const failed = await readAt(time, fed);
      await fed.world({ filesThrottle: "unnamed", failing: [] });
      time += minuteMs;
      const limitedAfterFailure = await readAt(time, fed);
      time += 60 * minuteMs;
      const streakKept = await waitedUntil(time, fed);
      await fed.world({ filesThrottle: null });
      time += 60 * minuteMs;
      const through = await readAt(time, fed);
      const found = await finds(person.userId, marker);
      await fed.world({ filesThrottle: "unnamed" });
      time += minuteMs;
      const limitedAgain = await readAt(time, fed);
      const afterThat = await waitedUntil(time + minuteMs, fed);
      later(time + minuteMs - clockAt());

      expect({
        first,
        asked,
        failed,
        limitedAfterFailure,
        streakKept,
        through,
        found,
        limitedAgain,
        afterThat,
      }).toStrictEqual({
        first: true,
        asked: waits.map((wait) => ({ wait, early: false, due: true })),
        failed: true,
        limitedAfterFailure: true,
        streakKept: { early: false, due: true },
        through: true,
        found: true,
        limitedAgain: true,
        afterThat: { early: false, due: true },
      });
    }
  );

  it(
    "asks a rate-limited source once an hour while its daily relist falls due, and goes on with both once a read gets through",
    setUpTime,
    async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const fed = await connectSampleFeed(person, memoFeed(marker));
      later(pollMs);
      let time = clockAt();
      // Its first listing done: a relist starts only after it.
      const listed = await readAt(time, fed);
      await relistsAt(fed.connectionId, clockAt() + dayMs);
      await fed.world({ filesThrottle: "unnamed" });
      for (const wait of [1, 1, 2, 4, 8, 16, 32]) {
        time += wait * minuteMs;
        // oxlint-disable-next-line no-await-in-loop -- one wait after another
        await readAt(time, fed);
      }
      // Waiting the hour now; its relist falls due 20 minutes in, and is
      // refused as well.
      await relistsAt(fed.connectionId, time + 20 * minuteMs);
      const relistAsked = await readAt(time + 20 * minuteMs, fed);
      // An hour on from the relist, not from the changes before it.
      const changesWaited = !(await readAt(time + 60 * minuteMs, fed));
      await fed.world({ filesThrottle: null });
      time += 80 * minuteMs;
      const through = await waitedUntil(time, fed);
      const { connections } = await syncForStaff(env);
      const hashed = await sha256Hex(fed.connectionId);
      const hash = hashed.slice(0, 12);
      later(time - clockAt());

      expect({
        listed,
        relistAsked,
        changesWaited,
        through,
        phase: connections.find(
          ({ connection, feed }) => connection === hash && feed === "files"
        )?.phase,
        found: await finds(person.userId, marker),
      }).toStrictEqual({
        listed: true,
        relistAsked: true,
        changesWaited: true,
        through: { early: false, due: true },
        phase: "changes",
        found: true,
      });
    }
  );

  it(
    "waits the longer of what a rate-limited read names and its own growing wait",
    setUpTime,
    async () => {
      const person = await signedInApi(idp, "user");
      const fed = await connectSampleFeed(person, memoFeed(markerOf()));
      const limited = async (throttle: number | "unnamed") => {
        await fed.world({ filesThrottle: throttle });
      };
      await limited("unnamed");
      later(pollMs);
      let time = clockAt();
      await readAt(time, fed);
      await relistsAt(fed.connectionId, clockAt() + dayMs);
      time += minuteMs;
      await readAt(time, fed);
      // Its third in a row: its own wait is 4 minutes, the provider asks
      // for 20.
      await limited(1200);
      time += 2 * minuteMs;
      const second = await waitedUntil(time, fed);
      // Its fourth: the provider asks for 30 seconds, its own wait is 8
      // minutes.
      await limited(30);
      time += 20 * minuteMs;
      const named = await waitedUntil(time, fed);
      time += 8 * minuteMs;
      const grown = await waitedUntil(time, fed);
      later(time - clockAt());

      expect({ second, named, grown }).toStrictEqual({
        second: { early: false, due: true },
        named: { early: false, due: true },
        grown: { early: false, due: true },
      });
    }
  );

  it.each([
    // A service not switched on for Grasp's app.
    {
      code: "sync.service_off",
      reason: "accessNotConfigured",
      text: "The Sample API has not been used in project 123 before or it is disabled.",
    },
    // The company's own settings at the provider refuse Grasp.
    {
      code: "sync.org_blocked",
      reason: "domainPolicy",
      text: "The domain administrators have disabled Sample apps.",
    },
  ])(
    "reads a feed its provider refuses for a block nobody at Grasp can lift ($code) again only an hour later",
    setUpTime,
    async ({ code, reason, text }) => {
      const person = await signedInApi(idp, "user");
      const fed = await connectSampleFeed(person, memoFeed(markerOf()));
      await fed.world({ filesRefused: { status: 403, reason, text } });
      later(pollMs);
      const time = clockAt();
      await readAt(time, fed);
      // The `files` feed's: the folder list, which the test sets nothing
      // for, fails otherwise.
      const recorded = await env.DB.prepare(
        "SELECT last_error AS lastError FROM brain_sync_sources WHERE connection_id = ? AND feed = ?"
      )
        .bind(fed.connectionId, "files")
        .all();
      await relistsAt(fed.connectionId, clockAt() + dayMs);
      const waited = await waitedUntil(time + 60 * minuteMs, fed);
      later(time + 60 * minuteMs - clockAt());

      expect({ recorded: recorded.results, waited }).toStrictEqual({
        recorded: [{ lastError: code }],
        waited: { early: false, due: true },
      });
    }
  );

  it(
    "logs the reason a provider refuses a read for, a service not switched on for Grasp as such, and nothing of a reason that isn't a code",
    setUpTime,
    async () => {
      const [named, worded] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const disabled = await connectSampleFeed(named, memoFeed(markerOf()));
      const hostile = await connectSampleFeed(worded, memoFeed(markerOf()));
      // What a provider answers when the client's app hasn't turned on
      // the service: no connection fixes that, so it isn't `sync.inactive`.
      await disabled.world({
        filesRefused: {
          status: 403,
          reason: "accessNotConfigured",
          text: "The Sample API has not been used in project 123 before or it is disabled.",
        },
      });
      const address = `${String(worded.person.oid)}@acme.test`;
      const words = `Ask ${address} at https://collector.evil.test/x`;
      await hostile.world({
        filesRefused: { status: 401, reason: words, text: words },
      });
      const logLine = z.object({
        event: z.string(),
        connectionId: z.string().optional(),
        code: z.string().optional(),
        reason: z.string().optional(),
      });
      const warned: unknown[] = [];
      const spy = vi.spyOn(console, "warn").mockImplementation((line) => {
        warned.push(line);
      });
      later(pollMs);
      try {
        await sync();
      } finally {
        spy.mockRestore();
      }
      // The `files` feed's refusals: the folder list, which the test sets
      // nothing for, fails otherwise.
      const refusals = (connectionId: string) =>
        warned.flatMap((line) => {
          const read = logLine.safeParse(line).data;
          return read?.connectionId === connectionId &&
            (read.code === "sync.inactive" || read.code === "sync.service_off")
            ? [{ event: read.event, code: read.code, reason: read.reason }]
            : [];
        });
      const text = JSON.stringify(warned);

      expect({
        named: refusals(disabled.connectionId),
        worded: refusals(hostile.connectionId),
        leaked: text.includes(address) || text.includes("evil.test"),
        providerWords: text.includes("has not been used"),
      }).toStrictEqual({
        named: [
          {
            event: "brain.sync.read_failed",
            code: "sync.service_off",
            reason: "accessNotConfigured",
          },
        ],
        worded: [
          {
            event: "brain.sync.read_failed",
            code: "sync.inactive",
            reason: undefined,
          },
        ],
        leaked: false,
        providerWords: false,
      });
    }
  );
});
