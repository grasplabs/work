/**
 * Where tests set a person's own OneDrive for the Brain's sync of it
 * (brain-sync-onedrive.test.ts): POST `{ subject, drive }`, the Microsoft
 * account's subject (its token is `access.<subject>`,
 * test/connect-providers.ts) and what its OneDrive holds
 * (`OneDriveWorld`). GET it with `subject` for how many times a file's
 * bytes were downloaded from that drive (`{ contentReads }`).
 */
export const oneDriveControlUrl = "https://onedrive-control.test/drive";

/** A delta entry as Graph answers it: a file, a folder, or a deletion. */
export type OneDriveEntry = Record<string, unknown> & { id: string };

/** What one person's OneDrive holds, as the test sets it. */
export interface OneDriveWorld {
  /**
   * The delta feed, by token: `""` for a listing's, and any other a delta
   * link names; a token not here answers 410. Each its entries and the
   * token its delta link carries.
   */
  feed: Record<string, { entries: OneDriveEntry[]; end: string }>;
  /** The token `token=latest` answers with: where the feed is now. */
  latest: string;
  /** Each item's permissions, by ID; none: Graph has no permissions for it. */
  permissions: Record<string, unknown[]>;
  /** Each file's text, by ID. */
  contents: Record<string, string>;
  /**
   * Files as they are now, when that is past what the feed has said of
   * them yet (changed after a page was read): what a read of the item
   * answers, before the feed.
   */
  now?: OneDriveEntry[];
  /**
   * What the next reads of an item answer, by ID, each once and in order,
   * before `now`: an item that changes between the read before its bytes
   * and the one after.
   */
  answers?: Record<string, OneDriveEntry[]>;
  /**
   * What the next reads of an item's permissions answer, by ID, each once
   * and in order, before `permissions`: sharing that changes between a
   * page's read of it and a content read's.
   */
  permissionAnswers?: Record<string, unknown[][]>;
  /** Every download of a file's bytes answered 500, when true: the rest as ever. */
  contentFailing?: boolean;
  /** The items whose permissions Graph refuses (403). */
  refused?: string[];
}

/**
 * Microsoft Graph as the Microsoft 365 connector's sync of a person's own
 * OneDrive reads it (onedrive-items.ts): the person (`/me`), their drive,
 * its delta feed, an item, its permissions and its content, which Graph
 * answers with a redirect to the file on SharePoint's storage. It answers
 * only for an account a test set a drive for, by the token connect sends,
 * so every other test's Graph stays as it was; the person's profile as
 * the fallback answers it otherwise, with their ID.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const oneDriveSyncFake = () => {
  /** Each drive as a test posted it: a `OneDriveWorld`, read field by field. */
  const worlds = new Map<string, object>();
  /** The downloads of a file's bytes, by subject. */
  const contentReads = new Map<string, number>();
  const graphHost = "graph.microsoft.com";
  const storageHost = "acme-my.sharepoint.com";
  const tokenPattern = /^Bearer access\.(?<subject>.+)$/u;
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const notFound = () =>
    Response.json({ error: { code: "itemNotFound" } }, { status: 404 });
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Reflect.get(value, key)
      : undefined;
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const listOf = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : [];
  /** The drive's ID for `subject`. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const driveOf = (subject: string): string => `b!${subject}`;
  /**
   * An item as it is now: queued, as `now` has it, else as the feed last
   * said it, unless deleted. A read of the item itself takes the answer
   * queued (`take`); one of its content only looks.
   */
  const itemNow = (world: object, id: string, take: boolean): unknown => {
    const queued = field(field(world, "answers"), id);
    if (Array.isArray(queued) && queued.length > 0) {
      return take ? queued.shift() : queued[0];
    }
    const ahead = listOf(field(world, "now")).find(
      (entry) => field(entry, "id") === id
    );
    if (ahead !== undefined) {
      return ahead;
    }
    const pages = field(world, "feed");
    // In the feed's order: the listing's, then each token's after it, as
    // numbers (an object lists keys like "1" before "").
    const said = Object.entries(
      typeof pages === "object" && pages !== null ? pages : {}
    )
      .toSorted(([one], [other]) => {
        if (one === "" || other === "") {
          return one === "" ? -1 : 1;
        }
        return Number(one) - Number(other);
      })
      .flatMap(([, page]: [string, unknown]) => listOf(field(page, "entries")))
      .filter((entry) => field(entry, "id") === id);
    const last = said.at(-1);
    return last === undefined || field(last, "deleted") !== undefined
      ? undefined
      : last;
  };
  /** A page of the delta feed from the token `url` names. */
  const deltaOf = (world: object, url: URL): Response => {
    const base = `https://${graphHost}/v1.0/me/drive/root/delta`;
    const token = url.searchParams.get("token") ?? "";
    if (token === "latest") {
      return Response.json({
        value: [],
        "@odata.deltaLink": `${base}?(token='${String(field(world, "latest"))}')`,
      });
    }
    const at = field(field(world, "feed"), token);
    if (at === undefined) {
      return Response.json(
        { error: { code: "resyncChangesApplyDifferences" } },
        { status: 410 }
      );
    }
    return Response.json({
      value: listOf(field(at, "entries")),
      "@odata.deltaLink": `${base}?(token='${String(field(at, "end"))}')`,
    });
  };
  /** The drive's own calls: the drive, an item, its permissions, its content. */
  const driveCall = (
    world: object,
    subject: string,
    rest: string,
    url: URL
  ): Response => {
    if (rest === "") {
      return Response.json({
        id: driveOf(subject),
        driveType: "business",
        owner: { user: { id: subject } },
      });
    }
    if (rest === "/root/delta") {
      return deltaOf(world, url);
    }
    const { item, what } =
      /^\/items\/(?<item>[^/]+)(?:\/(?<what>[a-z]+))?$/u.exec(rest)?.groups ??
      {};
    const id = decodeURIComponent(item ?? "");
    if (what === "permissions") {
      if (listOf(field(world, "refused")).includes(id)) {
        return Response.json(
          { error: { code: "accessDenied" } },
          { status: 403 }
        );
      }
      const queued = field(field(world, "permissionAnswers"), id);
      const permissions: unknown =
        Array.isArray(queued) && queued.length > 0
          ? queued.shift()
          : field(field(world, "permissions"), id);
      return Array.isArray(permissions)
        ? Response.json({ value: permissions })
        : notFound();
    }
    const found = itemNow(world, id, what === undefined);
    const text = field(field(world, "contents"), id);
    if (found === undefined || typeof text !== "string") {
      return notFound();
    }
    if (what === undefined) {
      return Response.json({
        ...(typeof found === "object" ? found : {}),
        size: new TextEncoder().encode(text).byteLength,
      });
    }
    if (what !== "content") {
      return notFound();
    }
    contentReads.set(subject, (contentReads.get(subject) ?? 0) + 1);
    if (field(world, "contentFailing") === true) {
      return Response.json(
        { error: { code: "generalException" } },
        { status: 500 }
      );
    }
    // Graph redirects to the file on SharePoint, as it does.
    return Response.redirect(
      `https://${storageHost}/onedrive/${encodeURIComponent(subject)}/${encodeURIComponent(id)}`,
      302
    );
  };
  /** SharePoint's storage: a file's bytes, at the link Graph redirected to. */
  const storageAnswer = (url: URL): Response | undefined => {
    const [, onedrive, owner = "", id = ""] = url.pathname.split("/");
    const world = worlds.get(decodeURIComponent(owner));
    if (onedrive !== "onedrive" || world === undefined) {
      return undefined;
    }
    const text = field(field(world, "contents"), decodeURIComponent(id));
    return typeof text === "string" ? new Response(text) : notFound();
  };
  /** Graph's answer for the account `request`'s token is of, if a test set its drive. */
  const graphAnswer = (request: Request, url: URL): Response | undefined => {
    const token = tokenPattern.exec(request.headers.get("authorization") ?? "")
      ?.groups?.subject;
    // A renewed token carries a nonce after its subject.
    const subject = [...worlds.keys()].find(
      (each) => token === each || token?.startsWith(`${each}.`) === true
    );
    const world = subject === undefined ? undefined : worlds.get(subject);
    if (subject === undefined || world === undefined) {
      return undefined;
    }
    if (url.pathname === "/v1.0/me") {
      // The person, by their ID, and their addresses as the fallback
      // gives them (test/connect-providers.ts).
      return Response.json({
        id: subject,
        mail: `${subject}@acme.test`,
        proxyAddresses: [
          `SMTP:${subject}@acme.test`,
          `smtp:also-${subject}@acme.test`,
        ],
      });
    }
    const prefix = "/v1.0/me/drive";
    return url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
      ? driveCall(world, subject, url.pathname.slice(prefix.length), url)
      : undefined;
  };
  return {
    control: async (request: Request): Promise<Response> => {
      if (request.method === "GET") {
        const subject = new URL(request.url).searchParams.get("subject") ?? "";
        return Response.json({ contentReads: contentReads.get(subject) ?? 0 });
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
    /** Graph's or storage's answer to `request`, or undefined when it is no account's set here. */
    answer: (request: Request, url: URL): Response | undefined => {
      if (request.method !== "GET") {
        return undefined;
      }
      if (url.hostname === storageHost) {
        return storageAnswer(url);
      }
      return url.hostname === graphHost ? graphAnswer(request, url) : undefined;
    },
  };
};
