/**
 * Where tests set a person's own Google Drive for the Brain's sync of it
 * (brain-sync-drive*.test.ts), or the shared drives a shared connection's
 * account is in (brain-sync-shared-drives*.test.ts): POST `{ subject,
 * drive }`, the Google account's subject (its token is
 * `access.<subject>`, test/connect-providers.ts) and what its Drive holds
 * (`DriveWorld`, or `SharedDrives`). GET it with `subject` for how many
 * times a file's content, its bytes or its export, was read from that
 * account's Drive (`{ contentReads }`).
 */
export const driveSyncControlUrl = "https://drive-control.test/drive";

/** A file as Drive v3 lists it, with the fields the sync asks for. */
export type DriveFile = Record<string, unknown> & { id: string };

/** What one person's Drive holds, as the test sets it. */
export interface DriveWorld {
  /** Where the change feed stands before a listing starts. */
  start: string;
  /** Every file the person owns, in listing order. */
  owned: DriveFile[];
  /**
   * Every folder the account can list, in listing order, below its My
   * Drive root (`my-drive`); none when unset.
   */
  folders?: DriveFile[];
  /** The change feed, by page token: a token not here answers 404. */
  changes: Record<string, Record<string, unknown>>;
  /** Each file's content, by ID: exported text or its own bytes. */
  contents: Record<string, string>;
  /**
   * Files as they are now, when that is past what the change feed has
   * said of them yet (changed after a page was read): what a read of a
   * file's state answers, before the feed and the listing.
   */
  now?: DriveFile[];
  /**
   * What the next reads of a file's state answer, by ID, each once and in
   * order, before `now`: a state that changes between the read before a
   * file's bytes and the one after.
   */
  answers?: Record<string, DriveFile[]>;
  /**
   * Seconds a 429 asks to wait for every read, when set; `unnamed`, a
   * 429 that names no wait.
   */
  throttle?: number | "unnamed";
  /** Every read answered 500, when true. */
  failing?: boolean;
  /** Every read of a file's content answered 500, when true: the rest as ever. */
  contentFailing?: boolean;
  /** The body Google refuses every read with, as a 403, when set. */
  refused?: unknown;
}

/**
 * The shared drives an account is in, by ID, each as one Drive: its files
 * in `owned`, each naming its `driveId`, with its own change feed. A file
 * read by its ID is read in the drive whose files hold it.
 */
export interface SharedDrives {
  drives: Record<string, DriveWorld & { name: string }>;
  /**
   * How drives.get answers a drive the account doesn't have, where a test
   * says, other than as Drive does (404 `notFound`): a 404 with no body
   * (`bare`), an HTML page's (`html`, as something between Google and
   * connect answers), or Google's newer APIs' status alone (`status`).
   */
  missing?: "bare" | "html" | "status";
}

/**
 * Google Drive v3 as the Google Workspace connector's sync of a person's
 * own Drive reads it (own-drive-items.ts): the change feed's start, the
 * listings of what the person owns, of their folders and of a child of
 * their My Drive root, the change feed, and each file's export or bytes
 * and its state now. Or, for an account set with shared drives, as its
 * sync of the picked shared drives reads them (drive-items.ts): the
 * shared drives, each drive itself, and each one's feed, listing and
 * files as one Drive's. Google's userinfo, which names the person, is
 * test/connect-providers.ts's own. It answers only for an account a test
 * set a Drive for, by the token connect sends, so every other test's
 * Google stays as it was.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const driveSyncFake = () => {
  /** Each Drive as a test posted it: a `DriveWorld`, read field by field. */
  const worlds = new Map<string, object>();
  /** The requests for a file's bytes or export, by subject. */
  const contentReads = new Map<string, number>();
  const tokenPattern = /^Bearer access\.(?<subject>.+)$/u;
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const notFound = (message = "File not found") =>
    Response.json(
      {
        error: {
          code: 404,
          message,
          errors: [{ domain: "global", reason: "notFound", message }],
        },
      },
      { status: 404 }
    );
  /** drives.get's answer for a drive the account doesn't have, as `missing` says. */
  const driveMissing = (missing: unknown): Response => {
    if (missing === "bare") {
      return new Response(null, { status: 404 });
    }
    if (missing === "html") {
      return new Response("<html><body>Not Found</body></html>", {
        status: 404,
        headers: { "content-type": "text/html" },
      });
    }
    if (missing === "status") {
      return Response.json(
        { error: { code: 404, status: "NOT_FOUND" } },
        { status: 404 }
      );
    }
    return notFound("Shared drive not found");
  };
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Reflect.get(value, key)
      : undefined;
  /** A file as it is now: as `now` has it, else as the change feed last gave it, else as the listing does. */
  const fileNow = (world: object, id: string): unknown => {
    const now: unknown = field(world, "now");
    const ahead: unknown = (Array.isArray(now) ? now : []).find(
      (file: unknown) => field(file, "id") === id
    );
    if (ahead !== undefined) {
      return ahead;
    }
    const pages = field(world, "changes");
    const changed = Object.values(
      typeof pages === "object" && pages !== null ? pages : {}
    ).flatMap((page: unknown) => {
      const entries = field(page, "changes");
      return (Array.isArray(entries) ? entries : []).flatMap(
        (entry: unknown) => {
          const file = field(entry, "file");
          return field(file, "id") === id ? [file] : [];
        }
      );
    });
    const owned: unknown = field(world, "owned");
    return (
      changed.at(-1) ??
      (Array.isArray(owned) ? owned : []).find(
        (file: unknown) => field(file, "id") === id
      )
    );
  };
  /** One page of `files`, `size` from where `token` says. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const pageOf = (files: unknown[], url: URL): Response => {
    const size = Number(url.searchParams.get("pageSize") ?? 100);
    const from = Number(url.searchParams.get("pageToken") ?? 0);
    const next = from + size;
    return Response.json({
      files: files.slice(from, next),
      ...(next < files.length ? { nextPageToken: String(next) } : {}),
    });
  };
  /** A listing, by its query: the root's child, the folders, or the person's own files. */
  const listing = (world: object, url: URL): Response => {
    const query = url.searchParams.get("q") ?? "";
    if (query.startsWith("'root' in parents")) {
      return Response.json({ files: [{ parents: ["my-drive"] }] });
    }
    const listed = field(
      world,
      query.startsWith("mimeType = ") ? "folders" : "owned"
    );
    return pageOf(Array.isArray(listed) ? listed : [], url);
  };
  /** One file's export, bytes or metadata (its version now). */
  const fileAnswer = (world: object, path: string, url: URL): Response => {
    const [rawId = "", exported] = path
      .slice("/drive/v3/files/".length)
      .split("/");
    const id = decodeURIComponent(rawId);
    // The top of the person's My Drive, where every file is: a folder
    // with nothing above it, its access not limited.
    // "root" is its alias ("The alias root can be used to refer to the
    // root folder anywhere a file ID is provided").
    if ((id === "my-drive" || id === "root") && exported === undefined) {
      return Response.json({
        id: "my-drive",
        inheritedPermissionsDisabled: false,
      });
    }
    const content = field(field(world, "contents"), id);
    const file = fileNow(world, id);
    if (typeof content !== "string" || file === undefined) {
      return notFound();
    }
    if (exported === "export" || url.searchParams.get("alt") === "media") {
      return new Response(content);
    }
    const queued = field(field(world, "answers"), id);
    const answered: unknown =
      Array.isArray(queued) && queued.length > 0 ? queued.shift() : file;
    return Response.json({
      id,
      mimeType: field(answered, "mimeType"),
      version: field(answered, "version"),
      trashed: field(answered, "trashed") ?? false,
      ownedByMe: field(answered, "ownedByMe") ?? true,
      driveId: field(answered, "driveId"),
    });
  };
  /** The error every read of `world` is answered with, if it sets one. */
  const failureOf = (world: object): Response | undefined => {
    const refused = field(world, "refused");
    if (refused !== undefined) {
      return Response.json(refused, { status: 403 });
    }
    const throttle = field(world, "throttle");
    if (typeof throttle === "number" || throttle === "unnamed") {
      return Response.json(
        { error: { code: 429, errors: [{ reason: "rateLimitExceeded" }] } },
        {
          status: 429,
          headers:
            throttle === "unnamed" ? {} : { "retry-after": String(throttle) },
        }
      );
    }
    if (field(world, "failing") === true) {
      return Response.json({ error: { code: 500 } }, { status: 500 });
    }
    return undefined;
  };
  /**
   * For an account in shared drives `drives`: the answer to drives.list
   * (every drive on one page) or drives.get (one by ID), else the drive a
   * call names, or the one whose files hold the file it reads by ID.
   */
  const inSharedDrives = (
    drives: object,
    missing: unknown,
    path: string,
    url: URL
  ): Response | object => {
    const held = Object.entries(drives).flatMap(
      ([id, drive]: [string, unknown]): [string, object][] =>
        typeof drive === "object" && drive !== null ? [[id, drive]] : []
    );
    if (path === "/drive/v3/drives") {
      return Response.json({
        drives: held.map(([id, drive]) => ({ id, name: field(drive, "name") })),
      });
    }
    if (path.startsWith("/drive/v3/drives/")) {
      const id = decodeURIComponent(path.slice("/drive/v3/drives/".length));
      const drive = held.find(([each]) => each === id)?.[1];
      return drive === undefined
        ? driveMissing(missing)
        : (failureOf(drive) ?? Response.json({ id }));
    }
    const named = url.searchParams.get("driveId");
    const fileId = decodeURIComponent(
      path.slice("/drive/v3/files/".length).split("/")[0] ?? ""
    );
    const drive =
      named === null
        ? held.find(([, each]) => fileNow(each, fileId) !== undefined)?.[1]
        : held.find(([each]) => each === named)?.[1];
    return drive ?? notFound();
  };
  /** The Drive a request of `account` reads: its own, or one of its shared drives (`inSharedDrives`). */
  const worldOf = (
    account: object,
    path: string,
    url: URL
  ): Response | object => {
    const drives = field(account, "drives");
    return typeof drives === "object" && drives !== null
      ? inSharedDrives(drives, field(account, "missing"), path, url)
      : account;
  };
  return {
    control: async (request: Request): Promise<Response> => {
      if (request.method === "GET") {
        const subject = new URL(request.url).searchParams.get("subject") ?? "";
        return Response.json({
          contentReads: contentReads.get(subject) ?? 0,
        });
      }
      const posted: unknown = await request.json();
      const subject = field(posted, "subject");
      const drive = field(posted, "drive");
      if (
        typeof subject !== "string" ||
        typeof drive !== "object" ||
        drive === null
      ) {
        return new Response(null, { status: 400 });
      }
      worlds.set(subject, drive);
      return new Response(null, { status: 204 });
    },
    answer: (request: Request, url: URL): Response | undefined => {
      if (
        url.hostname !== "www.googleapis.com" ||
        !url.pathname.startsWith("/drive/v3/")
      ) {
        return undefined;
      }
      const subject =
        tokenPattern.exec(request.headers.get("authorization") ?? "")?.groups
          ?.subject ?? "";
      const account = worlds.get(subject);
      if (account === undefined) {
        return undefined;
      }
      const path = url.pathname;
      const world = worldOf(account, path, url);
      if (world instanceof Response) {
        return world;
      }
      const failure = failureOf(world);
      if (failure !== undefined) {
        return failure;
      }
      if (path === "/drive/v3/changes/startPageToken") {
        return Response.json({ startPageToken: field(world, "start") });
      }
      if (path === "/drive/v3/changes") {
        const page = field(
          field(world, "changes"),
          url.searchParams.get("pageToken") ?? ""
        );
        return page === undefined ? notFound() : Response.json(page);
      }
      if (path === "/drive/v3/files") {
        return listing(world, url);
      }
      if (path.endsWith("/export") || url.searchParams.get("alt") === "media") {
        contentReads.set(subject, (contentReads.get(subject) ?? 0) + 1);
        if (field(world, "contentFailing") === true) {
          return Response.json({ error: { code: 500 } }, { status: 500 });
        }
      }
      return fileAnswer(world, path, url);
    },
  };
};
