import { ToolError, v } from "@grasp-os/sdk/connector";

// Shopify's Admin API over REST, as this connector's tools reach it: one
// shop, at the host its connection holds, through connect's egress, which
// adds the token and lets through only the called tool's routes. REST and
// not GraphQL: every GraphQL request is a POST, which no read may send.

/** The shop's own host, one name under Shopify's domain. */
export const shopHost = "{shop}.myshopify.com";

/**
 * The version of the API every route is under. Shopify takes it until
 * 16 October 2027, and answers a later request in its oldest version left.
 */
const apiVersion = "2026-10";

export const apiBase = `/admin/api/${apiVersion}`;

/**
 * Where connector code sends its own requests for `shopHost`: the
 * template's stand-in, which connect's egress fills with the connection's.
 */
const apiUrl = `https://shop.myshopify.com.invalid${apiBase}`;

/** The most Shopify lists at once. */
const maxLimit = 250;

/** Text as Shopify answers it: null, or left out, where it has none. */
export const text = v.string().nullable().optional();
export const flag = v.boolean().nullable().optional();
export const amount = v.number().nullable().optional();
/** A record's number at Shopify. */
export const id = v.number().integer();
/** A record's number as a call gives it, which goes in the request's path. */
export const askedId = id.min(1);
/** A record another names, which may be gone. */
export const otherId = v.number().integer().nullable().optional();

/** A postal address, an order's or a customer's. */
export const Address = v.object({
  first_name: text,
  last_name: text,
  company: text,
  address1: text,
  address2: text,
  zip: text,
  city: text,
  province: text,
  province_code: text,
  country: text,
  country_code: text,
  phone: text,
});

/** A filter by one name, or by a list of names or ids split by commas. */
export const nameFilter = v.string().min(1).max(255).optional();
export const listFilter = v.string().min(1).max(4096).optional();

/** What every list takes to be read page by page. */
export const pageArgs = {
  limit: v.number().integer().min(1).max(maxLimit).optional(),
  page_info: v.string().min(1).max(4096).optional(),
};

/** How a list says it is paged, in its description. */
export const paging =
  "Gives 50 at a time unless limit says otherwise (at most 250). For the next page, give page_info the next of the page before: the filters of the first page still hold, and any others are ignored.";

/** What a filter by time takes. */
export const time = v.string().datetime().optional();

/** A schema's description of itself, as `kept` reads it. */
type Descriptor = ReturnType<typeof v.json>["descriptor"];

interface ListSchema<Item> {
  readonly descriptor: Descriptor;
  readonly "~standard": {
    readonly validate: (
      value: unknown
    ) =>
      | { readonly value: Item[]; readonly issues?: undefined }
      | { readonly issues: readonly { readonly code: string }[] };
  };
}

/**
 * `value` with only the fields `descriptor` declares, at any depth, as
 * `ctx.api` leaves out the others: what Shopify adds never breaks a list,
 * and what a tool doesn't name never leaves this code.
 */
const kept = (descriptor: Descriptor, value: unknown): unknown => {
  if (descriptor.kind === "array" && Array.isArray(value)) {
    return value.map((each) => kept(descriptor.item, each));
  }
  if (
    descriptor.kind === "object" &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  ) {
    return Object.fromEntries(
      Object.entries(descriptor.fields).flatMap(([name, field]) =>
        Object.hasOwn(value, name)
          ? [[name, kept(field, Reflect.get(value, name))]]
          : []
      )
    );
  }
  return value;
};

const unexpected = (): ToolError =>
  new ToolError("Shopify's answer isn't what the connector expects", {
    code: "failed",
  });

const tooLarge = (): ToolError =>
  new ToolError("Shopify's answer is too large to read: ask for less", {
    code: "too_large",
  });

// A `Link` header, by RFC 8288's grammar (section 3): each link a target in
// angle brackets and its parameters, a parameter's value a token or a
// quoted string (RFC 9110, section 5.6), which may hold a comma or a
// semicolon.
const linkParameter =
  /[\t ]*;[\t ]*(?<name>[\w!#$%&'*+\-.^`|~]+)(?:[\t ]*=[\t ]*(?:"(?<quoted>(?:[^"\\]|\\.)*)"|(?<token>[\w!#$%&'*+\-.^`|~]+)))?/gu;
const link = new RegExp(
  `<(?<target>[^>]*)>(?<parameters>(?:${linkParameter.source.replaceAll(/\?<\w+>/gu, "?:")})*)`,
  "gu"
);

/**
 * The `page_info` of the next page, or null on the last one. Only that is
 * taken from the link Shopify answers, never its address: the next call
 * goes where every call goes.
 */
const nextPage = (header: string | null): string | null => {
  for (const { groups } of (header ?? "").matchAll(link)) {
    const rel = [...(groups?.parameters ?? "").matchAll(linkParameter)].find(
      (parameter) => parameter.groups?.name?.toLowerCase() === "rel"
    )?.groups;
    const relations = (rel?.quoted ?? rel?.token ?? "").toLowerCase();
    if (relations.split(" ").includes("next")) {
      const info = URL.parse(groups?.target ?? "", apiUrl)?.searchParams.get(
        "page_info"
      );
      if (info === undefined || info === null || info === "") {
        throw unexpected();
      }
      return info;
    }
  }
  return null;
};

// How connect's egress marks an answer of its own, and how the body of one
// past its size limit ends (`egressHeader` and `egressTooLargeMessage` in
// the runtime). The SDK gives a connector neither, so they are named here,
// and connect's test/shopify.test.ts holds them to what the egress sends.
const egressHeader = "grasp-egress";
const egressTooLargeMessage = "The provider's response is too large";

/** The wait a rate limit stands for where it names none, in seconds. */
const defaultWaitSeconds = 60;
const maxWaitSeconds = 3600;

/**
 * The seconds `retry-after` gives, if it does. Connect's egress writes
 * what it read of Shopify's there, as whole seconds.
 */
const waitOf = (headers: Headers): number | undefined => {
  const value = headers.get("retry-after")?.trim() ?? "";
  return /^\d+$/u.test(value)
    ? Math.min(Number(value), maxWaitSeconds)
    : undefined;
};

/** An answer connect's egress gave in Shopify's place. */
const egressFailure = (kind: string): ToolError => {
  if (kind === "refused") {
    return new ToolError("Connect's egress refused the request", {
      code: "egress_refused",
    });
  }
  if (kind === "held") {
    return new ToolError(
      "Connect held the request back for now: nothing was done. Try again in a moment.",
      { code: "egress_held", notPerformed: true }
    );
  }
  return new ToolError("Connect's egress withheld Shopify's answer", {
    code: "egress_failed",
  });
};

/**
 * Why a list wasn't answered: the same error `ctx.api` gives a read for the
 * same answer (the runtime's provider.ts), as a list can't go through it
 * (`listed`). But for the code an answer names, as Shopify's name none.
 */
const failureOf = ({ status, headers }: Response): ToolError => {
  const egress = headers.get(egressHeader);
  if (egress !== null) {
    return egressFailure(egress);
  }
  const retryAfterSeconds = waitOf(headers);
  if (status === 429 || (status === 403 && retryAfterSeconds !== undefined)) {
    return new ToolError(
      "Shopify is rate limiting requests: nothing was done. Try again later.",
      {
        code: "throttled",
        retryAfterSeconds: retryAfterSeconds ?? defaultWaitSeconds,
        notPerformed: true,
      }
    );
  }
  if (status === 503) {
    return new ToolError("Shopify is unavailable. Try again later.", {
      code: "unavailable",
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      notPerformed: true,
    });
  }
  if (status === 401 || status === 403) {
    return new ToolError("Shopify refused access", {
      code: "access_denied",
      accessStatus: status,
    });
  }
  if (status === 404) {
    return new ToolError("Shopify has no such item", { code: "not_found" });
  }
  if (status === 400 || status === 422) {
    return new ToolError("Shopify refused the request", { code: "invalid" });
  }
  if (status === 410) {
    return new ToolError("Shopify no longer has this item", { code: "gone" });
  }
  return new ToolError(`Shopify answered ${status}`, { code: "failed" });
};

/** The body of Shopify's answer, whole. */
const bodyOf = async (response: Response): Promise<string> => {
  try {
    return await response.text();
  } catch (error) {
    // One that broke off on the way is another failure, to try again.
    throw error instanceof Error && error.message === egressTooLargeMessage
      ? tooLarge()
      : error;
  }
};

/**
 * One page of the list at `path`, its records under `key`. One request a
 * call: whoever calls asks for the next page, so a shop that always names
 * one keeps no call going.
 *
 * Sent with `fetch`, as `ctx.api` gives an answer's body alone, with no way
 * to read a header, and Shopify names the next page only in `Link`. Connect's egress holds it
 * to the tool's declared routes all the same.
 */
export const listed = async <Item>(
  path: string,
  key: string,
  items: ListSchema<Item>,
  {
    limit,
    page_info,
    ...filters
  }: {
    limit?: number | undefined;
    page_info?: string | undefined;
    [filter: string]: string | number | undefined;
  }
): Promise<{ items: Item[]; next: string | null }> => {
  const url = new URL(`${apiUrl}${path}`);
  // Shopify refuses a filter beside `page_info`, which holds the first
  // page's own.
  const query = page_info === undefined ? filters : { page_info };
  for (const [name, value] of Object.entries({ ...query, limit })) {
    if (value !== undefined) {
      url.searchParams.set(name, String(value));
    }
  }
  const response = await fetch(url);
  if (!response.ok) {
    await response.body?.cancel();
    throw failureOf(response);
  }
  const body = await bodyOf(response);
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch {
    throw unexpected();
  }
  const records: unknown =
    typeof answer === "object" && answer !== null
      ? Reflect.get(answer, key)
      : undefined;
  const checked = items["~standard"].validate(kept(items.descriptor, records));
  if (checked.issues !== undefined) {
    throw checked.issues.some(({ code }) => code === "value.too_complex")
      ? tooLarge()
      : unexpected();
  }
  return {
    items: checked.value,
    next: nextPage(response.headers.get("link")),
  };
};
