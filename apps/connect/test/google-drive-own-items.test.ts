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

/** A file the person owns in their own My Drive, its bytes a revision of its own. */
const own = (id: string, fields: Record<string, unknown> = {}): DriveFile => ({
  id,
  name: `${id}.pdf`,
  mimeType: pdf,
  size: "8",
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "5",
  headRevisionId: `rev-${id}`,
  ownedByMe: true,
  lastModifyingUser: { emailAddress: "Colleague@Acme.test" },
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
 * Has the declared sync's source listened for, as core's listener makes
 * it (no place: ""), and its index hold `ids`, as a page of them core took
 * would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  ids: readonly string[]
): Promise<void> => {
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
  const index = syncIndex(env, { connectionId, feed: declaredType, place: "" });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source: source.id,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (each) => ({ id: each, hash: await recordHash({ each }) }))
    ),
    deleted: [],
    checkpoint: "held",
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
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
      headRevisionId: undefined,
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
            headRevisionId: "rev-file-000-2",
            modifiedTime: "2026-11-12T08:00:00.000Z",
            lastModifyingUser: { emailAddress: "Anna@Acme.test" },
          })
        ),
        // Renamed: its content, and so its version, is the same.
        changeOf(
          own("file-001", {
            name: "Renamed.pdf",
            modifiedTime: "2026-11-12T08:00:00.000Z",
          })
        ),
        changeOf({ ...doc, modifiedTime: "2026-11-12T09:00:00.000Z" }),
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
        version: "rev-file-149",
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
        version: "rev-file-000-2",
        changedAt: "2026-11-12T08:00:00.000Z",
        title: "file-000.pdf",
        readers: [{ kind: "account", id: reader }],
        changedBy: "anna@acme.test",
        partOf: null,
      },
      renamed: {
        id: "file-001",
        kind: "file",
        version: "rev-file-001",
        changedAt: "2026-11-12T08:00:00.000Z",
        title: "Renamed.pdf",
        readers: [{ kind: "account", id: reader }],
        changedBy: "colleague@acme.test",
        partOf: null,
      },
      // Google's own formats have no revision of their bytes: when it
      // last changed is its version.
      doc: {
        id: "doc",
        kind: "file",
        version: "2026-11-12T09:00:00.000Z",
        changedAt: "2026-11-12T09:00:00.000Z",
        title: "Plan",
        readers: [{ kind: "account", id: reader }],
        changedBy: "colleague@acme.test",
        partOf: null,
      },
      checkpoint: JSON.stringify({ changes: { token: "own-3" } }),
    });
  });

  it("asks Drive for the account's own files and its own change feed, naming no drive, and Google's userinfo whose they are, before each page", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("plan")];
    google.changes["own-1"] = { newStartPageToken: "own-2", changes: [] };
    await readOn(connectionId, fresh());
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
    expect(requests()).toStrictEqual([
      `${userinfoHost}/v1/userinfo`,
      `${apisHost}/drive/v3/changes/startPageToken`,
      `${apisHost}/drive/v3/files?${listing.toString()}`,
      `${userinfoHost}/v1/userinfo`,
      `${apisHost}/drive/v3/changes?pageToken=own-1&pageSize=100`,
    ]);
  });

  it("reads no file where Google gives no verified address for the account: unverified, none, empty or unsaid", async () => {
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
    expect({ refusals, drive: sentToGoogle() }).toStrictEqual({
      refusals: {
        unverified: "failed",
        none: "failed",
        empty: "failed",
        unsaid: "failed",
      },
      drive: [],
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
    // The Brain's poll weighs no class as on (events.ts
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

  it("leaves out a file given away while its bytes came, and reads it once it holds still", async () => {
    const { id: connectionId } = await connected();
    google.files = [own("given"), own("kept")];
    google.contents = { given: "given", kept: "kept" };
    google.changesOnDownload = { given: { ownedByMe: false, version: "6" } };
    const first = await contentOf(connectionId, ["given", "kept"]);
    google.changesOnDownload = {};
    google.files = [own("given", { ownedByMe: true, version: "6" })];
    const again = await contentOf(connectionId, ["given"]);
    expect({ first, again }).toStrictEqual({
      first: { kept: pdfOf("kept") },
      again: { given: pdfOf("given") },
    });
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
