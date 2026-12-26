/**
 * A small client for the Cloudflare REST API, as the admin uses it to
 * provision and deploy client accounts. It speaks the API's envelope
 * (`{ success, errors, result }`) and retries what is safe to retry. A
 * 429 fails the call at once, never waited out in place: Cloudflare
 * blocks a token that passed its limit for five minutes, and every call
 * sent meanwhile only keeps the block going, so the caller waits the
 * block out itself (an organization's rollout parks its step,
 * src/rollout/org-rollout.ts). It keeps what it saw of the limit
 * (`usage`): the last `Ratelimit` header, and until when a 429 said to
 * wait.
 *
 * The token (the deployer's, from Secrets Store) goes only into the
 * `Authorization` header: never into a log, an error or a returned value
 * (threat model R17, CO3).
 */
import { whenAborted } from "@grasp-os/shared/deadline";
import { retryAfterSecondsOf } from "@grasp-os/shared/retry-after";
import { z } from "zod";

export const cloudflareApiBase = "https://api.cloudflare.com/client/v4";

/** Attempts per call, the first included. */
const maxAttempts = 4;

/** Waits before retry n (0-based): `retryDelayMs * 2^n`. */
const defaultRetryDelayMs = 500;

/**
 * How long a token is blocked after a 429 that names no `Retry-After`:
 * Cloudflare's documented block, five minutes (API limits).
 */
export const rateLimitBlockMs = 5 * 60_000;

/** The longest a 429's `Retry-After` is taken to mean, whatever it says. */
const longestRateLimitMs = 60 * 60_000;

/** How long a 429's `Retry-After` says to wait, in ms; undefined without one that can be read. */
const retryAfterMs = (response: Response | null): number | undefined => {
  const seconds =
    response?.status === 429
      ? retryAfterSecondsOf(response.headers.get("retry-after"))
      : undefined;
  return seconds === undefined
    ? undefined
    : Math.min(seconds * 1000, longestRateLimitMs);
};

/**
 * Cloudflare's `Ratelimit` header (API limits): a list of the limits the
 * call counted under, each its name, the requests left (`r`) and the
 * seconds until its window resets (`t`; its bucket full again, as
 * Cloudflare's own MCP server measured it), such as
 * `"default";r=1147;t=14`. `default` is the user's or account token's
 * limit, which every endpoint without one of its own counts under: the
 * one the budget is about. Others come on some calls (R2's
 * `rtwo_gw_apigw`, `workers_script_modify`) with their own counts, and are
 * not read. The name is read quoted, as Cloudflare sends it, or bare (a
 * token); the first item so named wins. Its values are integers, so an
 * item ends at the next comma.
 */
const tokenLimit =
  /(?:^|,)\s*(?:"default"|default)(?<parameters>(?:;[^,]*)?)(?:,|$)/u;
const ratelimitParts = /;\s*(?<key>[rt])=(?<value>\d+)/gu;

/** What the client last saw of the token's limit. */
export interface RateLimitSeen {
  /** Requests left in the window. */
  remaining: number;
  /** When the window resets: its bucket is full again. */
  resetAt: Date;
  /** When it was seen. */
  at: Date;
}

/** What a client saw of Cloudflare's rate limit, since it was made. */
export interface ApiUsage {
  /** Requests sent, each retry one more. */
  calls: number;
  /** Of their answers, those whose `Ratelimit` header carried the token's limit. */
  rated: number;
  /** The token's limit as the last header that carried it said; null while none did. */
  limit: RateLimitSeen | null;
  /** The header as it was last read, as Cloudflare wrote it; null while none was. */
  header: string | null;
  /** Until when the latest 429 said to wait; null while none came. */
  blockedUntil: Date | null;
}

/** The token's limit in `header`, a `Ratelimit` value read at `at`; null when it names none, or lacks `r` or `t`. */
const rateLimitOf = (header: string, at: Date): RateLimitSeen | null => {
  const parameters = tokenLimit.exec(header)?.groups?.parameters ?? "";
  const parts = new Map(
    Array.from(parameters.matchAll(ratelimitParts), ({ groups }) => [
      groups?.key,
      Number(groups?.value),
    ])
  );
  const remaining = parts.get("r");
  const reset = parts.get("t");
  return remaining === undefined || reset === undefined
    ? null
    : { remaining, resetAt: new Date(at.getTime() + reset * 1000), at };
};

/**
 * Methods Cloudflare applies at most once however often they're sent. Only
 * these are retried after a server error, whose request may have been
 * applied.
 */
const idempotentMethods: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "PUT",
  "DELETE",
]);

/** An error or message in the API's envelope. */
interface ApiMessage {
  code: number;
  message: string;
}

/**
 * The startup limits Cloudflare checks a Worker's upload against, each
 * with the text its refusal names it by, under the code it gives every
 * Worker it can't start (10021, which covers code that throws as it
 * loads too): https://developers.cloudflare.com/workers/observability/errors/#validation-errors-10021.
 * Fixed texts, which quote nothing the upload sent.
 */
const startupLimits = [
  ["cpu", "Script startup exceeded CPU time limit"],
  ["memory", "Script startup exceeded memory limit"],
] as const;
export type StartupLimit = (typeof startupLimits)[number][0];
const validationFailed = 10_021;

/** The startup limit `errors` say an upload went over, if they say one. */
const startupLimitOf = (
  errors: readonly ApiMessage[]
): StartupLimit | undefined =>
  startupLimits.find(([, text]) =>
    errors.some(
      ({ code, message }) => code === validationFailed && message.includes(text)
    )
  )?.[0];

/** A call Cloudflare refused, or that never got an answer. */
export class CloudflareApiError extends Error {
  /** The HTTP status; 0 when no response came. */
  readonly status: number;
  /** Cloudflare's error codes, such as 10007 for "not found". */
  readonly codes: readonly number[];
  /** The startup limit a Worker's upload went over, when that's why it was refused. */
  readonly startupLimit: StartupLimit | undefined;

  /**
   * Its message keeps Cloudflare's codes, and its messages unless the
   * call carried secrets (`ApiCall.carriesSecrets`).
   */
  constructor(
    method: string,
    path: string,
    status: number,
    errors: readonly ApiMessage[],
    { carriesSecrets = false }: { carriesSecrets?: boolean } = {}
  ) {
    const reasons = errors.map(({ code, message }) =>
      message === "" || carriesSecrets ? String(code) : `${code} ${message}`
    );
    super(
      `Cloudflare API ${method} ${path} failed (${status === 0 ? "no response" : status})${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}`
    );
    this.name = "CloudflareApiError";
    this.status = status;
    this.codes = errors.map(({ code }) => code);
    this.startupLimit = startupLimitOf(errors);
  }
}

/** Where a page sits in its list. */
export interface ResultInfo {
  total_count?: number;
  /** A cursor-paged list's next page (R2's object listing), while `is_truncated`. */
  cursor?: string;
  is_truncated?: boolean;
}

export interface ApiCall {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Below the API base, such as `/accounts/<id>/d1/database`. */
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** Sent as JSON. */
  json?: unknown;
  /**
   * Sent as is, with its type in `headers`: an upload's multipart form.
   * Made again for each attempt, since a stream is read once.
   */
  body?: () => ReadableStream<Uint8Array>;
  /**
   * The bearer token for a call that takes another one than the account's:
   * an assets upload session's. Kept out of errors like the account's.
   */
  bearer?: string;
  /**
   * Whether sending it twice does no more than sending it once, which
   * decides whether it's retried after a server error or no answer. By
   * default, what its method says: a content-addressed upload is a POST that
   * may be retried, a script upload with a Durable Object migration a PUT
   * that mustn't.
   */
  idempotent?: boolean;
  /**
   * Stops this call alone, as the client's `signal` stops all of them: its
   * request aborted, and no retry made or waited for after.
   */
  signal?: AbortSignal;
  /**
   * Checked before each time the call is sent, its retries included:
   * throws to stop it unsent. A runner's check that it still holds its
   * client, so a call it may no longer make is never sent again after a
   * lost answer (src/runners.ts).
   */
  beforeSend?: () => Promise<void>;
  /**
   * Whether what it sends carries secrets (a script upload's secret
   * bindings): its error then keeps Cloudflare's codes, and the startup
   * limit it names (`startupLimit`), never its messages, which may quote
   * what was sent, as an error's message can reach a log line or a
   * workflow's record of a failed step.
   */
  carriesSecrets?: boolean;
}

/** What a GraphQL query answered: its data, and the datasets that failed beside it, each with what Cloudflare said. */
export interface GraphqlAnswer<T> {
  data: T;
  failed: ReadonlyMap<string, string>;
}

/** A result, with the page of a list it is. */
export interface Page<T> {
  result: T;
  resultInfo?: ResultInfo;
}

export interface CloudflareApi {
  /** The result of `call`, checked against `schema`. */
  call: <T>(call: ApiCall, schema: z.ZodType<T>) => Promise<T>;
  /** The same, with the page it was: for lists. */
  page: <T>(call: ApiCall, schema: z.ZodType<T>) => Promise<Page<T>>;
  /**
   * The data a GraphQL Analytics API account `query` answers with
   * `variables`, checked against `schema`, and the datasets that failed
   * beside it: each field under the account that an error's path names (a
   * dataset it couldn't read, such as a span too long for it), whose data
   * reads as nothing counted and must not be shown. An error that names
   * no such field, or no data at all, throws.
   */
  graphql: <T>(
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T>
  ) => Promise<GraphqlAnswer<T>>;
  /** What the client saw of the rate limit, every call made through it so far. */
  usage: () => ApiUsage;
}

export interface CloudflareApiOptions {
  token: string;
  /** The first retry's wait, doubling after; tests pass 0. */
  retryDelayMs?: number;
  /**
   * The most one call waits between its attempts, all waits together: a
   * retry that would wait past it isn't made, and the call fails as its
   * last attempt did. Unset, a call makes all its attempts.
   */
  waitBudgetMs?: number;
  /**
   * Stops every call made through the client: requests under way are
   * aborted, and none is retried or waited for after. Unset, calls run to
   * their end.
   */
  signal?: AbortSignal;
}

/**
 * The API's envelope. A response without one (an edge error page) fails by
 * its status alone.
 */
const envelopeSchema = z.object({
  success: z.boolean(),
  // Null rather than empty on some answers: an assets upload session's
  // success answers `"errors": null` (and null `messages`, `result_info`),
  // as a real account showed (GRA-430). Read as none.
  errors: z
    .array(z.object({ code: z.number(), message: z.string() }))
    .nullish()
    .transform((errors) => errors ?? []),
  result: z.unknown(),
  result_info: z
    .object({
      total_count: z.number().optional(),
      cursor: z.string().optional(),
      is_truncated: z.boolean().optional(),
    })
    .nullish(),
});
type Envelope = z.infer<typeof envelopeSchema>;

/** A GraphQL answer: its data, and its errors, if any, each with where it is. */
const graphqlSchema = z.object({
  data: z.unknown().nullish(),
  errors: z
    .array(
      z.object({
        message: z.string(),
        path: z.array(z.union([z.string(), z.number()])).nullish(),
      })
    )
    .nullish()
    .transform((errors) => errors ?? []),
});

/** The field under the account an error's path names (`viewer.accounts[0].<field>`); undefined for none. */
const failedField = (path: readonly (string | number)[] | null | undefined) =>
  path?.[0] === "viewer" &&
  path[1] === "accounts" &&
  typeof path[3] === "string"
    ? path[3]
    : undefined;

/** The errors a refused GraphQL query names, in its own answer or the API's envelope; null for neither. */
const refusalOf = async (response: Response): Promise<ApiMessage[] | null> => {
  try {
    const body: unknown = await response.json();
    const graphqlErrors = graphqlSchema.safeParse(body);
    if (graphqlErrors.success && graphqlErrors.data.errors.length > 0) {
      return graphqlErrors.data.errors.map(({ message }) => ({
        code: 0,
        message,
      }));
    }
    const envelope = envelopeSchema.safeParse(body);
    return envelope.success ? envelope.data.errors : null;
  } catch {
    return null;
  }
};

/** The envelope of a response, or null when it has none (an edge error page). */
const envelopeOf = async (response: Response): Promise<Envelope | null> => {
  try {
    const parsed = envelopeSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

/**
 * Whether a call that got `status` (0 for no answer) may be tried again
 * after attempt `attempt` (from 0): a server error or no answer, for a
 * call sending which twice does no more than once.
 */
const retryable = (call: ApiCall, status: number, attempt: number) =>
  attempt + 1 < maxAttempts &&
  (status === 0 || status >= 500) &&
  (call.idempotent ?? idempotentMethods.has(call.method));

/** A client for the API with `token`. */
export const cloudflareApi = ({
  token,
  retryDelayMs = defaultRetryDelayMs,
  waitBudgetMs = Number.POSITIVE_INFINITY,
  signal,
}: CloudflareApiOptions): CloudflareApi => {
  /** What stops `call`: the client's signal, its own, or both. */
  const stopOf = (call: ApiCall): AbortSignal | undefined => {
    if (call.signal === undefined) {
      return signal;
    }
    return signal === undefined
      ? call.signal
      : AbortSignal.any([signal, call.signal]);
  };

  /** Waits `ms` between attempts of `call`, or less, throwing, if it's stopped. */
  const pause = async (call: ApiCall, ms: number): Promise<void> => {
    const stop = stopOf(call);
    await (stop === undefined
      ? scheduler.wait(ms)
      : Promise.race([scheduler.wait(ms), whenAborted(stop)]));
  };

  const seen: ApiUsage = {
    calls: 0,
    rated: 0,
    limit: null,
    header: null,
    blockedUntil: null,
  };

  /** Notes what `response` says of the rate limit. */
  const note = (response: Response | null): void => {
    seen.calls += 1;
    if (response === null) {
      return;
    }
    const at = new Date();
    const header = response.headers.get("ratelimit");
    if (header !== null) {
      seen.header = header;
    }
    const limit = header === null ? null : rateLimitOf(header, at);
    if (limit !== null) {
      seen.rated += 1;
      seen.limit = limit;
    }
    if (response.status === 429) {
      seen.blockedUntil = new Date(
        at.getTime() + (retryAfterMs(response) ?? rateLimitBlockMs)
      );
    }
  };

  const send = async (call: ApiCall): Promise<Response | null> => {
    const stop = stopOf(call);
    const url = new URL(`${cloudflareApiBase}${call.path}`);
    for (const [name, value] of Object.entries(call.query ?? {})) {
      url.searchParams.set(name, value);
    }
    const headers = new Headers(call.headers);
    headers.set("authorization", `Bearer ${call.bearer ?? token}`);
    let body: BodyInit | undefined = call.body?.();
    if (call.json !== undefined) {
      // JSON unless the call names a type of its own (a merge patch's).
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
      body = JSON.stringify(call.json);
    }
    let response: Response | null;
    try {
      response = await fetch(url, {
        method: call.method,
        headers,
        body,
        // The API never redirects: another host never gets the token.
        redirect: "manual",
        signal: stop,
      });
    } catch {
      // Stopped by a signal: not a lost answer to retry.
      stop?.throwIfAborted();
      // A network error: no answer, and nothing of it is kept, since its
      // message could echo the request.
      response = null;
    }
    note(response);
    return response;
  };

  /**
   * How long to wait before the attempt after `attempt`, doubling;
   * undefined when that would take a call that waited `waited` already
   * past its budget.
   */
  const waitBefore = (attempt: number, waited: number): number | undefined => {
    const wait = retryDelayMs * 2 ** attempt;
    return waited + wait > waitBudgetMs ? undefined : wait;
  };

  /** Sends `call`, retrying what is safe to retry; `attempt` counts from 0. */
  const page = async <T>(
    call: ApiCall,
    schema: z.ZodType<T>,
    attempt = 0,
    waited = 0
  ): Promise<Page<T>> => {
    await call.beforeSend?.();
    const response = await send(call);
    const status = response?.status ?? 0;
    const envelope = response === null ? null : await envelopeOf(response);
    if (response?.ok === true && envelope?.success === true) {
      return {
        result: schema.parse(envelope.result),
        resultInfo: envelope.result_info ?? undefined,
      };
    }
    // No answer at all is retried like a server error: the call may or may
    // not have been applied.
    const wait = retryable(call, status, attempt)
      ? waitBefore(attempt, waited)
      : undefined;
    if (wait === undefined) {
      throw new CloudflareApiError(
        call.method,
        call.path,
        status,
        envelope?.errors ?? [],
        { carriesSecrets: call.carriesSecrets === true }
      );
    }
    await pause(call, wait);
    return await page(call, schema, attempt + 1, waited + wait);
  };

  /** Sends a GraphQL query, retrying as `page` does; `attempt` counts from 0. */
  const graphql = async <T>(
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T>,
    attempt = 0,
    waited = 0
  ): Promise<GraphqlAnswer<T>> => {
    // A query changes nothing, so it's safe to send again.
    const call: ApiCall = {
      method: "POST",
      path: "/graphql",
      json: { query, variables },
      idempotent: true,
    };
    const response = await send(call);
    const status = response?.status ?? 0;
    if (response?.ok === true) {
      const answer = graphqlSchema.parse(await response.json());
      const fields = answer.errors.map(({ path }) => failedField(path));
      if (
        fields.includes(undefined) ||
        answer.data === null ||
        answer.data === undefined
      ) {
        throw new CloudflareApiError(
          call.method,
          call.path,
          status,
          answer.errors.map(({ message }) => ({ code: 0, message }))
        );
      }
      const failed = new Map<string, string>();
      for (const { path, message } of answer.errors) {
        const field = failedField(path) ?? "";
        const before = failed.get(field);
        failed.set(
          field,
          before === undefined ? message : `${before}; ${message}`
        );
      }
      return { data: schema.parse(answer.data), failed };
    }
    const wait = retryable(call, status, attempt)
      ? waitBefore(attempt, waited)
      : undefined;
    if (wait === undefined) {
      // A refused query (400) says why in its own errors, or in the
      // API's envelope: kept, as the dataset it names is the one to fix.
      const said = response === null ? null : await refusalOf(response);
      throw new CloudflareApiError(call.method, call.path, status, said ?? []);
    }
    await pause(call, wait);
    return await graphql(query, variables, schema, attempt + 1, waited + wait);
  };

  return {
    page,
    graphql,
    call: async (call, schema) => {
      const { result } = await page(call, schema);
      return result;
    },
    usage: () => ({ ...seen }),
  };
};

/**
 * Refusals a later attempt may get past: a timeout, and a rate limit once
 * its block is over.
 */
const transientStatuses: ReadonlySet<number> = new Set([408, 429]);

/**
 * Whether an answer with `status` refuses the call for good: a 4xx other
 * than a timeout or a rate limit, which trying again won't change.
 */
export const isRefusalStatus = (status: number): boolean =>
  status >= 400 && status < 500 && !transientStatuses.has(status);

/** Whether `error` is Cloudflare refusing the call for good (`isRefusalStatus`). */
export const isRefused = (error: unknown): error is CloudflareApiError =>
  error instanceof CloudflareApiError && isRefusalStatus(error.status);

/**
 * Whether `error` is Cloudflare itself refusing the call outright, so
 * nothing of it ran: refused for good (`isRefused`), with error codes it
 * wrote. A 4xx with none may come from a proxy in front of it, after the
 * call was passed on.
 */
export const isRefusedOutright = (
  error: unknown
): error is CloudflareApiError => isRefused(error) && error.codes.length > 0;

/** Whether `error` is Cloudflare saying the thing doesn't exist. */
export const isNotFound = (error: unknown): boolean =>
  error instanceof CloudflareApiError && error.status === 404;

/** Items per page of a list: the most every list endpoint allows. */
const perPage = 50;

/** Most pages a list walks: well past any account's resources. */
const maxPages = 20;

/**
 * Every item of a paged list, from page `page` on. Throws past `maxPages`
 * rather than return a partial list, which would read as "not there".
 */
export const listAll = async <T>(
  api: CloudflareApi,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
  page = 1
): Promise<T[]> => {
  if (page > maxPages) {
    throw new Error(`Listing ${path} passed ${maxPages} pages`);
  }
  const { result, resultInfo } = await api.page(
    {
      method: "GET",
      path,
      query: { ...query, page: String(page), per_page: String(perPage) },
    },
    z.array(schema)
  );
  const total = resultInfo?.total_count;
  const seen = (page - 1) * perPage + result.length;
  if (result.length < perPage || (total !== undefined && seen >= total)) {
    return result;
  }
  return [...result, ...(await listAll(api, path, schema, query, page + 1))];
};
