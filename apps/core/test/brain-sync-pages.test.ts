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
  domain,
  pollMs,
  markerOf,
  driveHolds,
  connectSampleFeed,
  mailItem,
  feedPage,
  connectDrive,
  docFile,
  withDomain,
  finds,
  syncEvents,
  clockAt,
  later,
  sync,
  syncAt,
  driveReads,
  unpause,
  relistsAt,
  ownSourcesOnly,
  parkWorkerSources,
} from "./brain-sync-world.ts";
import { countingBinds } from "./counting-binds.ts";
import type { DriveWorld } from "./drive-sync-fake.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

const drive = (email: string, marker: string): DriveWorld => ({
  start: "60",
  owned: [docFile("memo", email)],
  changes: { "60": { changes: [], newStartPageToken: "60" } },
  contents: { memo: `Memo ${marker}` },
});

mockIdpWith(idp);

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/**
 * Whether the sync, run at `time`, sent `subject`'s Drive a request; the
 * pause connect began on the connection for it lifted after (`unpause`).
 */
const readAt = async (
  time: number,
  { subject, connectionId }: { subject: string; connectionId: string }
): Promise<boolean> => {
  const before = await driveReads(subject);
  await syncAt(time);
  await unpause(connectionId);
  return (await driveReads(subject)) > before;
};

/**
 * Whether the Drive of `connected` was read a moment before `time` (it
 * must not be: it waits until then) and at `time`.
 */
const waitedUntil = async (
  time: number,
  connected: { subject: string; connectionId: string }
) => ({
  early: await readAt(time - 1, connected),
  due: await readAt(time, connected),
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
    "brings a person's own Drive in on the first run, then only what changed, each where its readers may read it",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague holds the company's Google domain by their own
      // connection: what the domain may read is theirs to read.
      await connectDrive(colleague);
      const [mine, everyones, added] = [markerOf(), markerOf(), markerOf()];
      const { connectionId, subject, email } = await connectDrive(owner);
      await driveHolds(subject, {
        start: "10",
        owned: [
          docFile("private", email),
          docFile("handbook", email, { permissions: withDomain(email) }),
        ],
        changes: { "10": { changes: [], newStartPageToken: "10" } },
        contents: {
          private: `Salary bands ${mine}`,
          handbook: `Travel policy ${everyones}`,
        },
      });
      later(pollMs);
      await sync();
      const first = {
        ownerMine: await finds(owner.userId, mine),
        ownerEveryones: await finds(owner.userId, everyones),
        colleagueMine: await finds(colleague.userId, mine),
        colleagueEveryones: await finds(colleague.userId, everyones),
      };

      // A file made since: the change feed brings it, and only it.
      await driveHolds(subject, {
        start: "10",
        owned: [],
        changes: {
          "10": {
            changes: [
              {
                fileId: "new",
                time: "2026-11-11T09:00:00.000Z",
                file: docFile("new", email),
              },
            ],
            newStartPageToken: "11",
          },
          "11": { changes: [], newStartPageToken: "11" },
        },
        contents: { new: `Offsite plan ${added}` },
      });
      later(pollMs);
      await sync();

      expect({
        first,
        later: await finds(owner.userId, added),
        events: await syncEvents(connectionId),
      }).toStrictEqual({
        first: {
          ownerMine: true,
          ownerEveryones: true,
          colleagueMine: false,
          colleagueEveryones: true,
        },
        later: true,
        events: [
          {
            action: "brain.sync.applied",
            detail: {
              feed: "drive",
              added: 2,
              changed: 0,
              removed: 0,
              skipped: 0,
            },
          },
          {
            action: "brain.sync.applied",
            detail: {
              feed: "drive",
              added: 1,
              changed: 0,
              removed: 0,
              skipped: 0,
            },
          },
        ],
      });
    }
  );

  it(
    "takes an unshared or deleted file away at the next run, though a sharing change moves no timestamp",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectDrive(colleague);
      const [narrowed, unshared, deleted] = [
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      const { subject, email } = await connectDrive(owner);
      const group = {
        type: "group",
        role: "reader",
        emailAddress: `sales@${domain}`,
      };
      const files = {
        narrowed: docFile("narrowed", email, {
          permissions: [...withDomain(email), group],
        }),
        unshared: docFile("unshared", email, {
          permissions: withDomain(email),
        }),
        deleted: docFile("deleted", email, { permissions: withDomain(email) }),
      };
      const contents = {
        narrowed: `Price list ${narrowed}`,
        unshared: `Board deck ${unshared}`,
        deleted: `Old roadmap ${deleted}`,
      };
      await driveHolds(subject, {
        start: "20",
        owned: Object.values(files),
        changes: { "20": { changes: [], newStartPageToken: "20" } },
        contents,
      });
      later(pollMs);
      await sync();
      const before = await Promise.all(
        [narrowed, unshared, deleted].map(
          async (marker) => await finds(colleague.userId, marker)
        )
      );

      // The same version and time, other readers: the domain taken off one
      // (a group, which no one holds yet, stays), the other kept for its
      // owner alone; and one deleted.
      const at = "2026-11-10T09:00:00.000Z";
      await driveHolds(subject, {
        start: "20",
        owned: [],
        changes: {
          "20": {
            changes: [
              {
                fileId: "narrowed",
                time: at,
                file: {
                  ...files.narrowed,
                  permissions: [
                    { type: "user", role: "owner", emailAddress: email },
                    group,
                  ],
                },
              },
              {
                fileId: "unshared",
                time: at,
                file: docFile("unshared", email),
              },
              { fileId: "deleted", time: at, removed: true },
            ],
            newStartPageToken: "21",
          },
          "21": { changes: [], newStartPageToken: "21" },
        },
        contents,
      });
      // Within one poll interval and one run.
      later(pollMs);
      await sync();

      expect({
        before,
        colleague: await Promise.all(
          [narrowed, unshared, deleted].map(
            async (marker) => await finds(colleague.userId, marker)
          )
        ),
        owner: await Promise.all(
          [narrowed, unshared, deleted].map(
            async (marker) => await finds(owner.userId, marker)
          )
        ),
      }).toStrictEqual({
        before: [true, true, true],
        colleague: [false, false, false],
        owner: [true, true, false],
      });
    }
  );

  it(
    "applies a page stopped part-way at any point exactly once, from the same cursor",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, subject, email } = await connectDrive(owner);
      const markers = [markerOf(), markerOf(), markerOf(), markerOf()];
      await driveHolds(subject, {
        start: "30",
        owned: markers.map((_, index) =>
          docFile(
            `file${index}`,
            email,
            index % 2 === 0 ? { permissions: withDomain(email) } : {}
          )
        ),
        changes: { "30": { changes: [], newStartPageToken: "30" } },
        contents: Object.fromEntries(
          markers.map((marker, index) => [`file${index}`, `Memo ${marker}`])
        ),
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
      await connectDrive(colleague);
      const { subject, email } = await connectDrive(owner);
      const [unshared, added] = [markerOf(), markerOf()];
      const contents = {
        unshared: `Bonus plan ${unshared}`,
        added: `Holiday rota ${added}`,
      };
      const at = "2026-11-12T09:00:00.000Z";
      const shared = (id: string) => ({
        fileId: id,
        time: at,
        file: docFile(id, email, { permissions: withDomain(email) }),
      });
      const first = 6;
      await driveHolds(subject, {
        start: `s${first}`,
        owned: [docFile("unshared", email, { permissions: withDomain(email) })],
        changes: {
          [`s${first}`]: { changes: [], newStartPageToken: `s${first}` },
        },
        contents,
      });
      later(pollMs);
      await sync();
      // The page stopped at each step in turn, each time from the same
      // state: the file shared with the domain, the new one not there.
      // Its new file comes first in it, the one taken away after.
      const both: number[] = [];
      for (let left = first; left < 24; left += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one step after another
        await driveHolds(subject, {
          start: `s${left}`,
          owned: [],
          changes: {
            [`s${left}`]: {
              changes: [
                shared("unshared"),
                { fileId: "added", time: at, removed: true },
              ],
              newStartPageToken: `m${left}`,
            },
            [`m${left}`]: {
              changes: [
                shared("added"),
                {
                  fileId: "unshared",
                  time: at,
                  file: docFile("unshared", email),
                },
              ],
              newStartPageToken: `s${left + 1}`,
            },
          },
          contents,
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
      const slow = await connectDrive(throttled);
      const fast = await connectDrive(other);
      const [waiting, going] = [markerOf(), markerOf()];
      await driveHolds(slow.subject, {
        ...drive(slow.email, waiting),
        throttle: 300,
      });
      await driveHolds(fast.subject, drive(fast.email, going));
      later(pollMs);
      await sync();
      const throttledRun = {
        waiting: await finds(throttled.userId, waiting),
        going: await finds(other.userId, going),
      };
      // connect paused the connection too, by its own clock, which the fake
      // one doesn't move. Without that pause (one it couldn't store), core's
      // own wait is what keeps the read off Drive until its time.
      await connectDb()
        .prepare(
          "UPDATE connection_tokens SET paused_until = NULL WHERE connection_id = ?"
        )
        .bind(slow.connectionId)
        .run();
      await driveHolds(slow.subject, drive(slow.email, waiting));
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
      const connected = await connectDrive(person);
      const marker = markerOf();
      await driveHolds(connected.subject, {
        ...drive(connected.email, marker),
        throttle: "unnamed",
      });
      later(pollMs);
      let time = clockAt();
      const first = await readAt(time, connected);
      await relistsAt(connected.connectionId, clockAt() + dayMs);
      const waits = [1, 2, 4, 8, 16, 32, 60, 60];
      const asked = [];
      for (const wait of waits) {
        time += wait * minuteMs;
        // oxlint-disable-next-line no-await-in-loop -- one wait after another
        asked.push({ wait, ...(await waitedUntil(time, connected)) });
      }
      // A failure of another kind: tried again at the next run, its streak
      // of rate limits kept (the next waits the hour), and ended by the
      // read that gets through.
      await driveHolds(connected.subject, {
        ...drive(connected.email, marker),
        failing: true,
      });
      time += 60 * minuteMs;
      const failed = await readAt(time, connected);
      await driveHolds(connected.subject, {
        ...drive(connected.email, marker),
        throttle: "unnamed",
      });
      time += minuteMs;
      const limitedAfterFailure = await readAt(time, connected);
      time += 60 * minuteMs;
      const streakKept = await waitedUntil(time, connected);
      await driveHolds(connected.subject, drive(connected.email, marker));
      time += 60 * minuteMs;
      const through = await readAt(time, connected);
      const found = await finds(person.userId, marker);
      await driveHolds(connected.subject, {
        ...drive(connected.email, marker),
        throttle: "unnamed",
      });
      time += minuteMs;
      const limitedAgain = await readAt(time, connected);
      const afterThat = await waitedUntil(time + minuteMs, connected);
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
      const connected = await connectDrive(person);
      await driveHolds(connected.subject, drive(connected.email, marker));
      later(pollMs);
      let time = clockAt();
      // Its first listing done: a relist starts only after it.
      const listed = await readAt(time, connected);
      await relistsAt(connected.connectionId, clockAt() + dayMs);
      await driveHolds(connected.subject, {
        ...drive(connected.email, marker),
        throttle: "unnamed",
      });
      for (const wait of [1, 1, 2, 4, 8, 16, 32]) {
        time += wait * minuteMs;
        // oxlint-disable-next-line no-await-in-loop -- one wait after another
        await readAt(time, connected);
      }
      // Waiting the hour now; its relist falls due 20 minutes in, and is
      // refused as well.
      await relistsAt(connected.connectionId, time + 20 * minuteMs);
      const relistAsked = await readAt(time + 20 * minuteMs, connected);
      // An hour on from the relist, not from the changes before it.
      const changesWaited = !(await readAt(time + 60 * minuteMs, connected));
      await driveHolds(connected.subject, drive(connected.email, marker));
      time += 80 * minuteMs;
      const through = await waitedUntil(time, connected);
      const { connections } = await syncForStaff(env);
      const hashed = await sha256Hex(connected.connectionId);
      const hash = hashed.slice(0, 12);
      later(time - clockAt());

      expect({
        listed,
        relistAsked,
        changesWaited,
        through,
        phase: connections.find(
          ({ connection, feed }) => connection === hash && feed === "drive"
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
      const connected = await connectDrive(person);
      const limited = async (throttle: number | "unnamed") => {
        await driveHolds(connected.subject, {
          ...drive(connected.email, markerOf()),
          throttle,
        });
      };
      await limited("unnamed");
      later(pollMs);
      let time = clockAt();
      await readAt(time, connected);
      await relistsAt(connected.connectionId, clockAt() + dayMs);
      time += minuteMs;
      await readAt(time, connected);
      // Its third in a row: its own wait is 4 minutes, Drive asks for 20.
      await limited(1200);
      time += 2 * minuteMs;
      const second = await waitedUntil(time, connected);
      // Its fourth: Drive asks for 30 seconds, its own wait is 8 minutes.
      await limited(30);
      time += 20 * minuteMs;
      const named = await waitedUntil(time, connected);
      time += 8 * minuteMs;
      const grown = await waitedUntil(time, connected);
      later(time - clockAt());

      expect({ second, named, grown }).toStrictEqual({
        second: { early: false, due: true },
        named: { early: false, due: true },
        grown: { early: false, due: true },
      });
    }
  );

  it(
    "logs the reason Google refuses a read for, a service not switched on for Grasp as such, and nothing of a reason that isn't a code",
    setUpTime,
    async () => {
      const [named, worded] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const disabled = await connectDrive(named);
      const hostile = await connectDrive(worded);
      // What Google answers when the client's project hasn't turned on
      // the API: no connection fixes that, so it isn't `sync.inactive`.
      await driveHolds(disabled.subject, {
        ...drive(disabled.email, markerOf()),
        refused: {
          error: {
            code: 403,
            message:
              "Google Drive API has not been used in project 123 before or it is disabled.",
            errors: [{ domain: "usageLimits", reason: "accessNotConfigured" }],
            status: "PERMISSION_DENIED",
          },
        },
      });
      const words = `Ask ${hostile.email} at https://collector.evil.test/x`;
      await driveHolds(hostile.subject, {
        ...drive(hostile.email, markerOf()),
        refused: { error: { errors: [{ reason: words }], status: words } },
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
      // The Drive's refusals: the connection's other syncs read nothing
      // the fake answers.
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
        leaked: text.includes(hostile.email) || text.includes("evil.test"),
        googleWords: text.includes("has not been used"),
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
        googleWords: false,
      });
    }
  );
});
