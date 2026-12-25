import { ownDriveContent } from "@grasp-os/connector-google-workspace/own-drive-items";
import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import type { Api } from "@grasp-os/runtime/connector";
import { syncErrors } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import {
  connectAccount,
  mailboxAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import {
  apisHost,
  fileIn,
  google,
  googleDrive,
  pdf,
  reset,
  sales,
  userinfoHost,
} from "./google-drive.ts";
import type { DriveFile } from "./google-drive.ts";
import { syncGrant } from "./google-scopes.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, outputOf } from "./tool-calls.ts";

// The Google Workspace connector's sync of a person's own Drive as the
// Brain's items (own-drive-items.ts), declared with `sync`, through
// connect's real isolate and egress, against the Drive fake its other
// syncs are tested on; and the read action it is carried by
// (`drive.changes.list`) through connect's call path. Drive has no path
// that holds a call to a person's own files, so what holds the sync and
// the tool there is their code, and what it must never do comes first:
// take a file shared with the person, one of a shared drive, or one in
// the bin as theirs; name any reader but the signed-in person, or one
// Google didn't verify; keep a file that went away; read the content of a
// file that isn't theirs; keep reading from a page token Drive no longer
// knows, or start over on a failure that isn't that; end a listing or a
// page of changes that was cut short.
//
// Who each file is shared with (drive-readers.ts) can go wrong too, and
// those ways come first in its tests: a reader named who the file isn't
// shared with (a permission inherited from a folder the file left, a
// deleted one, one inherited under a folder with limited access, one from
// a folder that isn't under the person's My Drive root or that the
// account can't see); a domain that can only open it by its link taken
// for the tenant, or "anyone with the link" for anyone; a page whose
// folders don't fit in its requests giving readers it couldn't work out;
// and a change of its sharing alone, or an un-share, never reaching core.
// What it says of each case is pinned to what the native sync it replaced
// said of it, but where it differs on purpose (own-drive-items.ts).
//
// Drive answers only a token that holds a scope its reference pages list
// for the call (google-scopes.ts), so a sync that needs more than Read
// own's rights fails here, not in a client's tenant.

const providers = fakeProviders();
const { internet, sentToGoogle } = googleDrive(providers);

const declaredType = "google-workspace/drive";
const tool = "drive.changes.list";

const docType = "application/vnd.google-apps.document";
const folderType = "application/vnd.google-apps.folder";

type Mode = "listing" | "changes";

/** The connected account's address, as Drive names it in a permission. */
let owner = "";

/** The owner's own permission of a file, as Drive lists it. */
const ownerPermission = () => ({
  type: "user",
  emailAddress: owner,
  role: "owner",
  permissionDetails: [{ inherited: false }],
});

/** A file the person owns in their own My Drive, at Drive's version of it. */
const own = (id: string, fields: Record<string, unknown> = {}): DriveFile => ({
  id,
  name: `${id}.pdf`,
  mimeType: pdf,
  size: "8",
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: `v-${id}`,
  ownedByMe: true,
  lastModifyingUser: { emailAddress: "Colleague@Acme.test" },
  parents: [google.root],
  permissions: [ownerPermission()],
  ...fields,
});

/**
 * A person's own Google connection, its token holding what `classes` ask
 * for, or else what the sync runs on (`syncGrant`), Drive holding nothing
 * of theirs yet.
 */
const connected = async (classes?: "read-own"[]) => {
  reset();
  google.files = [];
  const person = someone();
  const account = ownAccount(person, "google");
  owner = account.email;
  const id = await connectAccount(
    providers,
    person,
    classes === undefined ? { ...account, granted: syncGrant } : account,
    classes === undefined ? {} : { classes }
  );
  return { id, person, reader: account.email.toLowerCase() };
};

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through a fresh isolate and the egress, as
 * connect polls a sync without a place.
 */
const poll = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId));
  const connector = nativeConnector("google-workspace");
  const declared = connector?.manifest.events?.drive;
  const action =
    declared === undefined
      ? undefined
      : connector?.manifest.actions[declared.action];
  if (
    connection === undefined ||
    connector === undefined ||
    declared === undefined ||
    action === undefined
  ) {
    throw new Error(`No ${declaredType} to poll on ${connectionId}`);
  }
  const server = await eventServer(
    env,
    connection,
    connector,
    { action, declared },
    null,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: "drive",
    arguments: {},
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** A Brain item as a page carries it, read as far as the tests compare it by. */
const keptRecordSchema = z.looseObject({ id: z.string(), version: z.string() });
type KeptRecord = z.infer<typeof keptRecordSchema>;

/** One page of the declared sync, as connect takes it. */
const page = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const read = syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, mode, checkpoint)
  );
  return {
    ...read,
    records: read.records.map((record) => keptRecordSchema.parse(record)),
  };
};

/** What a refusal's data says: its code. */
const refusalDataSchema = z.looseObject({ code: z.string() });

/**
 * The code a poll of the declared sync was refused with: `error` for a
 * failure that names none, as a mistake of the caller's is.
 */
const refusalOf = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
): Promise<string> => {
  try {
    await poll(connectionId, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError && error.refusal?.data === undefined) {
      return "error";
    }
    if (error instanceof McpError) {
      return refusalDataSchema.parse(error.refusal?.data).code;
    }
    throw error;
  }
  return "answered";
};

/** The person's items as a reader of the declared sync keeps them, and where it goes on. */
interface Kept {
  items: Map<string, KeptRecord>;
  mode: Mode;
  checkpoint: string | null;
}

const fresh = (): Kept => ({
  items: new Map(),
  mode: "listing",
  checkpoint: null,
});

/**
 * Reads the declared sync from where `kept` is until nothing more is due
 * at once, keeping what the pages say as their reader does: a listing's
 * end drops what it didn't list, changes apply their records and
 * deletions. A listing goes on into changes. Returns the pages read.
 */
const readOn = async (connectionId: string, kept: Kept) => {
  const pages: Awaited<ReturnType<typeof page>>[] = [];
  let listed = new Map<string, KeptRecord>();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const read = await page(connectionId, kept.mode, kept.checkpoint);
    pages.push(read);
    kept.checkpoint = read.cursor;
    if (kept.mode === "listing") {
      for (const record of read.records) {
        listed.set(record.id, record);
      }
      if (read.hasMore) {
        continue;
      }
      kept.items = listed;
      listed = new Map();
      kept.mode = "changes";
      return pages;
    }
    for (const record of read.records) {
      kept.items.set(record.id, record);
    }
    for (const id of read.deleted ?? []) {
      kept.items.delete(id);
    }
    if (!read.hasMore) {
      return pages;
    }
  }
};

/**
 * The declared sync's source on `connectionId`, listened for as core's
 * listener makes it (no place: ""), and its index.
 */
const sourceOf = async (connectionId: string) => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: "",
      consumer: "brain",
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const source = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.resource, "")
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  return {
    source: source.id,
    index: syncIndex(env, { connectionId, feed: declaredType, place: "" }),
  };
};

/**
 * Stages a page of `stream` in the source's index as connect stages what
 * it read, each record by its hash, and commits it: the IDs it tells core
 * of as changed, an unchanged record told never again.
 */
const indexed = async (
  connectionId: string,
  stream: Mode,
  read: {
    records: readonly Record<string, unknown>[];
    deleted?: readonly string[];
    checkpoint: string;
  }
): Promise<string[]> => {
  const { source, index } = await sourceOf(connectionId);
  const at = await index.checkpoint(stream);
  const staged = await index.stage({
    source,
    stream,
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      read.records.map(async (record) => ({
        id: String(record.id),
        hash: await recordHash(z.json().parse(record)),
      }))
    ),
    deleted: [...(read.deleted ?? [])],
    checkpoint: read.checkpoint,
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  return staged.changed;
};

/**
 * Has the declared sync's source listened for, and its index hold `ids`,
 * as a page of them core took would: only what the index holds has its
 * content read.
 */
const held = async (
  connectionId: string,
  ids: readonly string[]
): Promise<void> => {
  await indexed(connectionId, "listing", {
    records: ids.map((each) => ({ id: each, each })),
    checkpoint: "held",
  });
};

/**
 * What connect answers core's read of `ids`' content, the index holding
 * them, by ID; or the code it refused with.
 */
const contentOf = async (connectionId: string, ids: readonly string[]) => {
  await held(connectionId, ids);
  try {
    const read = await exports.default.readSyncContent({
      connectionId,
      type: declaredType,
      place: "",
      ids: [...ids],
    });
    return Object.fromEntries(
      read.contents.map(({ id, content }) => [id, content])
    );
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

const pdfOf = (text: string) => ({
  type: "file",
  contentType: pdf,
  base64: btoa(text),
});

/** Each request that left connect for Google, as its host, path and query, but its `fields`. */
const requests = () =>
  internet.sent
    .filter(({ host }) => host === apisHost || host === userinfoHost)
    .map(({ host, path }) => {
      const url = new URL(`https://${host}${path}`);
      url.searchParams.delete("fields");
      return `${host}${url.pathname}${url.search}`;
    });

/** A change of the feed: the file as it now is, at `time`. */
const changeOf = (file: DriveFile, time = "2026-11-12T08:00:01.000Z") => ({
  fileId: file.id,
  time,
  file,
});

describe("a person's own Drive as the Brain's items", () => {
  it("says of each file they own its ID, version, title, time and who changed it, its one reader the signed-in address, through a listing over Google's pages, an edit, a rename, the bin, a deletion, a file given away or moved to a shared drive, one shared with them and folders", async () => {
    const { id: connectionId, reader } = await connected();
    const files = Array.from({ length: 150 }, (_, index) =>
      own(`file-${String(index).padStart(3, "0")}`)
    );
    const doc = own("doc", {
      name: "Plan",
      mimeType: docType,
      size: undefined,
      modifiedTime: "2026-11-11T10:00:00.000Z",
    });
    // Drive's answers hold what its query leaves out, too: the code holds
    // every file to the person's own, whatever Drive gives back.
    google.files = [
      ...files,
      doc,
      own("binned", { trashed: true }),
      own("folder", { mimeType: folderType }),
      own("in-sales", { driveId: sales.id }),
      fileIn(sales.id, "price-list"),
      own("theirs", { ownedByMe: false }),
    ];
    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    const listedIds = [...kept.items.keys()];

    google.changes["own-1"] = {
      nextPageToken: "own-2",
      changes: [
        changeOf(
          own("file-000", {
            version: "v-file-000-2",
            modifiedTime: "2026-11-12T08:00:00.000Z",
            lastModifyingUser: { emailAddress: "Anna@Acme.test" },
          })
        ),
        changeOf(
          own("file-001", {
            name: "Renamed.pdf",
            version: "v-file-001-2",
            modifiedTime: "2026-11-12T08:00:00.000Z",
          })
        ),
        changeOf({
          ...doc,
          modifiedTime: "2026-11-12T09:00:00.000Z",
          version: "v-doc-2",
        }),
        changeOf(own("file-002", { trashed: true })),
        { fileId: "file-003", removed: true, time: "2026-11-12T08:00:01.000Z" },
        changeOf(own("file-004", { ownedByMe: false })),
        changeOf(own("file-005", { driveId: sales.id, ownedByMe: false })),
        changeOf(own("shared-with-me", { ownedByMe: false })),
        changeOf(own("a-folder", { mimeType: folderType })),
      ],
    };
    google.changes["own-2"] = { newStartPageToken: "own-3", changes: [] };
    const changes = await readOn(connectionId, kept);

    expect({
      listingPages: listing.map(({ records, hasMore }) => ({
        records: records.length,
        hasMore,
      })),
      listedIds: listedIds.length,
      notListed: [
        "binned",
        "folder",
        "in-sales",
        "price-list",
        "theirs",
      ].filter((id) => kept.items.has(id)),
      listedFile: kept.items.get("file-149"),
      deleted: changes.flatMap(({ deleted }) => deleted ?? []),
      kept: kept.items.size,
      edited: kept.items.get("file-000"),
      renamed: kept.items.get("file-001"),
      doc: kept.items.get("doc"),
      checkpoint: kept.checkpoint,
    }).toStrictEqual({
      // Google's pages of 100 and 54: the second's three it doesn't hold
      // (in the bin, a folder, in a shared drive) left out.
      listingPages: [
        { records: 100, hasMore: true },
        { records: 51, hasMore: false },
      ],
      listedIds: 151,
      notListed: [],
      listedFile: {
        id: "file-149",
        kind: "file",
        version: "v-file-149",
        changedAt: "2026-11-10T09:00:00.000Z",
        title: "file-149.pdf",
        readers: [{ kind: "account", id: reader }],
        changedBy: "colleague@acme.test",
        partOf: null,
      },
      // Each gone the way Drive says it, and one the Brain never held.
      deleted: [
        "file-002",
        "file-003",
        "file-004",
        "file-005",
        "shared-with-me",
      ],
      kept: 147,
      edited: {
        id: "file-000",
        kind: "file",
        version: "v-file-000-2",
        changedAt: "2026-11-12T08:00:00.000Z",
        title: "file-000.pdf",
        readers: [{ kind: "account", id: reader }],
        changedBy: "anna@acme.test",
        partOf: null,
      },
      renamed: {
        id: "file-001",
        kind: "file",
        version: "v-file-001-2",
        changedAt: "2026-11-12T08:00:00.000Z",
        title: "Renamed.pdf",
        readers: [{ kind: "account", id: reader }],
        changedBy: "colleague@acme.test",
        partOf: null,
      },
      doc: {
        id: "doc",
        kind: "file",
        version: "v-doc-2",
        changedAt: "2026-11-12T09:00:00.000Z",
        title: "Plan",
        readers: [{ kind: "account", id: reader }],
        changedBy: "colleague@acme.test",
        partOf: null,
      },
      checkpoint: JSON.stringify({ changes: { token: "own-3" } }),
    });
  });

  it("asks Drive for the account's own files and its own change feed, naming no drive, and Google's userinfo whose they are, on each page", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("plan")];
    google.changes["own-1"] = { newStartPageToken: "own-2", changes: [] };
    await readOn(connectionId, fresh());
    const listed = requests();
    await readOn(connectionId, {
      items: new Map(),
      mode: "changes",
      checkpoint: JSON.stringify({ changes: { token: "own-1" } }),
    });
    const listing = new URLSearchParams({
      corpora: "user",
      q: `'me' in owners and trashed = false and mimeType != '${folderType}'`,
      orderBy: "createdTime",
      pageSize: "100",
    });
    // Each page's requests go at once, so in any order.
    expect({
      listed: listed.toSorted(),
      changed: requests().slice(listed.length).toSorted(),
    }).toStrictEqual({
      listed: [
        `${userinfoHost}/v1/userinfo`,
        `${apisHost}/drive/v3/changes/startPageToken`,
        `${apisHost}/drive/v3/files?${listing.toString()}`,
      ].toSorted(),
      changed: [
        `${userinfoHost}/v1/userinfo`,
        `${apisHost}/drive/v3/changes?pageToken=own-1&pageSize=100`,
      ].toSorted(),
    });
  });

  it("passes on no file where Google gives no verified address for the account: unverified, none, empty or unsaid", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("plan")];
    const answers: Record<string, Record<string, unknown>> = {
      unverified: { email: "someone@acme.test", email_verified: false },
      none: { email_verified: true },
      empty: { email: "", email_verified: true },
      unsaid: { email: "someone@acme.test" },
    };
    const refusals: Record<string, string> = {};
    for (const [name, answer] of Object.entries(answers)) {
      google.userinfo = answer;
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      refusals[name] = await refusalOf(connectionId, "listing", null);
    }
    expect({ refusals }).toStrictEqual({
      refusals: {
        unverified: "failed",
        none: "failed",
        empty: "failed",
        unsaid: "failed",
      },
    });
  });

  it("starts a new listing from a page token Drive no longer knows, and fails as Drive answers one it sent none kept for, or a page cut short", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("plan")];
    const changesAt = JSON.stringify({ changes: { token: "own-1" } });
    const outcomes: Record<string, string> = {};
    for (const status of [410, 404]) {
      google.gone = { "own-1": status, "1": status };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      outcomes[`changes ${status}`] = await refusalOf(
        connectionId,
        "changes",
        changesAt
      );
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      outcomes[`listing ${status}`] = await refusalOf(
        connectionId,
        "listing",
        JSON.stringify({ listing: { token: "1", began: "own-1" } })
      );
      google.gone = { "": status };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Google's at a time
      outcomes[`first page ${status}`] = await refusalOf(
        connectionId,
        "listing",
        null
      );
    }
    google.gone = {};
    google.incomplete = true;
    outcomes.incomplete = await refusalOf(connectionId, "listing", null);
    google.changes["own-1"] = { changes: [changeOf(own("plan"))] };
    outcomes["no token on"] = await refusalOf(
      connectionId,
      "changes",
      changesAt
    );
    outcomes.unwritten = await refusalOf(connectionId, "changes", "{}");
    expect(outcomes).toStrictEqual({
      "changes 410": "restart",
      "listing 410": "restart",
      "first page 410": "gone",
      "changes 404": "restart",
      "listing 404": "restart",
      "first page 404": "not_found",
      incomplete: "failed",
      "no token on": "failed",
      unwritten: "restart",
    });
  });

  it("lists the person's files and reads their content on a connection that holds only Read own's rights", async () => {
    const { id: connectionId, reader } = await connected(["read-own"]);
    google.files = [own("plan")];
    google.contents.plan = "my plan";
    const kept = fresh();
    await readOn(connectionId, kept);
    expect({
      readers: kept.items.get("plan")?.readers,
      content: await contentOf(connectionId, ["plan"]),
    }).toStrictEqual({
      readers: [{ kind: "account", id: reader }],
      content: { plan: pdfOf("my plan") },
    });
  });

  it("is refused on a grant from before Read own read Drive, and asks its person to connect again, in place, once a call of the change feed is refused for want of it", async () => {
    reset();
    google.files = [own("plan")];
    const person = someone();
    // The defaults' grant from before Read own read Drive: what a consent
    // with Change own alone on is granted.
    const beforeDrive = syncGrant
      .split(" ")
      .filter((right) => !right.endsWith("/auth/drive.readonly"))
      .join(" ");
    const id = await connectAccount(
      providers,
      person,
      { ...ownAccount(person, "google"), granted: beforeDrive },
      { classes: ["change-own"] }
    );
    const statuses = async () => {
      const listed = await exports.default.listConnections(person);
      return listed.map(({ status }) => status);
    };
    // The Brain's poll weighs no class as on (brain-sources.ts
    // `syncBrainSources`): refused, it fails as any poll does.
    const polled = await refusalOf(id, "listing", null);
    const afterPoll = await statuses();
    const called = await outcome(
      callTool({ id, person }, tool, { pageToken: "own-1" })
    );
    expect({
      polled,
      afterPoll,
      called,
      afterCall: await statuses(),
    }).toStrictEqual({
      polled: "access_denied",
      afterPoll: ["active"],
      called: "connect.connection_inactive",
      afterCall: ["needs_reauth"],
    });
  });

  it("is read on a company connection for nobody: the Brain reads a sync without places on a person's own connection alone", async () => {
    reset();
    google.files = [own("plan")];
    google.contents.plan = "my plan";
    const connectionId = await connectAccount(
      providers,
      someone("admin"),
      { ...mailboxAccount("google"), granted: syncGrant },
      { provider: "google", scope: "shared" }
    );
    const before = sentToGoogle().length;
    expect({
      content: await contentOf(connectionId, ["plan"]),
      sent: sentToGoogle().slice(before),
    }).toStrictEqual({ content: "sync.not_found", sent: [] });
  });
});

/** A user's permission of a file, added on the file itself. */
const sharedOn = (
  emailAddress: string,
  fields: Record<string, unknown> = {}
) => ({
  type: "user",
  emailAddress,
  role: "reader",
  permissionDetails: [{ inherited: false }],
  ...fields,
});

/** A user's permission of a file it inherits from a folder above it. */
const inherited = (emailAddress: string) => ({
  type: "user",
  emailAddress,
  role: "reader",
  permissionDetails: [{ inherited: true }],
});

/** A permission added on the file itself, as Drive may leave its fields out. */
const unsaid = (fields: Record<string, unknown>) => ({
  role: "reader",
  permissionDetails: [{ inherited: false }],
  ...fields,
});

/** A file the person owns in the folders `parents`, shared on a folder above it. */
const inheritingIn = (parents: string[]) =>
  own("inherits", {
    parents,
    permissions: [ownerPermission(), inherited("colleague@acme.test")],
  });

/** A folder, the person's unless `fields` says otherwise, in their My Drive root. */
const folderOf = (
  id: string,
  fields: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: id,
  mimeType: folderType,
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "1",
  ownedByMe: true,
  parents: [google.root],
  inheritedPermissionsDisabled: false,
  ...fields,
});

/** What the declared sync on `connectionId` says each file's readers are, through a listing. */
const declaredReaders = async (connectionId: string) => {
  const kept = fresh();
  await readOn(connectionId, kept);
  return Object.fromEntries(
    [...kept.items].map(([id, record]) => [id, record.readers])
  );
};

/** The requests for folders sent since `before`: the root's, and their listing's. */
const folderReadsSince = (before: number): number =>
  sentToGoogle()
    .slice(before)
    .filter((url) => {
      const q = url.searchParams.get("q") ?? "";
      return q.includes(" in parents") || q.startsWith("mimeType = ");
    }).length;

/** Each record's version and readers, by ID. */
const versionsAndReaders = (records: readonly KeptRecord[] = []) =>
  Object.fromEntries(
    records.map(({ id, version, readers }) => [id, { version, readers }])
  );

describe("who each file of a person's own Drive is shared with", () => {
  it("names the readers the native sync named, case by case, but where it works them out where the native sync couldn't, or leaves out what it can't list", async () => {
    const { id: connectionId, reader } = await connected();
    const colleague = "colleague@acme.test";
    const me = { kind: "account", id: reader };
    const them = { kind: "account", id: colleague };
    google.refused = new Set(["hidden"]);
    google.unlisted = new Set(["unlisted"]);
    const folders = [
      folderOf("team"),
      folderOf("hr", { inheritedPermissionsDisabled: true }),
      folderOf("payroll", { parents: ["hr"] }),
      // Someone else's folders: one with limited access in the person's
      // Drive, one at the top of their own, not under the person's root.
      folderOf("their-limited", {
        ownedByMe: false,
        parents: ["team"],
        inheritedPermissionsDisabled: true,
      }),
      folderOf("their-top", { ownedByMe: false, parents: undefined }),
      folderOf("hidden"),
      folderOf("unlisted"),
      folderOf("loop-a", { parents: ["loop-b"] }),
      folderOf("loop-b", { parents: ["loop-a"] }),
      folderOf("in-two", { parents: ["team", google.root] }),
    ];
    const cases: Record<string, Record<string, unknown>> = {
      "at-top": { permissions: [ownerPermission(), sharedOn(colleague)] },
      // Shared on a folder with no limited access above it: it counts.
      "in-open-folder": {
        parents: ["team"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "in-limited": {
        parents: ["hr"],
        permissions: [
          ownerPermission(),
          inherited(colleague),
          sharedOn("hr@acme.test"),
        ],
      },
      "two-below-limited": {
        parents: ["payroll"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "in-their-limited": {
        parents: ["their-limited"],
        permissions: [
          ownerPermission(),
          inherited("them@partner.test"),
          sharedOn(colleague),
        ],
      },
      "under-their-top": {
        parents: ["their-top"],
        permissions: [ownerPermission(), inherited("them@partner.test")],
      },
      "in-hidden": {
        parents: ["hidden"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "shared-on-itself-in-hidden": {
        parents: ["hidden"],
        permissions: [ownerPermission(), sharedOn(colleague)],
      },
      "in-unlisted": {
        parents: ["unlisted"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "in-a-loop": {
        parents: ["loop-a"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      // More than one folder: no one chain says what it inherits.
      "in-two-folders": {
        parents: ["team", google.root],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "in-a-folder-in-two": {
        parents: ["in-two"],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "in-no-folder": {
        parents: undefined,
        permissions: [ownerPermission(), inherited(colleague)],
      },
      // A folder named "" is none: never the root.
      "in-unnamed-folder": {
        parents: [""],
        permissions: [ownerPermission(), inherited(colleague)],
      },
      "no-permissions": { permissions: undefined },
      "share-deleted": {
        permissions: [
          ownerPermission(),
          sharedOn("left@acme.test", { deleted: true }),
        ],
      },
      "every-kind": {
        permissions: [
          ownerPermission(),
          {
            type: "group",
            emailAddress: "Sales@Acme.test",
            role: "reader",
            permissionDetails: [{ inherited: false }],
          },
          {
            type: "domain",
            domain: "Acme.test",
            allowFileDiscovery: true,
            role: "reader",
            permissionDetails: [{ inherited: false }],
          },
          {
            type: "domain",
            domain: "partner.test",
            allowFileDiscovery: false,
            role: "reader",
            permissionDetails: [{ inherited: false }],
          },
          {
            type: "anyone",
            role: "reader",
            permissionDetails: [{ inherited: false }],
          },
        ],
      },
      // Inherited and added on the file itself too: it counts.
      "also-on-itself-under-limited": {
        parents: ["hr"],
        permissions: [
          ownerPermission(),
          {
            type: "user",
            emailAddress: colleague,
            role: "reader",
            permissionDetails: [{ inherited: true }, { inherited: false }],
          },
        ],
      },
      // Under limited access, a permission that doesn't say it was added
      // on the file itself doesn't count; the owner's counts by its role.
      "details-unsaid-under-limited": {
        parents: ["hr"],
        permissions: [
          ownerPermission(),
          { type: "user", emailAddress: colleague, role: "reader" },
          {
            type: "user",
            emailAddress: "hr@acme.test",
            role: "reader",
            permissionDetails: [],
          },
        ],
      },
      "owner-details-unsaid-under-limited": {
        parents: ["hr"],
        permissions: [{ type: "user", emailAddress: owner, role: "owner" }],
      },
      // A domain that doesn't say it finds the file in its own search is a
      // link; a user or a group with no address, and a kind Grasp doesn't
      // know, name nobody.
      "discovery-unsaid": {
        permissions: [
          ownerPermission(),
          unsaid({ type: "domain", domain: "acme.test" }),
        ],
      },
      "nobody-named": {
        permissions: [
          ownerPermission(),
          unsaid({ type: "user" }),
          unsaid({ type: "group" }),
          unsaid({ type: "robot", emailAddress: colleague }),
        ],
      },
      "link-under-limited": {
        parents: ["hr"],
        permissions: [
          ownerPermission(),
          {
            type: "anyone",
            role: "reader",
            permissionDetails: [{ inherited: true }],
          },
        ],
      },
    };
    google.files = [
      ...folders,
      ...Object.entries(cases).map(([id, fields]) => own(id, fields)),
    ];
    for (const id of Object.keys(cases)) {
      google.contents[id] = id;
    }
    google.changes["own-1"] = { newStartPageToken: "own-1", changes: [] };

    const declared = await declaredReaders(connectionId);
    expect(
      Object.fromEntries(Object.keys(cases).map((id) => [id, declared[id]]))
    ).toStrictEqual({
      "at-top": [me, them],
      "in-open-folder": [me, them],
      // Under limited access, only the owner and who it was shared with on
      // the file itself, as near as the folder or two above.
      "in-limited": [me, { kind: "account", id: "hr@acme.test" }],
      "two-below-limited": [me],
      "in-their-limited": [me, them],
      // A chain that doesn't reach the root, a folder the account can't
      // see, one that comes back on itself, a file in no folder or in one
      // named "", and no permissions at all: no readers, as the native
      // sync gave none.
      "under-their-top": null,
      "in-hidden": null,
      // Shared on itself, it is the colleague's under any folder, where
      // the native sync gave none for a folder it couldn't read.
      "shared-on-itself-in-hidden": [me, them],
      // A folder its listing leaves out: none rather than a guess, where
      // the native sync read it by its ID.
      "in-unlisted": null,
      "in-a-loop": null,
      "in-two-folders": null,
      "in-a-folder-in-two": null,
      "in-no-folder": null,
      "in-unnamed-folder": null,
      "no-permissions": null,
      "share-deleted": [me],
      // A domain that finds it in its own search is its tenant; one that
      // only has its link, and anyone with the link, are links: nobody.
      "every-kind": [
        me,
        { kind: "group", id: "sales@acme.test" },
        { kind: "tenant", id: "acme.test" },
        { kind: "link" },
        { kind: "link" },
      ],
      "also-on-itself-under-limited": [me, them],
      "link-under-limited": [me],
      "details-unsaid-under-limited": [me],
      "owner-details-unsaid-under-limited": [me],
      "discovery-unsaid": [me, { kind: "link" }],
      "nobody-named": [me],
    });
  });

  it("names the owner whatever Drive lists, and nobody but the owner for a file shared with nobody", async () => {
    const { id: connectionId, reader } = await connected();
    google.files = [
      own("listed-owner"),
      own("unlisted-owner", { permissions: [sharedOn("colleague@acme.test")] }),
      own("shared-with-nobody", { permissions: [] }),
    ];
    await expect(declaredReaders(connectionId)).resolves.toStrictEqual({
      "listed-owner": [{ kind: "account", id: reader }],
      "unlisted-owner": [
        { kind: "account", id: reader },
        { kind: "account", id: "colleague@acme.test" },
      ],
      "shared-with-nobody": [{ kind: "account", id: reader }],
    });
  });

  it("lists the folders once a page, however many files need them, within 3 requests: one folder more and those files have no readers, the rest theirs", async () => {
    const outcomes: unknown[] = [];
    const expected: unknown[] = [];
    for (const folders of [200, 201]) {
      // oxlint-disable-next-line no-await-in-loop -- one Drive after another
      const { id: connectionId, reader } = await connected();
      // Google answers 100 folders a request here, as it may answer fewer
      // than asked: the root's request and 2 of the listing hold 200.
      google.files = [
        folderOf("team"),
        ...Array.from({ length: folders - 1 }, (_, index) =>
          folderOf(`shared-${index}`, { ownedByMe: false })
        ),
        own("inherits-a", {
          parents: ["team"],
          permissions: [ownerPermission(), inherited("colleague@acme.test")],
        }),
        own("inherits-b", {
          parents: ["team"],
          permissions: [ownerPermission(), inherited("colleague@acme.test")],
        }),
        own("shared-on-itself", {
          parents: ["team"],
          permissions: [ownerPermission(), sharedOn("colleague@acme.test")],
        }),
      ];
      const before = sentToGoogle().length;
      // oxlint-disable-next-line no-await-in-loop -- one Drive after another
      const readers = await declaredReaders(connectionId);
      outcomes.push({
        folders,
        folderReads: folderReadsSince(before),
        readers,
      });
      const shared = [
        { kind: "account", id: reader },
        { kind: "account", id: "colleague@acme.test" },
      ];
      // The 201st folder doesn't fit: what may inherit gets none.
      const fits = folders === 200;
      expected.push({
        folders,
        folderReads: 3,
        readers: {
          "inherits-a": fits ? shared : null,
          "inherits-b": fits ? shared : null,
          "shared-on-itself": shared,
        },
      });
    }
    expect(outcomes).toStrictEqual(expected);
  });

  it("reads no folder for a page whose files are shared only on themselves, and gives those that may inherit no readers where the root can't be found", async () => {
    const { id: connectionId, reader } = await connected();
    google.files = [
      own("plan", {
        permissions: [ownerPermission(), sharedOn("colleague@acme.test")],
      }),
    ];
    const before = sentToGoogle().length;
    const alone = await declaredReaders(connectionId);
    const folderReads = folderReadsSince(before);
    const fileFields = sentToGoogle()
      .slice(before)
      .find(({ pathname }) => pathname === "/drive/v3/files")
      ?.searchParams.get("fields");
    // Nothing in the root: no child names it.
    google.files = [
      folderOf("team", { parents: ["elsewhere"] }),
      own("inherits", {
        parents: ["team"],
        permissions: [ownerPermission(), inherited("colleague@acme.test")],
      }),
    ];
    const rootlessFrom = sentToGoogle().length;
    const rootless = await declaredReaders(connectionId);
    expect({
      alone,
      folderReads,
      // Each file with where it is and whom it is shared with, inherited or not.
      fileFields: fileFields?.includes(
        ",parents,permissions(type,emailAddress,domain,allowFileDiscovery,deleted,role,permissionDetails(inherited))"
      ),
      rootless,
      // The root, by a child of it.
      rootRead: sentToGoogle()
        .slice(rootlessFrom)
        .filter(
          (url) => url.searchParams.get("q")?.includes(" in parents") === true
        )
        .map((url) => Object.fromEntries(url.searchParams)),
    }).toStrictEqual({
      alone: {
        plan: [
          { kind: "account", id: reader },
          { kind: "account", id: "colleague@acme.test" },
        ],
      },
      folderReads: 0,
      fileFields: true,
      rootless: { inherits: null },
      rootRead: [
        {
          corpora: "user",
          q: "'root' in parents",
          pageSize: "1",
          fields: "files(parents)",
        },
      ],
    });
  });

  it("lists the folders with where each is and whether its access is limited, gives no readers to what may inherit where Drive says the listing is incomplete, and waits where Drive rate limits it", async () => {
    const { id: connectionId } = await connected();
    const inherits = own("inherits", {
      parents: ["team"],
      permissions: [ownerPermission(), inherited("colleague@acme.test")],
    });
    google.files = [folderOf("team"), inherits];
    google.changes["own-1"] = {
      newStartPageToken: "own-2",
      changes: [changeOf(inherits)],
    };
    const changesAt = JSON.stringify({ changes: { token: "own-1" } });
    const before = sentToGoogle().length;
    const whole = await page(connectionId, "changes", changesAt);
    const listed = sentToGoogle()
      .slice(before)
      .filter(
        (url) => url.searchParams.get("q")?.startsWith("mimeType = ") === true
      )
      .map((url) => Object.fromEntries(url.searchParams));
    google.incomplete = true;
    const incomplete = await page(connectionId, "changes", changesAt);
    google.incomplete = false;
    google.refusedQuery = {
      q: `mimeType = '${folderType}' and trashed = false`,
      status: 403,
      reason: "rateLimitExceeded",
    };
    const limited = await refusalOf(connectionId, "changes", changesAt);
    expect({
      whole: whole.records.map(({ readers }) => readers),
      listed,
      incomplete: incomplete.records.map(({ readers }) => readers),
      limited,
    }).toStrictEqual({
      whole: [
        [
          { kind: "account", id: owner.toLowerCase() },
          { kind: "account", id: "colleague@acme.test" },
        ],
      ],
      listed: [
        {
          corpora: "user",
          q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
          pageSize: "1000",
          fields:
            "nextPageToken,incompleteSearch,files(id,parents,inheritedPermissionsDisabled)",
        },
      ],
      incomplete: [null],
      limited: "throttled",
    });
  });

  it("takes where the change feed stands before it asks for any file, so a file edited once its listing was answered comes in the changes after it", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("plan")];
    google.changes["own-1"] = {
      newStartPageToken: "own-2",
      changes: [changeOf(own("plan", { version: "v-plan-2" }))],
    };
    google.changes["own-2"] = { newStartPageToken: "own-2", changes: [] };
    // Edited as soon as Drive answered the listing: the feed stands past
    // the edit from then on.
    google.listed = () => {
      google.start = "own-2";
    };
    const kept = fresh();
    await readOn(connectionId, kept);
    const listed = kept.items.get("plan")?.version;
    await readOn(connectionId, kept);
    expect({
      listed,
      changed: kept.items.get("plan")?.version,
    }).toStrictEqual({ listed: "v-plan", changed: "v-plan-2" });
  });

  it("sends who the person is beside where the change feed stands, then the page of files, then the root beside the first page of folders, and who the person is beside a page of changes", async () => {
    const { id: connectionId, reader } = await connected();
    const plan = own("plan", {
      parents: ["team"],
      permissions: [ownerPermission(), inherited("colleague@acme.test")],
    });
    google.files = [folderOf("team"), plan];
    google.changes["own-1"] = {
      newStartPageToken: "own-2",
      changes: [changeOf({ ...plan, permissions: [ownerPermission()] })],
    };
    // Each batch is answered only once all of it has arrived. The files
    // wait for the start token: a change made after it is in the feed.
    google.together = [2, 1, 2];
    const listed = await page(connectionId, "listing", null);
    google.together = [2];
    const changed = await page(
      connectionId,
      "changes",
      JSON.stringify({ changes: { token: "own-1" } })
    );
    const me = { kind: "account", id: reader };
    expect({
      listed: listed.records.map(({ id, readers }) => ({ id, readers })),
      changed: changed.records.map(({ id, readers }) => ({ id, readers })),
    }).toStrictEqual({
      listed: [
        {
          id: "plan",
          readers: [me, { kind: "account", id: "colleague@acme.test" }],
        },
      ],
      changed: [{ id: "plan", readers: [me] }],
    });
  });

  it("gives no readers to what may inherit where Drive names an empty folder, a file's, a folder's above it, or the root a child of it names, and goes on with the rest of the page", async () => {
    const { id: connectionId, reader } = await connected();
    const me = { kind: "account", id: reader };
    const readersOf = async () => {
      const kept = fresh();
      await readOn(connectionId, kept);
      return [...kept.items.values()].map(({ id, readers }) => ({
        id,
        readers,
      }));
    };
    const onItself = own("on-itself", {
      permissions: [ownerPermission(), sharedOn("colleague@acme.test")],
    });
    const said: Record<string, unknown> = {};
    google.files = [inheritingIn([""]), onItself];
    said.file = await readersOf();
    google.files = [
      folderOf("team", { parents: [""] }),
      inheritingIn(["team"]),
      onItself,
    ];
    said.folder = await readersOf();
    // The root's child names "" as the root: a folder at "" would seem at
    // the top of the person's My Drive.
    google.root = "";
    google.files = [inheritingIn([""]), onItself];
    said.root = await readersOf();
    const answered = [
      { id: "inherits", readers: null },
      {
        id: "on-itself",
        readers: [me, { kind: "account", id: "colleague@acme.test" }],
      },
    ];
    expect(said).toStrictEqual({
      file: answered,
      folder: answered,
      root: answered,
    });
  });

  it("tells core of a change of a file's sharing alone, an un-share and a move out of a shared folder, each as a changed record of its readers at the same version, and of nothing unchanged", async () => {
    const { id: connectionId, reader } = await connected();
    const colleague = "colleague@acme.test";
    const plan = own("plan");
    const notes = own("notes", {
      permissions: [ownerPermission(), sharedOn(colleague)],
    });
    const brief = own("brief", {
      parents: ["team"],
      permissions: [ownerPermission(), inherited(colleague)],
    });
    const still = own("still");
    google.files = [folderOf("team"), plan, notes, brief, still];
    const kept = fresh();
    const [listed] = await readOn(connectionId, kept);
    const listing = await indexed(connectionId, "listing", {
      records: listed?.records ?? [],
      checkpoint: kept.checkpoint ?? "",
    });

    // Shared on itself; un-shared; moved to the top, its inherited share
    // gone with the folder it left; and one unchanged, its change read
    // again.
    google.changes["own-1"] = {
      newStartPageToken: "own-2",
      changes: [
        changeOf({
          ...plan,
          permissions: [ownerPermission(), sharedOn(colleague)],
        }),
        changeOf({ ...notes, permissions: [ownerPermission()] }),
        changeOf({
          ...brief,
          parents: [google.root],
          permissions: [ownerPermission()],
        }),
        changeOf(still),
      ],
    };
    const [changed] = await readOn(connectionId, kept);
    const told = await indexed(connectionId, "changes", {
      records: changed?.records ?? [],
      checkpoint: kept.checkpoint ?? "",
    });
    const me = { kind: "account", id: reader };
    const them = { kind: "account", id: colleague };
    expect({
      listing: listing.toSorted(),
      listed: versionsAndReaders(listed?.records),
      told: told.toSorted(),
      changed: versionsAndReaders(changed?.records),
    }).toStrictEqual({
      listing: ["brief", "notes", "plan", "still"],
      listed: {
        plan: { version: "v-plan", readers: [me] },
        notes: { version: "v-notes", readers: [me, them] },
        brief: { version: "v-brief", readers: [me, them] },
        still: { version: "v-still", readers: [me] },
      },
      told: ["brief", "notes", "plan"],
      changed: {
        plan: { version: "v-plan", readers: [me, them] },
        notes: { version: "v-notes", readers: [me] },
        brief: { version: "v-brief", readers: [me] },
        still: { version: "v-still", readers: [me] },
      },
    });
  });
});

describe("a person's own Drive's content", () => {
  it("reads a stored file's bytes and a document as text, and none, downloading nothing, for a file not theirs, in a shared drive, in the bin or gone", async () => {
    const { id: connectionId } = await connected();
    google.files = [
      own("mine"),
      own("doc", { mimeType: docType, size: undefined }),
      own("theirs", { ownedByMe: false }),
      own("in-sales", { driveId: sales.id }),
      own("binned", { trashed: true }),
    ];
    for (const { id } of google.files) {
      google.contents[id] = `bytes of ${id}`;
    }
    const ids = ["mine", "doc", "theirs", "in-sales", "binned", "vanished"];
    const before = sentToGoogle().length;
    const read = await contentOf(connectionId, ids);
    expect({
      read,
      downloads: sentToGoogle()
        .slice(before)
        .filter(
          (url) =>
            url.searchParams.get("alt") === "media" ||
            url.pathname.endsWith("/export")
        )
        .map(({ pathname }) => pathname.split("/")[4]),
    }).toStrictEqual({
      read: {
        mine: pdfOf("bytes of mine"),
        doc: { type: "text", text: "bytes of doc" },
        theirs: null,
        "in-sales": null,
        binned: null,
        vanished: null,
      },
      downloads: ["mine", "doc"],
    });
  });

  it("answers each file's content with Drive's version it read it at, none with the version it moved to for a file shared or edited while its bytes came, and none for one given away meanwhile", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("given"), own("shared"), own("kept")];
    google.contents = { given: "given", shared: "shared", kept: "kept" };
    google.changesOnDownload = {
      given: { ownedByMe: false, version: "v-given-2" },
      shared: { version: "v-shared-2" },
    };
    await held(connectionId, ["given", "shared", "kept"]);
    const read = await exports.default.readSyncContent({
      connectionId,
      type: declaredType,
      place: "",
      ids: ["given", "shared", "kept"],
    });
    expect(read.contents).toStrictEqual([
      { id: "given", content: null },
      { id: "shared", content: null, version: "v-shared-2", moved: true },
      { id: "kept", content: pdfOf("kept"), version: "v-kept" },
    ]);
  });

  // A stub, as the deadline is the isolate's own: no test through connect can pass it.
  it("sends nothing once the deadline it is handed has passed", async () => {
    const asked: string[] = [];
    const refuse = (route: string): never => {
      asked.push(route);
      throw new Error("Not reached");
    };
    const api: Api = {
      get: async (route: string) => await Promise.resolve(refuse(route)),
      head: async (route: string) => await Promise.resolve(refuse(route)),
      post: async (route: string) => await Promise.resolve(refuse(route)),
      put: async (route: string) => await Promise.resolve(refuse(route)),
      patch: async (route: string) => await Promise.resolve(refuse(route)),
    };
    const read = await ownDriveContent({ ids: ["a", "b"], deadline: 0 }, api);
    expect({ read, asked }).toStrictEqual({ read: [], asked: [] });
  });
});

describe("the tool of the person's own Drive's change feed", () => {
  it("lists the changes of the files the person owns in My Drive alone, naming no drive, on Read own's rights", async () => {
    const connection = await connected(["read-own"]);
    google.changes["own-7"] = {
      nextPageToken: "own-8",
      newStartPageToken: "own-9",
      changes: [
        changeOf(own("mine")),
        changeOf(own("binned", { trashed: true })),
        changeOf(own("theirs", { ownedByMe: false })),
        changeOf(own("in-sales", { driveId: sales.id, ownedByMe: false })),
        { fileId: "gone", removed: true, time: "2026-11-12T08:00:01.000Z" },
      ],
    };
    const before = internet.sent.length;
    const output = await outputOf(
      callTool(connection, tool, { pageToken: "own-7" })
    );
    expect({
      output,
      sent: internet.sent.slice(before).map(({ path }) => {
        const url = new URL(`https://${apisHost}${path}`);
        url.searchParams.delete("fields");
        return `${url.pathname}${url.search}`;
      }),
    }).toStrictEqual({
      output: {
        items: [
          {
            fileId: "mine",
            time: "2026-11-12T08:00:01.000Z",
            file: {
              id: "mine",
              name: "mine.pdf",
              mimeType: pdf,
              size: "8",
              modifiedTime: "2026-11-10T09:00:00.000Z",
              parents: ["my-drive"],
              ownedByMe: true,
            },
          },
          {
            fileId: "binned",
            time: "2026-11-12T08:00:01.000Z",
            file: {
              id: "binned",
              name: "binned.pdf",
              mimeType: pdf,
              size: "8",
              modifiedTime: "2026-11-10T09:00:00.000Z",
              parents: ["my-drive"],
              trashed: true,
              ownedByMe: true,
            },
          },
        ],
        next: "own-8",
      },
      sent: ["/drive/v3/changes?pageToken=own-7&pageSize=50"],
    });
  });
});
