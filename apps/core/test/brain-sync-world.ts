import type { AuditEvent } from "@grasp-os/shared/audit";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";
import { z } from "zod";

import { recallAs, speakerSchema } from "../src/brain/index.ts";
import type { Budget } from "../src/brain/sync/budget.ts";
import { runSync } from "../src/brain/sync/index.ts";
import { allEvents } from "./audit-events.ts";
import { ownStoreOf, sharedStore } from "./brain-leaks-harness.ts";
import { askedAnd, consentCode } from "./connect-providers.ts";
import { driveSyncControlUrl } from "./drive-sync-fake.ts";
import type { DriveFile, DriveWorld } from "./drive-sync-fake.ts";
import { createIdp } from "./fake-idp.ts";
import { sharePointControlUrl } from "./sharepoint-libraries-fake.ts";
import type { SharePointWorld } from "./sharepoint-libraries-fake.ts";
import { acmeTenant, signInConfig } from "./sign-in-config.ts";
import type { signedInApi } from "./sign-in.ts";
import { routed, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

// The Brain's sync runs (src/brain/sync/, GRA-1758), through the real
// connect and its connectors: a person's own Google Drive by the Google
// Workspace connector's declared sync, Google Drive mocked at its host
// (test/drive-sync-fake.ts), and the Microsoft 365 connector with Graph mocked at its host. The ways it can fail come first
// (the threat model on GRA-1758): a page's adds landing before what it
// took away; a sharing change, which moves no timestamp, lost; a file
// deleted while the cursor was lost kept after a relist; a stopped or
// throttled run losing or doubling something; one source holding up the
// others; and a disconnect leaving a copy behind.

/**
 * The fake IdP these files sign in with, made once for them all: each file
 * answers core's calls with it by its own hooks (`mockIdpWith`), as a
 * module loaded once for several files must.
 */
export const idp = createIdp();

/** Signing people in and connecting can be slow on CI. */
export const setUpTime = { timeout: 90_000 };

export const domain = signInConfig.google.hostedDomain;
export const doc = "application/vnd.google-apps.document";
export const budget = { tokens: 2000 };

/** When the clock runs the sync next: its period, a minute. */
export const pollMs = 60_000;

/** A word nothing else holds. */
export const markerOf = (): string => `sync${unique().replaceAll("-", "")}`;

export type Person = Awaited<ReturnType<typeof signedInApi>>;

export const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** Sets what `subject`'s Drive holds. */
export const driveHolds = async (subject: string, drive: DriveWorld) => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker");
  }
  await providers.fetch(driveSyncControlUrl, {
    method: "POST",
    body: JSON.stringify({ subject, drive }),
  });
};

const ours = new Set<string>();

/** Make just this test's connections due in connect's clock. */
export const dueNow = async (): Promise<void> => {
  await connectDb()
    .prepare(
      "UPDATE event_sources SET poll_at = 0 WHERE connection_id IN (SELECT value FROM json_each(?))"
    )
    .bind(JSON.stringify([...ours]))
    .run();
};

/** The time the clock's next run of the sync is at, `ms` from the last. */
let at = Date.now();

export const ownSourcesOnly = (): void => {
  // Connect timestamps new pages on its own clock. Time advanced by
  // another test must not make these pages look past their wait.
  at = Date.now();
  ours.clear();
};

/** Connect the person's own Microsoft 365 account through the suite's sign-in. */
export const connectMicrosoft = async (
  person: Person,
  scope = "Mail.ReadWrite"
) => {
  const subject = String(person.person.oid);
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      acmeTenant,
      subject,
      askedAnd(
        authorization,
        `openid profile email offline_access User.Read ${scope}`
      )
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const connection = listed.find(
    ({ accountName }) => accountName === `${subject}@acme.test`
  );
  if (connection === undefined) {
    throw new Error(`Expected ${subject}'s connection`);
  }
  ours.add(connection.id);
  return { connectionId: connection.id, subject };
};

/**
 * `admin` signs in to the Microsoft 365 account `subject` for the company:
 * a new shared connection, or the one of that account again when it needs
 * someone to sign in again. The connection of that account.
 */
export const signInShared = async (
  admin: Person,
  subject: string
): Promise<{ id: string; status: string }> => {
  const { url } = await admin.api.connections.start({
    provider: "microsoft",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      acmeTenant,
      subject,
      askedAnd(
        authorization,
        "openid profile email offline_access User.Read Files.Read.All Sites.Read.All"
      )
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const listed = await admin.api.connections.list();
  const connection = listed.find(
    ({ accountName }) => accountName === `${subject}@acme.test`
  );
  if (connection === undefined) {
    throw new Error("Expected the shared Microsoft connection");
  }
  return { id: connection.id, status: connection.status };
};

/** Has the Microsoft account `subject`'s SharePoint hold `world` (test/sharepoint-libraries-fake.ts). */
export const sharePointHolds = async (
  subject: string,
  world: SharePointWorld
): Promise<void> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker");
  }
  await providers.fetch(sharePointControlUrl, {
    method: "POST",
    body: JSON.stringify({ subject, sharePoint: world }),
  });
};

/**
 * A Microsoft 365 account `admin` connects for the company, read by the
 * Microsoft 365 connector itself, whose SharePoint holds `world`: its
 * connection, one of the test's own, and the account's subject.
 */
export const connectSharedLibraries = async (
  admin: Person,
  world: SharePointWorld
): Promise<{ connectionId: string; subject: string }> => {
  const subject = `shared-${unique()}`;
  await sharePointHolds(subject, world);
  const connection = await signInShared(admin, subject);
  ours.add(connection.id);
  return { connectionId: connection.id, subject };
};

/**
 * A Google account `admin` connects for the company, which reads files:
 * its connection, one of the test's own.
 */
export const connectSharedGoogle = async (
  admin: Person,
  subject = `shared-${unique()}`
): Promise<string> => {
  const { url } = await admin.api.connections.start({
    provider: "google",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      domain,
      subject,
      askedAnd(
        authorization,
        "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/drive.readonly"
      )
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const listed = await admin.api.connections.list();
  const connection = listed.find(
    ({ accountName }) => accountName === `${subject}@${domain}`
  );
  if (connection === undefined) {
    throw new Error("Expected the shared Google connection");
  }
  ours.add(connection.id);
  return connection.id;
};

/** A Drive nobody changes: nothing to list, nothing changing. */
export const emptyDrive = (): DriveWorld => ({
  start: "1",
  owned: [],
  changes: { "1": { changes: [], newStartPageToken: "1" } },
  contents: {},
});

/**
 * `person`'s own Google account connected, the one they sign in with,
 * with read access to Drive; its Drive as `drive` says.
 */
export const connectDrive = async (person: Person, drive = emptyDrive()) => {
  // Their own account, the one they sign in with.
  const subject = String(person.person.email).replace(/@.*$/u, "");
  await driveHolds(subject, drive);
  const { url } = await person.api.connections.start({
    provider: "google",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      domain,
      subject,
      askedAnd(
        authorization,
        "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/drive.readonly"
      )
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const email = `${subject}@${domain}`;
  const listed = await person.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === email);
  if (connection === undefined) {
    throw new Error(`Expected ${email}'s connection`);
  }
  ours.add(connection.id);
  return { connectionId: connection.id, subject, email };
};

/** How many times a file's content was read from `subject`'s Drive so far. */
export const driveContentReads = async (subject: string): Promise<number> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker");
  }
  const answer = await providers.fetch(
    `${driveSyncControlUrl}?${new URLSearchParams({ subject }).toString()}`
  );
  const { contentReads } = z
    .object({ contentReads: z.number() })
    .parse(await answer.json());
  return contentReads;
};

/** A Google Doc the person owns, shared as `permissions`. */
export const docFile = (
  id: string,
  owner: string,
  more: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: `${id} notes`,
  mimeType: doc,
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "1",
  ownedByMe: true,
  // At the top of their My Drive (drive-sync-fake.ts).
  parents: ["my-drive"],
  lastModifyingUser: { emailAddress: owner },
  permissions: [{ type: "user", role: "owner", emailAddress: owner }],
  ...more,
});

/** Shared with everyone in the company's domain, who can find it. */
export const withDomain = (owner: string) => [
  { type: "user", role: "owner", emailAddress: owner },
  { type: "domain", role: "reader", domain, allowFileDiscovery: true },
];

/** Whether `personId` recalls something holding `marker`, as themselves. */
export const finds = async (
  personId: string,
  marker: string
): Promise<boolean> => {
  const { items } = await recallAs(env, personId, {
    personal: true,
    question: marker,
    budget,
  });
  return items.some(
    ({ found, text }) => found !== "meaning" && text.includes(marker)
  );
};

/** The sync's events about `connectionId`, by action, with their counts. */
export const syncEvents = async (connectionId: string) => {
  const events = await allEvents();
  return events
    .filter(
      (event: AuditEvent) =>
        event.action.startsWith("brain.sync.") &&
        event.target?.type === "connection" &&
        event.target.id === connectionId
    )
    .map(({ action, detail }) => ({ action, detail }));
};

/** The fake clock's time now, as the last `later` set it. */
export const clockAt = (): number => at;

export const later = (ms: number): void => {
  at = Math.max(at, Date.now()) + ms;
};

/**
 * Runs the sync as the clock does, at the fake clock's time, on `given`.
 * Answers how many owed erasures failed.
 */
export const syncOn = async (given: Env): Promise<number> => {
  vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
  try {
    return await runSync(given);
  } finally {
    vi.useRealTimers();
  }
};

/** Another run takes the same page while the first is still applying it. */
export const overlappingRun = async (): Promise<void> => {
  later(pollMs);
  vi.setSystemTime(clockAt());
  await runSync(env);
};

/** An item claimed by a page (`claim`). */
export const claimStatement = /^insert into "brain_sync_items"/u;

/** A dropped place's erase taking its rows' keys (`eraseDroppedPlace`). */
export const takeKeysStatement = /"leaving" = "brain_sync_items"\."key"/u;

/** A delete of synced items: a dropped place's page of rows, or a disconnect's. */
export const deleteItemsStatement = /^delete from "brain_sync_items"/u;

/** A page's commit records its sequence before releasing the lease. */
export const commitStatement = /^insert into "brain_sync_sequences"/u;

/** The end of a dropped place's erase: its source deleted (`eraseDroppedPlace`). */
export const placeGoneStatement = /^delete from "brain_sync_sources"/u;

/**
 * Runs the sync as the clock does at `time`, a time of the test's own
 * rather than the shared clock's, with `given` to spend: the test's own
 * sources alone.
 */
export const syncAt = async (time: number, given?: Budget): Promise<void> => {
  vi.useFakeTimers({ toFake: ["Date"], now: time });
  try {
    await runSync(env, given);
  } finally {
    vi.useRealTimers();
  }
};

/** Runs the sync as the clock does, at the fake clock's time. */
export const sync = async (): Promise<void> => {
  vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
  try {
    await runSync(env);
  } finally {
    vi.useRealTimers();
  }
};

/**
 * One run of the sync as the clock runs it a poll after the last, with
 * connect's own sources of the test's connections due as its minute
 * passes: connect reads each person's own Drive (its declared sync) in
 * the run, and core takes the pages it read.
 */
export const syncDrives = async (): Promise<void> => {
  await dueNow();
  later(pollMs);
  await sync();
};

/** The speaker the real sync handed to the Brain for extraction of this version. */
export const queuedSpeaker = async (key: string, person?: string) =>
  await runInDurableObject(
    person === undefined ? sharedStore() : ownStoreOf(person),
    (_instance, state) => {
      const { speaker } = state.storage.sql
        .exec<{ speaker: string }>(
          "SELECT payload -> 'speaker' AS speaker FROM work_items WHERE kind = 'extract' AND key = ?",
          `sync:${key}`
        )
        .one();
      return speakerSchema.parse(JSON.parse(speaker));
    }
  );
