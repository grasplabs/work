/**
 * Where tests set what connect's sample sync connector reads
 * (apps/connect/test/fixtures/sample-sync-connector.ts) for one account:
 * POST `{ subject, pages }`, the account's subject (its token is
 * `access.<subject>`, test/connect-providers.ts) and its change feed's
 * pages by the position each is read from (`""` for the first), each
 * `{ changes, next, more }` of neutral sync items.
 */
export const sampleSyncControlUrl = "https://sample-sync-control.test/feed";

/**
 * The sample provider's feeds, as the sample sync connector reads them
 * (apps/connect/test/fixtures/sample-sync-connector.ts): its `files`
 * sync's change feed (`GET /v1/me/changes?from=<position>`), and its
 * `folders` sync's places (`GET /v1/me/folders`, failing while the test
 * sets none) with each folder's change feed, names-only listing and items
 * by ID; and its `sites` sync's places to pick (`GET /v1/sites`, failing
 * while the test sets none), each with its own change feed. Only for an account a test set a world for, by the token connect
 * sends; a position with no page answers 410, which the connector takes
 * as "restart"; an item asked by ID that isn't there comes as gone.
 *
 * A test POSTs `{ subject, pages?, places?, placePages?, folders?,
 * sites?, siteFeeds?, failing?, placesThrottle?, filesThrottle?,
 * filesRefused? }` to the control URL: what it names replaces that part of the account's world;
 * `sites` lists the sites to pick (`{ id, name }`), `siteFeeds` maps each
 * site to its feed's pages by position (a site in `failing` answers 500);
 * `placePages` pages the folder list by position (`{ folders, next }`,
 * 410 for a position it has none for), in place of `places`;
 * `folders` maps each folder to `{ changes, names, items }`, its pages by
 * position and its items by ID, and, for a connector that reads no names
 * or IDs, `ignores: true` (a names-only listing answers its change feed
 * from the position asked, items by ID its first page), or, for one that
 * answers only some of the IDs asked, `itemsMax`; a folder in `failing` answers 500, and so
 * does the `files` feed while `failing` names `files`. `placesThrottle`
 * answers the folder list with a 429 asking to wait that many seconds,
 * or naming no wait (`unnamed`), until it is set to null; `filesThrottle`
 * answers the `files` feed so. `filesRefused` answers the `files` feed
 * with its `status`, its `reason` in `x-reason` and its `text` as the
 * body, until it is set to null. Every items request is kept, by folder:
 * GET the control URL with `subject` and `folder` for them; with
 * `subject` and `lists`, how many times the folder list was asked for;
 * with `subject` and `changes`, how many times the `files` feed was.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sampleSyncFake = () => {
  const worlds = new Map<string, Record<string, unknown>>();
  const fetched = new Map<string, string[][]>();
  const lists = new Map<string, number>();
  const changes = new Map<string, number>();
  const tokenPattern = /^Bearer access\.(?<subject>.+)$/u;
  const folderPattern =
    /^\/v1\/me\/folders\/(?<folder>[^/]+)\/(?<what>changes|names|items)$/u;
  const sitePattern = /^\/v1\/sites\/(?<site>[^/]+)\/changes$/u;
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Reflect.get(value, key)
      : undefined;
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const pageOr410 = (page: unknown): Response =>
    page === undefined
      ? new Response(null, { status: 410 })
      : Response.json(page);
  /** One folder's answer: its feed's or listing's page, or its items by ID. */
  const folderAnswer = (
    world: Record<string, unknown>,
    subject: string,
    folder: string,
    what: string,
    url: URL
  ): Response => {
    const failing = field(world, "failing");
    if (Array.isArray(failing) && failing.includes(folder)) {
      return new Response(null, { status: 500 });
    }
    const held = field(field(world, "folders"), folder);
    const ignores = field(held, "ignores") === true;
    if (what !== "items") {
      return pageOr410(
        field(
          field(held, ignores ? "changes" : what),
          url.searchParams.get("from") ?? ""
        )
      );
    }
    const asked = url.searchParams.getAll("id");
    const key = `${subject} ${folder}`;
    fetched.set(key, [...(fetched.get(key) ?? []), asked]);
    if (ignores) {
      return pageOr410(field(field(held, "changes"), ""));
    }
    const most = field(held, "itemsMax");
    const ids = typeof most === "number" ? asked.slice(0, most) : asked;
    return Response.json({
      changes: ids.map(
        (id) =>
          field(field(held, "items"), id) ?? { gone: true, id, kind: "mail" }
      ),
      next: "items",
      more: false,
    });
  };
  /** A 429 asking to wait `throttle` seconds, or naming no wait (`unnamed`), if set so. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const throttledBy = (throttle: unknown): Response | undefined =>
    typeof throttle === "number" || throttle === "unnamed"
      ? new Response(null, {
          status: 429,
          headers:
            throttle === "unnamed" ? {} : { "retry-after": String(throttle) },
        })
      : undefined;
  /** The folder list's answer, each one counted for `subject`. */
  const folderListAnswer = (
    world: Record<string, unknown>,
    subject: string,
    url: URL
  ): Response => {
    lists.set(subject, (lists.get(subject) ?? 0) + 1);
    const throttled = throttledBy(field(world, "placesThrottle"));
    if (throttled !== undefined) {
      return throttled;
    }
    const placePages = field(world, "placePages");
    if (placePages !== undefined) {
      return pageOr410(field(placePages, url.searchParams.get("from") ?? ""));
    }
    const places = field(world, "places");
    return Array.isArray(places)
      ? Response.json({ folders: places })
      : new Response(null, { status: 500 });
  };
  /** The `files` feed's answer, each one counted for `subject`. */
  const filesAnswer = (
    world: Record<string, unknown>,
    subject: string,
    url: URL
  ): Response => {
    changes.set(subject, (changes.get(subject) ?? 0) + 1);
    const refused = field(world, "filesRefused");
    const status = field(refused, "status");
    if (typeof status === "number") {
      const text = field(refused, "text");
      const reason = field(refused, "reason");
      return new Response(typeof text === "string" ? text : null, {
        status,
        headers: typeof reason === "string" ? { "x-reason": reason } : {},
      });
    }
    const throttled = throttledBy(field(world, "filesThrottle"));
    if (throttled !== undefined) {
      return throttled;
    }
    const failing = field(world, "failing");
    if (Array.isArray(failing) && failing.includes("files")) {
      return new Response(null, { status: 500 });
    }
    return pageOr410(
      field(field(world, "pages"), url.searchParams.get("from") ?? "")
    );
  };
  /** The `sites` sync's answer: the sites to pick, or a site's feed's page. */
  const siteAnswer = (
    world: Record<string, unknown>,
    url: URL
  ): Response | undefined => {
    if (url.pathname === "/v1/sites") {
      const sites = field(world, "sites");
      return Array.isArray(sites)
        ? Response.json({ sites })
        : new Response(null, { status: 500 });
    }
    const site = sitePattern.exec(url.pathname)?.groups?.site;
    if (site === undefined) {
      return undefined;
    }
    const failing = field(world, "failing");
    if (Array.isArray(failing) && failing.includes(decodeURIComponent(site))) {
      return new Response(null, { status: 500 });
    }
    return pageOr410(
      field(
        field(field(world, "siteFeeds"), decodeURIComponent(site)),
        url.searchParams.get("from") ?? ""
      )
    );
  };
  return {
    control: async (request: Request): Promise<Response> => {
      if (request.method === "GET") {
        const url = new URL(request.url);
        if (url.searchParams.has("lists")) {
          return Response.json(
            lists.get(url.searchParams.get("subject") ?? "") ?? 0
          );
        }
        if (url.searchParams.has("changes")) {
          return Response.json(
            changes.get(url.searchParams.get("subject") ?? "") ?? 0
          );
        }
        const key = `${url.searchParams.get("subject") ?? ""} ${url.searchParams.get("folder") ?? ""}`;
        return Response.json(fetched.get(key) ?? []);
      }
      const posted: unknown = await request.json();
      const subject = field(posted, "subject");
      if (typeof subject !== "string") {
        return new Response(null, { status: 400 });
      }
      const world = worlds.get(subject) ?? {};
      for (const part of [
        "pages",
        "places",
        "placePages",
        "folders",
        "sites",
        "siteFeeds",
        "failing",
        "placesThrottle",
        "filesThrottle",
        "filesRefused",
      ]) {
        const value = field(posted, part);
        if (value !== undefined) {
          world[part] = value;
        }
      }
      worlds.set(subject, world);
      return new Response(null, { status: 204 });
    },
    answer: (request: Request, url: URL): Response | undefined => {
      if (url.hostname !== "api.sample.test") {
        return undefined;
      }
      const subject =
        tokenPattern.exec(request.headers.get("authorization") ?? "")?.groups
          ?.subject ?? "";
      const world = worlds.get(subject);
      if (world === undefined) {
        return undefined;
      }
      if (url.pathname === "/v1/me/changes") {
        return filesAnswer(world, subject, url);
      }
      if (url.pathname === "/v1/me/folders") {
        return folderListAnswer(world, subject, url);
      }
      const sites = siteAnswer(world, url);
      if (sites !== undefined) {
        return sites;
      }
      const matched = folderPattern.exec(url.pathname)?.groups;
      if (matched?.folder === undefined || matched.what === undefined) {
        return undefined;
      }
      return folderAnswer(
        world,
        subject,
        decodeURIComponent(matched.folder),
        matched.what,
        url
      );
    },
  };
};
