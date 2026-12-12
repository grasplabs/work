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

import { erasuresFailingFor } from "./brain-erasures-failing.ts";
import {
  clockAt,
  connectDrive,
  connectSampleFeed,
  docFile,
  domain,
  driveHolds,
  feedPage,
  finds,
  idp,
  later,
  mailItem,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  pollMs,
  readsFailing,
  relistsAt,
  setUpTime,
  sync,
  syncDrives,
  syncOn,
  withDomain,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { interleaving } from "./d1-interleaving.ts";
import {
  connectedDirectory,
  directoryHolds,
  directoryUser as user,
} from "./directory.ts";
import { mockIdpWith } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import { acmeTenant, entraClient } from "./sign-in-config.ts";
import {
  entraPerson,
  openRpc,
  signedIn,
  signedInApi,
  whoami,
  withSignIn,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

// The Brain's sync of a person's own connection while the directory has
// them suspended (GRA-2143, slice 3c of GRA-2056): their token is used for
// nothing in the background, their sources wait where they were, and the
// sync goes on from there once the suspension lifts. What it shared with
// colleagues is read by no one meanwhile, and once it lifts only from a
// listing that began after the lift (src/synced-pairs.ts), whichever run
// or page ends one begun before: nothing would otherwise see a file
// unshared or deleted while the sync waited. These start from the ways
// that can fail: a listing under way at the suspension ending after the
// lift; a run that read a relist's page before the suspension committing
// it after the lift; a Google Drive listing begun before the suspension
// whose source and last page land in core after the lift; a relist's
// page applied before the suspension and not committed, read again after
// the lift; a listing begun in the lift's millisecond; a relist the lift
// made due stopped by the budget; and a source the lift made due failing
// before its relist starts, claimed again and again. The shared world,
// fakes and clock are in test/brain-sync-world.ts.

const dayMs = 24 * 60 * 60 * 1000;
let days = 0;
/** The directory's daily read, a read later than the last. */
const directoryRead = async (): Promise<void> => {
  days += 2;
  await runClockTask(
    "directory.people",
    {},
    new Date(Date.now() + days * dayMs)
  );
};

/** A file of a person's own OneDrive, as the sample native sync reads it, shared with the tenant, or with nobody else (`unshared`). */
const fileOf = (id: string, text: string, unshared = false) =>
  mailItem(id, text, {
    kind: "file",
    ...(unshared ? {} : { readers: [{ kind: "tenant", id: acmeTenant }] }),
  });

/** A colleague who proves the tenant by a connection of their own. */
const tenantColleague = async (): Promise<Person> => {
  const colleague = await signedInApi(idp, "user");
  await connectSampleFeed(colleague, {
    "": feedPage([], "c1"),
    c1: feedPage([], "c1"),
  });
  return colleague;
};

/** The directory's daily read, as `directoryRead`, at the fake clock's next poll. */
const directoryReadNow = async (): Promise<void> => {
  later(pollMs);
  vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
  try {
    await directoryRead();
  } finally {
    vi.useRealTimers();
  }
};

/**
 * The directory's daily read, as `directoryRead`, on the wall clock connect
 * reads by. The fake clock other reads ran on (this file's and others' in
 * the same worker) runs ahead of it: a read that started no later than the
 * one before is refused, and one within a day of the last applied is not
 * made. The last read's start and end are cleared first.
 */
const wallClockRead = async (): Promise<void> => {
  await env.DB.prepare(
    "UPDATE directory_reads SET started_at = NULL, read_at = NULL"
  ).run();
  await directoryRead();
};

/** A relist's page committed: its relist cursor moved (brain-sync.ts `settle`). */
const relistPageCommit =
  /^update "brain_sync_sources" set (?=.*"added" = \?)(?=.*"relist_cursor" = \?)/u;

/** A relist's last page committed: the relist ended (brain-sync.ts `settle`). */
const relistEnd =
  /^update "brain_sync_sources" set (?=.*"added" = \?)(?=.*"relisting" = \?)/u;

/** Items a page names given its listing's number (brain-sync.ts `apply`). */
const numbered = /^update "brain_sync_items" set "listing" = \?/u;

/** A source's row made: a declared sync's, as its first page lands (brain-sync.ts `applyBrainPage`). */
const sourceMade = /^insert into "brain_sync_sources"/u;

/** How many of `connectionId`'s files the shared store holds. */
const keptShared = async (connectionId: string): Promise<number> =>
  (await env.DB.prepare(
    "SELECT count(*) AS n FROM brain_sync_items WHERE connection_id = ? AND store = 'shared'"
  )
    .bind(connectionId)
    .first<number>("n")) ?? 0;

/** A Drive holding the files `files` names (ID to text), each shared with the whole domain, owned by `email`. */
const domainDrive = (email: string, files: Record<string, string>) => ({
  start: "10",
  owned: Object.keys(files).map((id) =>
    docFile(id, email, { permissions: withDomain(email) })
  ),
  changes: { "10": { changes: [], newStartPageToken: "10" } },
  contents: files,
});

/** Someone who signed in with Microsoft under a directory object ID, as a member. */
const memberInDirectory = async () => {
  const person = entraPerson(acmeTenant, "acme.test", {
    oid: crypto.randomUUID(),
  });
  const session = await signedIn(idp, "microsoft", person, {
    coreEnv: withSignIn({
      admins: [String(person.email)],
      entra: { tenantId: acmeTenant, clientId: entraClient.id },
    }),
  });
  const { userId } = await whoami(session);
  await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
    .bind(userId)
    .run();
  const { core, closed } = await openRpc(session);
  return { session, userId, person, core, closed, api: core.authenticate() };
};

describe("native sync of a suspended member", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "reads nothing of their own connection while the directory has them suspended, and goes on from where it was once it lifts",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const oid = String(owner.person.oid);
      const [first, meanwhile] = [markerOf(), markerOf()];
      const { post, world } = await connectSampleFeed(owner, {
        "": feedPage([mailItem("m1", `Note ${first}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      // Its folders list as none.
      await world({ places: [] });
      later(pollMs);
      await sync();
      const before = await finds(owner.userId, first);
      // Turned off in the directory: suspended.
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryRead();
      // A mail arrives while they are suspended; the sync runs.
      await post({
        "": feedPage([mailItem("m1", `Note ${first}`)], "c1"),
        c1: feedPage([mailItem("m2", `Note ${meanwhile}`)], "c2"),
        c2: feedPage([], "c2"),
      });
      later(pollMs);
      await sync();
      // Turned on again: lifted, and nothing synced in between.
      await directoryHolds([user({ id: oid })]);
      await directoryRead();
      const notYet = await finds(owner.userId, meanwhile);
      later(pollMs);
      await sync();

      expect({
        before,
        notYet,
        afterLift: await finds(owner.userId, meanwhile),
      }).toStrictEqual({ before: true, notYet: false, afterLift: true });
    }
  );

  it(
    "shows nothing of a listing under way at the suspension once it ends after the lift, a file it read before unshared meanwhile, and what is still shared once the relist the next run starts ends",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await tenantColleague();
      const oid = String(owner.person.oid);
      const [kept, unshared, other] = [markerOf(), markerOf(), markerOf()];
      const pages = (unsharedNow: boolean) => ({
        "": {
          changes: [
            fileOf("kept", `Rota ${kept}`),
            fileOf("unshared", `Salaries ${unshared}`, unsharedNow),
          ],
          next: "p2",
          more: true,
        },
        p2: feedPage([fileOf("other", `Memo ${other}`, true)], "c1"),
        c1: feedPage([], "c1"),
      });
      const { connectionId, post, world } = await connectSampleFeed(
        owner,
        pages(false)
      );
      await world({ places: [] });
      // Its first listing reads its first page; its second fails.
      later(pollMs);
      await syncOn(
        readsFailing(env, connectionId, (cursor) => cursor === "p2")
      );
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryReadNow();
      // Unshared at the source meanwhile: the listing read that page before.
      await post(pages(true));
      await directoryHolds([user({ id: oid })]);
      await directoryReadNow();
      // The next run ends the listing and starts the relist it is due at
      // once, whose first page fails.
      later(pollMs);
      await syncOn(
        readsFailing(env, connectionId, (cursor) => cursor === null)
      );
      const read = async () => [
        await finds(colleague.userId, kept),
        await finds(colleague.userId, unshared),
      ];
      const ended = {
        shared: await read(),
        // The listing's last page: a file of theirs alone.
        own: await finds(owner.userId, other),
      };
      later(pollMs);
      await sync();

      expect({ ended, relisted: await read() }).toStrictEqual({
        ended: { shared: [false, false], own: true },
        relisted: [true, false],
      });
    }
  );

  it(
    "erases nothing still listed when a relist's page read before the suspension commits after the lift, and shows what is shared once a relist begun after the lift ends",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await tenantColleague();
      const oid = String(owner.person.oid);
      const markers = [markerOf(), markerOf(), markerOf()];
      const { connectionId, world } = await connectSampleFeed(owner, {
        "": {
          changes: [
            fileOf("a", `Rota ${markers[0]}`),
            fileOf("b", `Plan ${markers[1]}`),
          ],
          next: "p2",
          more: true,
        },
        p2: feedPage([fileOf("c", `Memo ${markers[2]}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      await world({ places: [] });
      later(pollMs);
      await sync();
      const read = async () =>
        await Promise.all(
          markers.map(async (marker) => await finds(colleague.userId, marker))
        );
      const before = await read();
      // Its relist, due: the run that read its first page has them
      // suspended and lifted before that page commits, and goes on.
      await relistsAt(connectionId, clockAt());
      later(pollMs);
      let lifted = false;
      await syncOn(
        readsFailing(
          interleaving(
            { pattern: relistPageCommit, bound: connectionId },
            async () => {
              later(1000);
              vi.setSystemTime(clockAt());
              await directoryHolds([user({ id: oid, accountEnabled: false })]);
              await directoryRead();
              // A read later than the last: a read that started no later
              // than the one before is refused.
              later(1000);
              vi.setSystemTime(clockAt());
              await directoryHolds([user({ id: oid })]);
              await directoryRead();
              lifted = true;
            }
          ),
          connectionId,
          // The relist the lift makes due fails at its first page.
          (cursor) => lifted && cursor === null
        )
      );
      const afterRun = {
        kept: await keptShared(connectionId),
        shown: await read(),
      };
      later(pollMs);
      await sync();

      expect({ before, afterRun, relisted: await read() }).toStrictEqual({
        before: [true, true, true],
        afterRun: { kept: 3, shown: [false, false, false] },
        relisted: [true, true, true],
      });
    }
  );

  it(
    "shows nothing of a Google Drive listing that began before the lift though its source and its end land after it, and what is shared once a listing that began after the lift ends",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await signedInApi(idp, "user");
      await connectDrive(colleague);
      const oid = String(owner.person.oid);
      const marker = markerOf();
      const files = { [`plan-${marker}`]: `Plan ${marker}` };
      const email = `${String(owner.person.email).replace(/@.*$/u, "")}@${domain}`;
      const { connectionId, subject } = await connectDrive(
        owner,
        domainDrive(email, files)
      );
      // Connect lists the drive in the run; before its page lands in core,
      // which makes its source there, they are suspended and lifted, on
      // the wall clock connect reads by.
      await connectDb()
        .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
        .bind(connectionId)
        .run();
      later(pollMs);
      await syncOn(
        interleaving({ pattern: sourceMade, bound: connectionId }, async () => {
          vi.useRealTimers();
          try {
            await directoryHolds([user({ id: oid, accountEnabled: false })]);
            await wallClockRead();
            await directoryHolds([user({ id: oid })]);
            await wallClockRead();
          } finally {
            vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
          }
        })
      );
      const endedAfterLift = await finds(colleague.userId, marker);
      // Drive loses the changes' place: connect lists it again from the
      // start, after the lift.
      await driveHolds(subject, {
        ...domainDrive(email, files),
        start: "20",
        changes: { "20": { changes: [], newStartPageToken: "20" } },
      });
      await syncDrives();
      await syncDrives();

      expect({
        endedAfterLift,
        listedAfterLift: await finds(colleague.userId, marker),
      }).toStrictEqual({ endedAfterLift: false, listedAfterLift: true });
    }
  );

  it(
    "shows nothing of a relist whose first page was applied before the suspension and read again after the lift, and what is still shared once the next relist ends",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await tenantColleague();
      const oid = String(owner.person.oid);
      const [gone, kept] = [markerOf(), markerOf()];
      const pages = (withGone: boolean) => ({
        "": feedPage(
          [
            ...(withGone ? [fileOf("gone", `Rota ${gone}`)] : []),
            fileOf("kept", `Plan ${kept}`),
          ],
          "c1"
        ),
        c1: feedPage([], "c1"),
      });
      const { connectionId, post, world } = await connectSampleFeed(
        owner,
        pages(true)
      );
      await world({ places: [] });
      later(pollMs);
      await sync();
      const read = async () => [
        await finds(colleague.userId, gone),
        await finds(colleague.userId, kept),
      ];
      const before = await read();
      // Its relist applies its one page, which gives both files its
      // number, and stops before that page commits.
      await relistsAt(connectionId, clockAt());
      later(pollMs);
      await syncOn(
        interleaving({ pattern: relistEnd, bound: connectionId }, async () => {
          await Promise.resolve();
          throw new Error("The run stopped");
        })
      );
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryReadNow();
      // Deleted at the source meanwhile.
      await post(pages(false));
      await directoryHolds([user({ id: oid })]);
      await directoryReadNow();
      // The next run reads the page again and ends the relist; the relist
      // the lift makes due after it fails at its first page.
      let firsts = 0;
      later(pollMs);
      await syncOn(
        readsFailing(env, connectionId, (cursor) => {
          if (cursor !== null) {
            return false;
          }
          firsts += 1;
          return firsts === 2;
        })
      );
      const ended = await read();
      later(pollMs);
      await sync();

      expect({
        before,
        ended,
        relisted: await read(),
        kept: await keptShared(connectionId),
      }).toStrictEqual({
        before: [true, true],
        ended: [false, false],
        relisted: [false, true],
        kept: 1,
      });
    }
  );

  it(
    "counts no listing that began in the same millisecond as the lift",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await tenantColleague();
      const oid = String(owner.person.oid);
      const marker = markerOf();
      const { connectionId, world } = await connectSampleFeed(owner, {
        "": feedPage([fileOf("plan", `Plan ${marker}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      await world({ places: [] });
      later(pollMs);
      await sync();
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryReadNow();
      await directoryHolds([user({ id: oid })]);
      await directoryReadNow();
      // A run on the lift's millisecond: the relist the lift makes due
      // begins and ends in it; the one due after it fails at its first
      // page, so the run ends.
      let firsts = 0;
      await syncOn(
        readsFailing(env, connectionId, (cursor) => {
          if (cursor !== null) {
            return false;
          }
          firsts += 1;
          return firsts === 2;
        })
      );
      const tied = await finds(colleague.userId, marker);
      later(pollMs);
      await sync();

      expect({
        tied,
        relisted: await finds(colleague.userId, marker),
      }).toStrictEqual({ tied: false, relisted: true });
    }
  );

  it(
    "goes on with a relist the lift made due at the next run once the budget stopped its first page, its own time of day days away",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const colleague = await tenantColleague();
      const oid = String(owner.person.oid);
      const marker = markerOf();
      const { connectionId, world } = await connectSampleFeed(owner, {
        "": feedPage([fileOf("plan", `Plan ${marker}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      await world({ places: [] });
      later(pollMs);
      await sync();
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryReadNow();
      await directoryHolds([user({ id: oid })]);
      await directoryReadNow();
      await relistsAt(connectionId, clockAt() + 3 * dayMs);
      // The run's budget is spent as the relist's first page gives its
      // file the relist's number.
      const budget = { left: 10_000 };
      later(pollMs);
      await syncOn(
        interleaving({ pattern: numbered, bound: connectionId }, async () => {
          await Promise.resolve();
          budget.left = 0;
        }),
        budget
      );
      const stopped = await finds(colleague.userId, marker);
      later(pollMs);
      await sync();

      expect({
        stopped,
        relisted: await finds(colleague.userId, marker),
      }).toStrictEqual({ stopped: false, relisted: true });
    }
  );

  it(
    "claims a source the lift made due once a run when it fails before its relist starts, and another source still has its turn",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const oid = String(owner.person.oid);
      const { connectionId, world } = await connectSampleFeed(owner, {
        "": feedPage([fileOf("plan", `Plan ${markerOf()}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      await world({ places: [] });
      later(pollMs);
      await sync();
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryReadNow();
      await directoryHolds([user({ id: oid })]);
      await directoryReadNow();
      // An erase left owed, as a run stopped between taking a file out and
      // erasing it leaves one: every read of the source erases it first.
      const key = await env.DB.prepare(
        "SELECT key FROM brain_sync_items WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first<string>("key");
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_items SET leaving = key, leaving_store = store WHERE connection_id = ?"
        ).bind(connectionId),
        env.DB.prepare(
          "UPDATE brain_sync_sources SET leaves_owed = 1 WHERE connection_id = ?"
        ).bind(connectionId),
      ]);
      // Someone else connects, due after the lift.
      const other = await signedInApi(idp, "user");
      const theirs = markerOf();
      await connectSampleFeed(other, {
        "": feedPage([mailItem("m1", `Note ${theirs}`)], "c1"),
        c1: feedPage([], "c1"),
      });
      // The Brain refuses that erase all run.
      let asked = 0;
      later(pollMs);
      await syncOn(
        erasuresFailingFor((erased) => {
          if (key === null || !erased.endsWith(key)) {
            return false;
          }
          asked += 1;
          return true;
        })
      );

      expect({
        asked,
        theirs: await finds(other.userId, theirs),
      }).toStrictEqual({ asked: 1, theirs: true });
    }
  );
});
