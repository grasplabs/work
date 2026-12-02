/**
 * Where tests set the deals of connect's sample CRM
 * (apps/connect/test/fixtures/sample-deals/connector.ts) for one API key:
 * POST `{ key, deals }`, each deal as the app's API answers it (`id`,
 * `title`, `status`, `pipeline_id`, `update_time`, `won_time`).
 */
export const sampleDealsControlUrl = "https://sample-deals-control.test/deals";

/**
 * The sample CRM's API, as its connector reads it: the account a key
 * signs in as (`GET /api/v2/users/me`), and a page of the key's deals
 * (`GET /api/v2/deals`, `GET /api/v2/pipelines/{pipeline}/deals`),
 * filtered by `status` and `updated_since`, sorted by update time, paged
 * by an offset in `cursor`. A key nobody set deals for has none.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sampleDealsFake = () => {
  const host = "api.sample-deals.test";
  const pipelinePath = /^\/api\/v2\/pipelines\/(?<pipeline>[^/]+)\/deals$/u;
  const dealsByKey = new Map<string, unknown[]>();
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- self-contained: core's tests embed this function's source
  const text = (value: unknown, key: string): string => {
    const found: unknown =
      typeof value === "object" && value !== null
        ? Reflect.get(value, key)
        : undefined;
    return typeof found === "string" || typeof found === "number"
      ? String(found)
      : "";
  };
  /** A page of `deals` as `query` asks, of `pipeline` if it names one. */
  const page = (
    deals: unknown[],
    query: URLSearchParams,
    pipeline?: string
  ): Response => {
    const status = query.get("status");
    const since = query.get("updated_since");
    const found = deals
      .filter(
        (deal) =>
          (pipeline === undefined || text(deal, "pipeline_id") === pipeline) &&
          (status === null || text(deal, "status") === status) &&
          (since === null || text(deal, "update_time") >= since)
      )
      .toSorted(
        (one, other) =>
          text(one, "update_time").localeCompare(text(other, "update_time")) ||
          Number(text(one, "id")) - Number(text(other, "id"))
      );
    if (query.get("sort_direction") === "desc") {
      found.reverse();
    }
    const offset = Number(query.get("cursor") ?? "0");
    const limit = Number(query.get("limit") ?? "100");
    return Response.json({
      data: found.slice(offset, offset + limit),
      additional_data: {
        next_cursor:
          offset + limit < found.length ? String(offset + limit) : null,
      },
    });
  };
  return {
    control: async (request: Request): Promise<Response> => {
      const body: unknown = await request.json();
      const key: unknown =
        typeof body === "object" && body !== null
          ? Reflect.get(body, "key")
          : undefined;
      const deals: unknown =
        typeof body === "object" && body !== null
          ? Reflect.get(body, "deals")
          : undefined;
      if (typeof key !== "string" || !Array.isArray(deals)) {
        return new Response("Expected { key, deals }", { status: 400 });
      }
      const listed: unknown[] = deals;
      dealsByKey.set(key, listed);
      return new Response(null, { status: 204 });
    },
    /** The app's answer to `request`, if it is one of the app's. */
    answer: (request: Request, url: URL): Response | undefined => {
      if (url.hostname !== host) {
        return undefined;
      }
      const key = request.headers.get("x-api-token") ?? "";
      if (url.pathname === "/api/v2/users/me") {
        return Response.json({ data: { id: `account-${key}` } });
      }
      const deals = dealsByKey.get(key) ?? [];
      if (url.pathname === "/api/v2/deals") {
        return page(deals, url.searchParams);
      }
      const pipeline = pipelinePath.exec(url.pathname)?.groups?.pipeline;
      return pipeline === undefined
        ? Response.json({ error: "No such route" }, { status: 404 })
        : page(deals, url.searchParams, pipeline);
    },
  };
};
