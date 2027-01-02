/**
 * Where tests set what an account's SharePoint holds, for the Microsoft
 * 365 connector's sync of a shared connection's picked document libraries:
 * POST `{ subject, sharePoint }`, the Microsoft account's subject (its
 * token is `access.<subject>`, test/connect-providers.ts) and what its
 * SharePoint holds (`SharePointWorld`).
 */
export const sharePointControlUrl = "https://sharepoint-control.test/world";

/** A delta entry as Graph answers it: a file, a folder, or a deletion. */
export type LibraryEntry = Record<string, unknown> & { id: string };

/**
 * One token's page of a library's delta feed: its entries, and the token
 * its delta link carries (`end`), or its next page's (`next`).
 */
export interface LibraryFeedPage {
  entries: LibraryEntry[];
  end?: string;
  next?: string;
}

/** What one account's SharePoint holds, as the test sets it. */
export interface SharePointWorld {
  /** The signed-in person's own drive, with explicit user grants by file ID. */
  personal?: { driveId: string; readers: Record<string, string[]> };
  /** The sites a search finds, in one page. */
  sites: { id: string; displayName: string }[];
  /** Each site's drives. */
  drives: Record<string, { id: string; name: string; driveType: string }[]>;
  /**
   * Each drive's delta feed, by token: `""` for none, `latest` for what
   * `token=latest` answers, and any other a delta link or a timestamp
   * names.
   */
  feeds: Record<string, Record<string, LibraryFeedPage>>;
  /** Each file's text, by ID. */
  contents: Record<string, string>;
  /**
   * How Graph fails every call of a drive, if it does: with `status`, the
   * error's `message` and, if given, `Retry-After` in seconds; only a
   * delta read at one of `tokens` (`""` for none), if they are given.
   */
  failing?: {
    status: number;
    message: string;
    retryAfter?: number;
    tokens?: string[];
  };
}

/** Graph's clock, as its `Date` header gives it. */
export const sharePointDate = "Tue, 17 Nov 2026 10:00:00 GMT";

/** When a listing began by Graph's clock, as a timestamp token. */
export const sharePointListedAt = "2026-11-17T10:00:00Z";

/**
 * Microsoft Graph as the Microsoft 365 connector's sync of SharePoint's
 * document libraries reads it (packages/connectors/microsoft-365/src
 * library-items.ts): the sites a search finds, each site's drives, a drive, its delta feed, an item and its content, which
 * Graph answers with a redirect to the file on SharePoint's storage. It
 * answers only for an account a test set a world for, by the token
 * connect sends, so every other test's Graph stays as it was.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sharePointLibrariesFake = () => {
  /** Each account's SharePoint as a test posted it: a `SharePointWorld`, read field by field. */
  const worlds = new Map<string, object>();
  const graphHost = "graph.microsoft.com";
  const storageHost = "acme.sharepoint.com";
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
  /** A file's text, by ID, if `world` holds it. */
  const textOf = (world: object, id: string): string | undefined => {
    const text = field(field(world, "contents"), id);
    return typeof text === "string" ? text : undefined;
  };
  /** The pages of `drive`'s delta feed, by token. */
  const feedOf = (world: object, drive: string): unknown =>
    field(field(world, "feeds"), drive);
  /** An item of `drive` as its delta last said it, unless deleted since. */
  const itemIn = (world: object, drive: string, item: string): unknown => {
    const pages = feedOf(world, drive);
    const said = Object.values(
      typeof pages === "object" && pages !== null ? pages : {}
    )
      .flatMap((page: unknown) => listOf(field(page, "entries")))
      .filter((entry) => field(entry, "id") === item);
    const last = said.at(-1);
    return last === undefined || field(last, "deleted") !== undefined
      ? undefined
      : last;
  };
  /** A page of `drive`'s delta feed from the token `url` names. */
  const deltaOf = (world: object, drive: string, url: URL): Response => {
    const at = field(feedOf(world, drive), url.searchParams.get("token") ?? "");
    if (at === undefined) {
      return Response.json(
        { error: { code: "resyncChangesApplyDifferences" } },
        { status: 410 }
      );
    }
    const base = `https://${graphHost}/v1.0/drives/${drive}/root`;
    const next = field(at, "next");
    const end = field(at, "end");
    return Response.json(
      {
        value: listOf(field(at, "entries")),
        ...(typeof next === "string"
          ? { "@odata.nextLink": `${base}/delta?token=${next}` }
          : {}),
        ...(typeof next !== "string" && typeof end === "string"
          ? { "@odata.deltaLink": `${base}/delta?(token='${end}')` }
          : {}),
      },
      { headers: { date: "Tue, 17 Nov 2026 10:00:00 GMT" } }
    );
  };
  /** A drive's own calls: the drive, its delta, an item, its content. */
  const driveCall = (
    world: object,
    subject: string,
    drive: string,
    rest: string,
    url: URL
  ): Response => {
    const drives = field(world, "drives");
    const library = Object.values(
      typeof drives === "object" && drives !== null ? drives : {}
    )
      .flatMap(listOf)
      .find((each) => field(each, "id") === drive);
    if (library === undefined) {
      return notFound();
    }
    if (rest === "") {
      return Response.json({
        id: drive,
        driveType: field(library, "driveType"),
      });
    }
    if (rest === "/root/delta") {
      return deltaOf(world, drive, url);
    }
    const { item, content } =
      /^\/items\/(?<item>[^/]+)(?<content>\/content)?$/u.exec(rest)?.groups ??
      {};
    const id = decodeURIComponent(item ?? "");
    const found = itemIn(world, drive, id);
    const text = textOf(world, id);
    if (found === undefined || text === undefined) {
      return notFound();
    }
    if (content === undefined) {
      return Response.json({
        ...found,
        size: new TextEncoder().encode(text).byteLength,
      });
    }
    // Graph redirects to the file on SharePoint, as it does.
    return Response.redirect(
      `https://${storageHost}/download/${encodeURIComponent(subject)}/${encodeURIComponent(id)}`,
      302
    );
  };
  /** How a drive's call fails, as `world.failing` says, if it does. */
  const failedCall = (
    world: object,
    rest: string,
    url: URL
  ): Response | undefined => {
    const failing = field(world, "failing");
    if (failing === undefined) {
      return undefined;
    }
    const tokens = field(failing, "tokens");
    if (
      Array.isArray(tokens) &&
      !(
        rest === "/root/delta" &&
        tokens.includes(url.searchParams.get("token") ?? "")
      )
    ) {
      return undefined;
    }
    const retryAfter = field(failing, "retryAfter");
    return Response.json(
      { error: { code: "failure", message: field(failing, "message") } },
      {
        status: Number(field(failing, "status")),
        headers:
          typeof retryAfter === "number"
            ? { "retry-after": String(retryAfter) }
            : {},
      }
    );
  };
  /** SharePoint's storage: a file's bytes, at the link Graph redirected to. */
  const storageAnswer = (url: URL): Response | undefined => {
    const [, download, owner = "", id = ""] = url.pathname.split("/");
    const world = worlds.get(decodeURIComponent(owner));
    if (download !== "download" || world === undefined) {
      return undefined;
    }
    const text = textOf(world, decodeURIComponent(id));
    return text === undefined ? notFound() : new Response(text);
  };
  const personalAnswer = (
    world: object,
    subject: string,
    url: URL
  ): Response | undefined => {
    const personal = field(world, "personal");
    const driveId = field(personal, "driveId");
    if (typeof driveId === "string") {
      if (url.pathname === "/v1.0/me") {
        return Response.json({ id: subject });
      }
      if (url.pathname === "/v1.0/me/drive") {
        return Response.json({ id: driveId, owner: { user: { id: subject } } });
      }
      if (url.pathname.startsWith("/v1.0/me/drive/")) {
        const path = url.pathname.slice("/v1.0/me/drive".length);
        const failed = failedCall(world, path, url);
        if (failed !== undefined) {
          return failed;
        }
        const permission = /^\/items\/(?<file>[^/]+)\/permissions$/u.exec(path)
          ?.groups?.file;
        if (permission !== undefined) {
          const readers = listOf(
            field(field(personal, "readers"), decodeURIComponent(permission))
          );
          return Response.json({
            value: readers.map((id) => ({
              roles: ["read"],
              grantedToV2: { user: { id } },
            })),
          });
        }
        return driveCall(world, subject, driveId, path, url);
      }
    }
    return undefined;
  };
  /** Graph's answer for the account `request`'s token is of, if a test set its SharePoint. */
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
    const personal = personalAnswer(world, subject, url);
    if (personal !== undefined) {
      return personal;
    }
    if (url.pathname === "/v1.0/sites") {
      return Response.json({ value: listOf(field(world, "sites")) });
    }
    const [, kind = "", id = "", rest = ""] =
      /^\/v1\.0\/(?<kind>sites|drives)\/(?<id>[^/]+)(?<rest>\/.*)?$/u.exec(
        url.pathname
      ) ?? [];
    const decoded = decodeURIComponent(id);
    if (kind === "sites" && rest === "/drives") {
      return Response.json({
        value: listOf(field(field(world, "drives"), decoded)),
      });
    }
    if (kind !== "drives") {
      return notFound();
    }
    return (
      failedCall(world, rest, url) ??
      driveCall(world, subject, decoded, rest, url)
    );
  };
  return {
    control: async (request: Request): Promise<Response> => {
      const posted: unknown = await request.json();
      const subject = field(posted, "subject");
      const world = field(posted, "sharePoint");
      if (
        typeof subject !== "string" ||
        typeof world !== "object" ||
        world === null
      ) {
        return new Response(null, { status: 400 });
      }
      worlds.set(subject, world);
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
