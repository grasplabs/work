import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  agentFor,
  callAs,
  connectAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import {
  apisHost,
  fileIn,
  google,
  googleDrive,
  legal,
  pdf,
  reset,
  sales,
} from "./google-drive.ts";
import type { DriveFile } from "./google-drive.ts";
import { syncGrant } from "./google-scopes.ts";
import { fakeProviders } from "./oauth-provider.ts";
import {
  callTool as call,
  outputOf,
  parsedRequests,
  resultOf,
  retryable,
  toolError,
} from "./tool-calls.ts";
import type { Connection } from "./tool-calls.ts";

// The Google Workspace connector's listing of a person's own Drive
// (`drive.files.root.list`) and of the shared drives they are a member of
// (`drive.drives.list`), through connect's real call path: capability,
// policy, a fresh isolate, the egress, and back, against the Drive fake
// the connector's syncs are tested on. Drive has no path that holds a call
// to a person's own files, so what the listing must never do comes first:
// pass on a shared drive's file, or one in the bin, as the person's own;
// answer one person with what another's connection holds; or go on
// reading for a person whose connection it isn't.
//
// Drive answers only a token that holds a scope its reference pages list
// for the call (google-scopes.ts), so a tool that needs more than the
// connection is granted today fails here.

const providers = fakeProviders();
const { internet } = googleDrive(providers);

const ownFiles = "drive.files.root.list";
const sharedDrives = "drive.drives.list";

const folderType = "application/vnd.google-apps.folder";

/**
 * A person's own Google connection, granted what a consent asks today,
 * Drive holding no file yet: each test says what it holds once its people
 * are connected.
 */
const connected = async (): Promise<Connection> => {
  reset();
  google.files = [];
  const person = someone();
  const id = await connectAccount(providers, person, {
    ...ownAccount(person, "google"),
    granted: syncGrant,
  });
  return { id, person };
};

/** A file in the person's My Drive, last changed on `day` of November. */
const mine = (
  id: string,
  day: number,
  fields: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: `${id}.pdf`,
  mimeType: pdf,
  size: "8",
  modifiedTime: `2026-11-${String(day).padStart(2, "0")}T09:00:00.000Z`,
  webViewLink: `https://drive.google.com/file/d/${id}/view?usp=drivesdk`,
  parents: [google.root],
  ownedByMe: true,
  // What Drive holds and the tool doesn't ask for.
  version: "4",
  ...fields,
});

/** A file a colleague owns and shared with the person. */
const sharedWithMe = (id: string, day: number): DriveFile =>
  mine(id, day, { ownedByMe: false, parents: undefined });

/** What reached Drive: each request's path and query. */
const sentToDrive = () =>
  parsedRequests(internet.sent)
    .filter(({ host }) => host === apisHost)
    .map(({ path, query }) => ({ path, query }));

/** The IDs a list answered, in its order, and where it goes on. */
const listed = async (result: ReturnType<typeof call>) => {
  const { items, next } = z
    .object({
      items: z.array(z.object({ id: z.string() })),
      next: z.string().nullable(),
    })
    .parse(await outputOf(result));
  return { ids: items.map(({ id }) => id), next };
};

/** What a refused tool said: its code, and the reason it passed on. */
const refusalOf = (output: unknown) => {
  const { error } = z
    .object({ error: z.object({ code: z.string(), message: z.string() }) })
    .parse(output);
  return {
    code: error.code,
    reason: /\((?<reason>\w+)\)/u.exec(error.message)?.groups?.reason,
  };
};

describe("the Google Workspace connector's listing of a person's own Drive", () => {
  it("lists their My Drive's files and those shared with them, page by page, and no shared drive's or binned one", async () => {
    const connection = await connected();
    google.files = [
      mine("plan", 3),
      sharedWithMe("handbook", 5),
      fileIn(sales.id, "price-list"),
      mine("old-plan", 1, { trashed: true }),
      mine("notes", 7),
    ];
    const first = await resultOf(call(connection, ownFiles, { pageSize: 2 }));
    const second = await resultOf(
      call(connection, ownFiles, { pageSize: 2, pageToken: "2" })
    );
    expect({ first, second, sent: sentToDrive() }).toStrictEqual({
      first: {
        output: {
          items: [
            {
              id: "plan",
              name: "plan.pdf",
              mimeType: pdf,
              size: "8",
              modifiedTime: "2026-11-03T09:00:00.000Z",
              webViewLink:
                "https://drive.google.com/file/d/plan/view?usp=drivesdk",
              parents: [google.root],
              ownedByMe: true,
            },
            {
              id: "handbook",
              name: "handbook.pdf",
              mimeType: pdf,
              size: "8",
              modifiedTime: "2026-11-05T09:00:00.000Z",
              webViewLink:
                "https://drive.google.com/file/d/handbook/view?usp=drivesdk",
              ownedByMe: false,
            },
          ],
          next: "2",
        },
        provenance: ["plan", "handbook"],
      },
      second: {
        output: {
          items: [expect.objectContaining({ id: "notes" })],
          next: null,
        },
        provenance: ["notes"],
      },
      // The account's own corpus, never a shared drive's, and nothing of
      // the root the tool is named from.
      sent: [
        {
          path: "/drive/v3/files",
          query: {
            corpora: "user",
            q: "trashed = false",
            pageSize: "2",
            fields:
              "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,parents,driveId,trashed,ownedByMe)",
          },
        },
        {
          path: "/drive/v3/files",
          query: {
            corpora: "user",
            q: "trashed = false",
            pageSize: "2",
            pageToken: "2",
            fields:
              "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,parents,driveId,trashed,ownedByMe)",
          },
        },
      ],
    });
  });

  it("lists the most recently changed first when asked to, as many as asked for", async () => {
    const connection = await connected();
    google.files = [
      mine("march", 3),
      mine("june", 6),
      sharedWithMe("september", 9),
      mine("january", 1),
      mine("august", 8),
      mine("april", 4),
      mine("july", 7),
    ];
    await expect(
      listed(
        call(connection, ownFiles, {
          orderBy: "modifiedTime desc",
          pageSize: 5,
        })
      )
    ).resolves.toStrictEqual({
      ids: ["september", "august", "july", "june", "april"],
      next: "5",
    });
    expect(sentToDrive()).toMatchObject([
      {
        query: { corpora: "user", orderBy: "modifiedTime desc", pageSize: "5" },
      },
    ]);
  });

  it("searches by name and lists a folder's files, the top of their My Drive by Drive's alias", async () => {
    const connection = await connected();
    google.files = [
      mine("budget-2026", 2),
      mine("clients", 3, { mimeType: folderType, size: undefined }),
      mine("Budget review", 4, { parents: ["clients"] }),
      sharedWithMe("team-budget", 5),
      mine("minutes", 6, { parents: ["clients"] }),
      mine("budget-2019", 1, { trashed: true }),
    ];
    const byName = await listed(
      call(connection, ownFiles, { q: "name contains 'budget'" })
    );
    const inFolder = await listed(
      call(connection, ownFiles, { q: "'clients' in parents" })
    );
    const atTop = await listed(
      call(connection, ownFiles, { q: "'root' in parents" })
    );
    expect({
      byName,
      inFolder,
      atTop,
      asked: sentToDrive().map(({ query }) => query.q),
    }).toStrictEqual({
      byName: {
        ids: ["budget-2026", "Budget review", "team-budget"],
        next: null,
      },
      inFolder: { ids: ["Budget review", "minutes"], next: null },
      atTop: { ids: ["budget-2026", "clients"], next: null },
      asked: [
        "(name contains 'budget') and trashed = false",
        "('clients' in parents) and trashed = false",
        "('root' in parents) and trashed = false",
      ],
    });
  });

  it("passes on no shared drive's file and none in the bin, though Drive answers one", async () => {
    const connection = await connected();
    // Drive answers every file the account owns for this query, what the
    // query leaves out too (google-drive.ts): the tool's own hold is all
    // that keeps them out.
    google.files = [
      mine("plan", 3),
      mine("moved-to-sales", 4, { driveId: sales.id }),
      mine("binned", 5, { trashed: true }),
    ];
    await expect(
      resultOf(call(connection, ownFiles, { q: "'me' in owners" }))
    ).resolves.toStrictEqual({
      output: { items: [expect.objectContaining({ id: "plan" })], next: null },
      provenance: ["plan"],
    });
  });

  it("answers an empty Drive, and a search that finds nothing, as no items", async () => {
    const connection = await connected();
    const empty = await resultOf(call(connection, ownFiles, {}));
    google.files = [mine("plan", 3)];
    const nothingFound = await resultOf(
      call(connection, ownFiles, { q: "name contains 'budget'" })
    );
    const none = { output: { items: [], next: null }, provenance: [] };
    expect({ empty, nothingFound }).toStrictEqual({
      empty: none,
      nothingFound: none,
    });
  });

  it("answers each person from their own connection alone, and nobody through another's", async () => {
    const [ada, ben] = await Promise.all([connected(), connected()]);
    google.files = [mine("adas-plan", 3), mine("bens-payslip", 4)];
    google.heldBy = {
      "adas-plan": ada.person.email,
      "bens-payslip": ben.person.email,
      [legal.id]: ben.person.email,
    };
    const adas = await listed(call(ada, ownFiles, {}));
    const bens = await listed(call(ben, ownFiles, {}));
    const adasDrives = await listed(call(ada, sharedDrives, {}));
    const bensDrives = await listed(call(ben, sharedDrives, {}));
    const before = sentToDrive().length;
    // Ada's agent, with Ben's connection.
    const through = await Promise.all(
      [ownFiles, sharedDrives].map(
        async (action) =>
          await outcome(
            callAs(agentFor(ada.person.userId), {
              connectionId: ben.id,
              action,
              input: {},
            })
          )
      )
    );
    expect({
      adas,
      bens,
      adasDrives,
      bensDrives,
      through,
      sentThrough: sentToDrive().length - before,
    }).toStrictEqual({
      adas: { ids: ["adas-plan"], next: null },
      bens: { ids: ["bens-payslip"], next: null },
      adasDrives: { ids: [sales.id], next: null },
      bensDrives: { ids: [sales.id, legal.id], next: null },
      through: ["connect.not_owner", "connect.not_owner"],
      sentThrough: 0,
    });
  });
});

describe("the Google Workspace connector's list of shared drives", () => {
  it("lists the shared drives the account is a member of with their IDs and names, page by page", async () => {
    const connection = await connected();
    const first = await resultOf(
      call(connection, sharedDrives, { pageSize: 1 })
    );
    const second = await resultOf(
      call(connection, sharedDrives, { pageSize: 1, pageToken: "1" })
    );
    // The ID it names is the one the shared drive's listing takes.
    google.files = [fileIn(sales.id, "price-list")];
    const files = await listed(
      call(
        connection,
        "drive.files.list",
        { driveId: sales.id },
        { resource: sales.id }
      )
    );
    expect({
      first,
      second,
      files,
      sent: sentToDrive().slice(0, 2),
    }).toStrictEqual({
      first: {
        output: { items: [sales], next: "1" },
        provenance: [sales.id],
      },
      second: {
        output: { items: [legal], next: null },
        provenance: [legal.id],
      },
      files: { ids: ["price-list"], next: null },
      sent: [
        {
          path: "/drive/v3/drives",
          query: { pageSize: "1", fields: "nextPageToken,drives(id,name)" },
        },
        {
          path: "/drive/v3/drives",
          query: {
            pageSize: "1",
            pageToken: "1",
            fields: "nextPageToken,drives(id,name)",
          },
        },
      ],
    });
  });

  it("answers an account in no shared drive as no items", async () => {
    const connection = await connected();
    google.drives = [];
    await expect(
      resultOf(call(connection, sharedDrives, {}))
    ).resolves.toStrictEqual({
      output: { items: [], next: null },
      provenance: [],
    });
  });
});

describe("the Google Workspace connector's Drive lists, refused by Google", () => {
  it.each([ownFiles, sharedDrives])(
    "%s says a refusal is Google's, with its reason, and a rate limit did nothing, so it may be tried again",
    async (action) => {
      // A fresh connection for each: a rate limit pauses its connection.
      const [refused, limited, limitedAs403] = await Promise.all([
        connected(),
        connected(),
        connected(),
      ]);
      google.failures = [{ status: 403, reason: "forbidden" }];
      const refusal = refusalOf(await toolError(call(refused, action, {})));
      const after = await outcome(call(refused, action, {}));
      google.failures = [{ status: 429, reason: "rateLimitExceeded" }];
      const tooMany = await retryable(call(limited, action, {}));
      // Drive rate limits with a 403 as often as a 429.
      google.failures = [{ status: 403, reason: "userRateLimitExceeded" }];
      const tooManyAs403 = await retryable(call(limitedAs403, action, {}));
      expect({ refusal, after, tooMany, tooManyAs403 }).toStrictEqual({
        refusal: { code: "access_denied", reason: "forbidden" },
        // One refusal marks nothing: the connection goes on.
        after: "ok",
        tooMany: { code: "connect.server_unavailable", retryAfterSeconds: 60 },
        tooManyAs403: {
          code: "connect.server_unavailable",
          retryAfterSeconds: 60,
        },
      });
    }
  );
});
