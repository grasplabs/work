import {
  retryAfterOf,
  stampHeader,
  stampPattern,
} from "@grasp-os/runtime/connector";
import { readAtMost } from "@grasp-os/shared/http";
import type { Json } from "@grasp-os/shared/json";
import { errorName } from "@grasp-os/shared/log";

import type { Connection } from "../connectors/connections.ts";
import type { eventSources } from "../db/schema.ts";

// What an event type is to connect (event-sources.ts), and how its sources are
// polled: the types each provider's events module (graph-events.ts,
// google-events.ts) implements.
//
// Every type is read through one poll, shaped like MCP's `events/poll`
// (SEP-3415, the events extension): it is asked with where the last poll
// left off (`cursor`, opaque to connect, `null` when the source has none)
// and answers the events since, where the next poll goes on from, whether
// more is waiting (`hasMore`), and whether the cursor could no longer be
// read on from (`truncated`). The request and the answer are plain data,
// so a poll can later run somewhere else than in connect's own code; what
// it reaches the provider with is separate (`PollContext`). Where a source
// stands is kept by event-polling.ts, which alone decides when to poll.

/** A source's row. */
export type EventSource = typeof eventSources.$inferSelect;

/**
 * The requests one sync may still send out, shared by every source it
 * reads, whichever the provider: a Worker invocation may only send so
 * many subrequests.
 */
export interface RequestBudget {
  /** The requests left. */
  readonly left: number;
  /**
   * Counts one request, or throws a `spent` SourceError when none is
   * left: the read stops there, keeps its cursor, and is read again by
   * the next sync. So the budget is a hard bound.
   */
  spend: () => void;
}

/**
 * What a read reaches a provider with: the connection's access token, or
 * its API key in the header its provider takes it in, for the provider's
 * own hosts only; the sync's request budget; and what pauses the
 * connection for every caller as its provider's answer asks, if it does,
 * or as its connector names it a rate limit (`rateLimited`), with the
 * seconds the pause in force has left (network/pause.ts `readerPauses`). Null
 * only for a key tried before it is any connection's.
 */
export type ProviderAccess = (
  | { token: string }
  | { credential: { headers: Readonly<Record<string, string>> } }
) & {
  budget: RequestBudget;
  pauses:
    | ((
        response: Response,
        reader: string,
        rateLimited: boolean
      ) => Promise<number | undefined>)
    | null;
};

/**
 * One poll of a source, as `events/poll` asks it: what to read from, and
 * which items still count as new.
 */
export interface PollRequest {
  /**
   * Where the last poll left off, as its answer said; `null` when the
   * source has none: it is new, or it lost its cursor.
   *
   * A type that can only read on from a position (`EventKind.primed`)
   * answers a `null` poll as the SEP does: no events, and where the
   * provider stands as it is asked, as the cursor. A type that can read
   * from a time (`m365.mail.received`) doesn't: it reads from
   * `caughtUpAt`, or `startedAt` before any poll caught up, and answers the
   * events since. That differs from the SEP's `null` poll, which reads
   * nothing from before it, because connect's request carries those
   * times, which the SEP's doesn't: so a new source whose first poll comes
   * late misses nothing, nor does one whose cursor the provider dropped
   * (a 410) miss what arrived in between. What it reads again is the same
   * events, under the same IDs.
   */
  cursor: string | null;
  /** The resource the source is held to (a mailbox, a drive); `""` for the account's own. */
  resource: string;
  /** When the source started. */
  startedAt: Date;
  /**
   * When a poll last reached the end of what the provider had (`hasMore`
   * false); `null` before the first did.
   */
  caughtUpAt: Date | null;
}

/**
 * What a poll found, as `events/poll` answers it: the events since the
 * cursor, the cursor to poll on from, and whether more is waiting
 * already (`hasMore`: the next poll is due at once).
 *
 * Or `truncated`: the cursor can no longer be read on from, so events
 * since it may be lost. The SEP's answer then carries a fresh cursor, a
 * position the poll can serve from, and the events after the skip, if
 * any. event-polling.ts keeps that cursor as a poll that succeeded (no failure
 * counted, no wait beyond the usual, at once with `hasMore`), passes the
 * events on, and records the possible gap in the audit log. Only a
 * connector's own poll gives one (declared-events.ts). None of connect's
 * own types has a position to give at that point, so each answers with a
 * `null` cursor and no events, and event-polling.ts takes that as a failed poll
 * whose cursor is gone (`SourceError.resync`): the source loses its
 * cursor, waits as after a failure, and is then polled without one
 * (`PollRequest.cursor`). `reason`, connect's own and not the SEP's, says
 * why, for that failure's log.
 *
 * Connect's own types answer in typed code, so their answers aren't
 * checked. An answer from an isolate is outside input, checked before
 * event-polling.ts reads it (declared-events.ts). Only such an answer has
 * `dropped`: how many occurrences the connector's server left out, each
 * not what its event declares; the rest of the answer is kept as any
 * other's, and event-polling.ts records the count in the audit log.
 */
export type PollAnswer =
  | {
      events: ReadEvent[];
      cursor: string;
      hasMore: boolean;
      truncated?: false;
      dropped?: number;
    }
  | {
      events: ReadEvent[];
      cursor: string | null;
      hasMore: boolean;
      truncated: true;
      reason?: string;
      dropped?: number;
    };

/** What a poll that runs in connect reaches its provider with. */
export interface PollContext {
  connection: Connection;
  access: ProviderAccess;
  /**
   * Goes through a provider's pages from `start`, each fetched with the
   * connection's token by `page`, until the provider says it's at the end
   * (`end`, a link to read on from next time) or it has `readMaxItems`
   * (`next`, a link to the rest), at most a page more. The items read,
   * where to go on, and whether there's more.
   */
  pages: <Item>(
    page: (
      access: ProviderAccess,
      url: string
    ) => Promise<{ items: Item[]; next?: string; end?: string }>,
    start: string
  ) => Promise<{ items: Item[]; cursor: string; hasMore: boolean }>;
}

/**
 * One event a read found: the provider's ID of the item, and its payload;
 * for a message, the stamp it carries (`stampHeader`) if it carries one,
 * which core checks against its own record before it believes it. Its
 * key in the outbox is its ID, but for a sync page's part, keyed by the
 * page its index staged (`key`, sync/declared-syncs.ts `pageDigest`).
 */
export interface ReadEvent {
  id: string;
  payload: Json;
  stamp?: string;
  key?: string;
}

/**
 * The stamp of a message whose headers are `headers` (`stampHeader`): the
 * first such header that is a stamp (`stampPattern`); none otherwise.
 */
export const stampOf = (
  headers: readonly { name: string; value: string }[] | null | undefined
): string | undefined => {
  const name = stampHeader.toLowerCase();
  return headers
    ?.filter((header) => header.name.toLowerCase() === name)
    .map(({ value }) => value.trim())
    .find((value) => stampPattern.test(value));
};

/** One type of event, and how its sources are polled. */
export interface EventKind {
  /** The provider and native connector whose connections report it. */
  provider: string;
  server: string;
  /** The read action whose data its events carry, which a listener must be allowed. */
  action: string;
  /** What it says happened, in English (`ConnectionEvent.description`). */
  description: string;
  /** Whether a permission's resource is one of this type's sources. */
  isResource: (resource: string) => boolean;
  /**
   * Whether a permission on the whole connection is a source too: the
   * account's own mailbox or drive. Without one (Google has no drive ID
   * for a person's My Drive), only a permission naming a resource is.
   */
  wholeConnection: boolean;
  /**
   * Whether the provider can only read on from a position, not from a
   * time: a poll with a `null` cursor takes where it stands as it is
   * asked. event-polling.ts primes such a source, polling it with `null`, as
   * soon as it starts, so a first poll that comes late still reads
   * everything since; and again once it has lost its cursor, after the
   * wait of the failed poll that lost it (`failRead`: a minute at least).
   * It is polled on only once it has a cursor. Otherwise a poll with a
   * `null` cursor reads from when the source last caught up, or started.
   */
  primed: boolean;
  poll: (request: PollRequest, context: PollContext) => Promise<PollAnswer>;
}

/** Why a source's poll failed, and what to do about it. */
export class SourceError extends Error {
  /** The provider asked to wait this long. */
  readonly retryAfterMs: number | undefined;
  /**
   * The cursor can't be read on from, as the provider showed in the
   * middle of a poll (a 410, Google's 404, a link to another host), or as
   * a `truncated` answer says: the source loses its
   * cursor, and its next poll, after the failure's wait, has none.
   */
  readonly resync: boolean;
  /** The provider's HTTP status, when it answered with an error. */
  readonly status: number | undefined;
  /**
   * The provider asked to be called less: a 429 or a 503, an answer its
   * connector names a rate limit (`isThrottled`, such as Google's 403
   * `rateLimitExceeded`), or any answer that paused the connection
   * (`pausedFor`), such as a 403 with `retry-after`. Each reader reports
   * it as throttled, whatever its status.
   */
  readonly throttled: boolean;
  /**
   * The sync's request budget ran out: not a failure of the source, which
   * keeps its cursor and is read by the next sync.
   */
  readonly spent: boolean;
  /**
   * The provider refused the service itself, one not switched on for the
   * deployment's OAuth client (its connector's `isServiceOff`): no
   * connection fixes it, so the source is never held as refused, and is
   * tried again hourly, primed or not (event-polling.ts).
   */
  readonly serviceOff: boolean;
  /**
   * The source failed outright, not once more in a row: a sync's source,
   * the only kind that fails so, is told failing and read only daily at
   * once, as after `syncFailedLimit` failures (event-polling.ts
   * `failSyncRead`). A sync's second `restart` before it read changes since its
   * first, and each after it, or a listing that comes back to a checkpoint it
   * already reached (sync/declared-syncs.ts).
   */
  readonly failsSource: boolean;
  /**
   * The provider refused the service because the company's own settings
   * there switched it off for Grasp (its connector's `isOrgBlocked`): no
   * connection fixes that either, so the source is held as a service not
   * switched on is (`serviceOff`), and only the words differ.
   */
  readonly orgBlocked: boolean;
  /**
   * The vendor refused the connection's access, as a declared poll's
   * Forbidden says (declared-events.ts): its own mark, never read from a
   * status, which a rate limit or a pause may share. Such a refusal marks
   * the connection for connecting again where its grant lacks the poll's
   * rights (event-polling.ts `markIfRefusedForRights`).
   */
  readonly accessDenied: boolean;
  /** The provider's answer was larger than a read takes. */
  readonly tooLarge: boolean;

  constructor(
    message: string,
    options: {
      retryAfterMs?: number;
      resync?: boolean;
      status?: number;
      /** By default, whether `status` is 429 or 503. */
      throttled?: boolean;
      spent?: boolean;
      serviceOff?: boolean;
      failsSource?: boolean;
      orgBlocked?: boolean;
      accessDenied?: boolean;
      tooLarge?: boolean;
    } = {}
  ) {
    super(message);
    this.name = "SourceError";
    this.retryAfterMs = options.retryAfterMs;
    this.resync = options.resync ?? false;
    this.status = options.status;
    this.throttled =
      options.throttled ?? (options.status === 429 || options.status === 503);
    this.spent = options.spent ?? false;
    this.serviceOff = options.serviceOff ?? false;
    this.failsSource = options.failsSource ?? false;
    this.orgBlocked = options.orgBlocked ?? false;
    this.accessDenied = options.accessDenied ?? false;
    this.tooLarge = options.tooLarge ?? false;
  }

  /**
   * Whether no connection fixes the failure: a service not switched on for
   * Grasp (`serviceOff`), or one the company's own settings switched off
   * (`orgBlocked`). Such a source is never refused, and waits an hour at
   * least between tries (event-polling.ts).
   */
  get noConnectionFixes(): boolean {
    return this.serviceOff || this.orgBlocked;
  }
}

/** A budget of `requests` requests. */
export const requestBudget = (requests: number): RequestBudget => {
  let left = requests;
  return {
    get left() {
      return left;
    },
    spend: () => {
      if (left <= 0) {
        throw new SourceError("The sync's request budget is spent", {
          spent: true,
        });
      }
      left -= 1;
    },
  };
};

/**
 * Items after which one read of a source stops, which bounds its events
 * too: at most a page past it.
 */
export const readMaxItems = 100;
/** How long one request to a provider may take. */
const requestTimeoutMs = 15_000;
/** Largest answer read from a provider, in bytes. */
export const answerMaxBytes = 4 * 1024 * 1024;
/** The longest a source that fails, or an event whose delivery does, waits. */
export const maxWaitMs = 60 * 60_000;

/**
 * The wait after `failures` failures in a row: a minute, doubling, to an
 * hour. A source's (event-polling.ts) and a reader-groups read's rate-limited
 * turns (sync/reader-groups.ts).
 */
export const backoffMs = (failures: number): number =>
  Math.min(60_000 * 2 ** Math.max(failures - 1, 0), maxWaitMs);
/**
 * How long before the last read an item may be dated and still be new: a
 * provider can show an item a little after the time it gives it.
 */
const lateItemMs = 10 * 60_000;

/**
 * The earliest an item may be dated and still be new to a poll: after its
 * source started, and not long before it last caught up, so an item shown
 * again only because it changed (read, flagged, edited) isn't reported
 * again.
 */
export const newSince = ({
  startedAt,
  caughtUpAt,
}: Pick<PollRequest, "startedAt" | "caughtUpAt">): Date =>
  new Date(
    Math.max(
      startedAt.getTime(),
      caughtUpAt === null ? 0 : caughtUpAt.getTime() - lateItemMs
    )
  );

/** At or after `since`, by an ISO timestamp the provider wrote; false without one. */
export const isSince = (
  at: string | null | undefined,
  since: Date
): boolean => {
  const time = Date.parse(at ?? "");
  return Number.isFinite(time) && time >= since.getTime();
};

/**
 * Pauses the connection `access` reads for as long as its provider's
 * answer asks, if it does, as the egress does for a native connector's
 * call, or as the provider's connector names it a rate limit
 * (`rateLimited`, its `isThrottled`): the wait the pause in force has
 * left, in milliseconds. A read's answers come only from the hosts its
 * credential goes to (`isProviderUrl`), or from the download one of them
 * sent it to, so the rate limit is the connection's, not a third party's.
 */
export const pausedFor = async (
  name: string,
  access: ProviderAccess,
  response: Response,
  rateLimited: boolean
): Promise<number | undefined> => {
  const seconds = await access.pauses?.(response, name, rateLimited);
  return seconds === undefined ? undefined : seconds * 1000;
};

/** Whether `url` is one to send the token to: HTTPS, on `hosts`, no credentials. */
const isProviderUrl = (url: string, hosts: readonly string[]): boolean => {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  return (
    target.protocol === "https:" &&
    hosts.includes(target.hostname) &&
    target.username === "" &&
    target.password === ""
  );
};

/**
 * A link a provider handed back, to keep as a cursor: only one on its own
 * hosts. Any other starts the source over rather than being stored.
 */
export const providerLink = (
  url: string | undefined,
  hosts: readonly string[]
): string | undefined => {
  if (url !== undefined && !isProviderUrl(url, hosts)) {
    throw new SourceError("The provider handed back a link to another host", {
      resync: true,
    });
  }
  return url;
};

/** What a provider is to connect's requests. */
interface ProviderSpec {
  name: string;
  hosts: readonly string[];
  headers?: Record<string, string>;
  resyncStatuses?: readonly number[];
  /**
   * How the provider's error answers read, as its connector tells them
   * (its `errors`, such as Google Workspace's `googleErrors`), so a read
   * takes an answer as the connector's own calls do: the code an answer's
   * JSON names, whether that answer is a rate limit (`isThrottled`), and
   * whether a 403 refuses the service itself, one not switched on for the
   * deployment's OAuth client in its Cloud project (`isServiceOff`), and
   * whether it refuses a service the company's own settings at the
   * provider switched off for Grasp (`isOrgBlocked`).
   */
  errors?: {
    code: (body: unknown) => string | undefined;
    isThrottled?: (status: number, code: string | undefined) => boolean;
    isServiceOff?: (status: number, code: string | undefined) => boolean;
    isOrgBlocked?: (status: number, code: string | undefined) => boolean;
  };
}

/**
 * The most of an error answer read to tell what it refuses: providers'
 * are a few hundred bytes, and a larger one is taken as not saying.
 */
const errorMaxBytes = 64 * 1024;

/**
 * An exchange with a provider, as far as its answer's last byte: one that
 * fails or takes too long fails the read as the provider not answering.
 */
export const answered = async <T>(
  name: string,
  exchange: () => Promise<T>
): Promise<T> => {
  try {
    return await exchange();
  } catch (error) {
    throw new SourceError(`${name} didn't answer: ${errorName(error)}`);
  }
};

/** A response's body, as the bytes it is. */
const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

/** A response's bytes, or undefined past `maxBytes`, of which no more is read. */
export const bytesOf = async (
  response: Response,
  maxBytes: number,
  timeoutMs: number
): Promise<Uint8Array | undefined> => {
  const body = bodyOf(response);
  return body === null
    ? new Uint8Array()
    : await readAtMost(body, maxBytes, timeoutMs);
};

/** An error answer's JSON, if it is JSON of at most `errorMaxBytes`. */
const errorJsonOf = async (response: Response): Promise<unknown> => {
  try {
    const bytes = await bytesOf(response, errorMaxBytes, requestTimeoutMs);
    return bytes === undefined
      ? undefined
      : JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Not JSON, or too slow: it says nothing of the service.
    return undefined;
  }
};

/**
 * What a provider's error answer fails a read with: a throttled answer (a
 * 429 or 503, or what the connector's `isThrottled` names a rate limit)
 * says how long to wait, and one that asks every caller to wait pauses
 * the connection (`pausedFor`); a 403 that refuses the service itself
 * says so (`isServiceOff`), as does one the company's own settings refuse
 * it with (`isOrgBlocked`). Also one part of a batch answer, with its own
 * status and body (Gmail's: google-events.ts), read by the same rule.
 */
export const errorFailureOf = async (
  { name, errors }: ProviderSpec,
  access: ProviderAccess,
  response: Response
): Promise<SourceError> => {
  const { status } = response;
  const code =
    errors === undefined ? undefined : errors.code(await errorJsonOf(response));
  const rateLimited = errors?.isThrottled?.(status, code) === true;
  // Told before throttling: a service not switched on that also asks to
  // wait keeps its hour between tries (event-polling.ts `failedWait`).
  const serviceOff =
    status === 403 && errors?.isServiceOff?.(status, code) === true;
  const orgBlocked =
    status === 403 &&
    !serviceOff &&
    errors?.isOrgBlocked?.(status, code) === true;
  const paused =
    (await pausedFor(name, access, response, rateLimited)) !== undefined;
  if (status === 429 || status === 503 || rateLimited || paused) {
    // The provider's own wait, if it names one: the pause holds every
    // caller back (the next read included) and, when it names none, a
    // source's own wait still grows with each failure (event-polling.ts
    // `failRead`).
    const seconds = retryAfterOf(response);
    return new SourceError(`${name} is throttling reads`, {
      ...(seconds === undefined ? {} : { retryAfterMs: seconds * 1000 }),
      status,
      throttled: true,
      serviceOff,
      orgBlocked,
    });
  }
  let message = `${name} answered ${status}`;
  if (serviceOff) {
    message = `The service isn't switched on for Grasp at ${name}`;
  } else if (orgBlocked) {
    message = `The company's settings at ${name} switched the service off for Grasp`;
  }
  return new SourceError(message, { status, serviceOff, orgBlocked });
};

/**
 * What a provider's answer fails a read with, if it isn't the content
 * asked for: a gone cursor (410, or a status of `resyncStatuses`) starts
 * the source over; any other error answer is read by `errorFailureOf`.
 */
const failureOf = async (
  spec: ProviderSpec,
  access: ProviderAccess,
  response: Response
): Promise<SourceError | undefined> => {
  const { status } = response;
  const { name, resyncStatuses = [] } = spec;
  if (status === 410 || resyncStatuses.includes(status)) {
    return new SourceError(`${name} no longer has the cursor`, {
      resync: true,
      status,
    });
  }
  return response.ok ? undefined : await errorFailureOf(spec, access, response);
};

/**
 * Sends one request to a provider with the connection's token: only to
 * its `hosts`, over HTTPS, never following a redirect (it would take the
 * token along), counted against the sync's budget. Its answer's bytes,
 * at most `maxBytes` (`answerMaxBytes` unless said), and content type, or
 * the read's failure (`failureOf`).
 */
const requestProvider = async (
  spec: ProviderSpec,
  access: ProviderAccess,
  url: string,
  post?: { body: string; contentType: string },
  maxBytes: number = answerMaxBytes
): Promise<{ bytes: Uint8Array; contentType: string }> => {
  const { name, hosts, headers = {} } = spec;
  if (!isProviderUrl(url, hosts)) {
    throw new SourceError(`${name} handed back a link to another host`, {
      resync: true,
    });
  }
  access.budget.spend();
  const signedIn =
    "credential" in access
      ? access.credential.headers
      : { authorization: `Bearer ${access.token}` };
  const init: RequestInit = {
    method: post === undefined ? "GET" : "POST",
    headers: {
      ...headers,
      ...(post === undefined ? {} : { "content-type": post.contentType }),
      ...signedIn,
    },
    ...(post === undefined ? {} : { body: post.body }),
    redirect: "manual",
    signal: AbortSignal.timeout(requestTimeoutMs),
  };
  const response = await answered(name, async () => await fetch(url, init));
  const failure = await failureOf(spec, access, response);
  if (failure !== undefined) {
    throw failure;
  }
  const bytes = await answered(
    name,
    async () => await bytesOf(response, maxBytes, requestTimeoutMs)
  );
  if (bytes === undefined) {
    throw new SourceError(`${name}'s answer is too large`, { tooLarge: true });
  }
  return {
    bytes,
    contentType: response.headers.get("content-type") ?? "",
  };
};

/** Parses a provider's JSON, never quoting it in an error. */
export const providerJson = (name: string, text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // Not the parser's message: it quotes the answer.
    throw new SourceError(`${name}'s answer isn't JSON`);
  }
};

/** Fetches JSON from a provider, as `requestProvider` sends it. */
export const readFromProvider =
  (spec: ProviderSpec) =>
  async (access: ProviderAccess, url: string): Promise<unknown> => {
    const { bytes } = await requestProvider(spec, access, url);
    return providerJson(spec.name, new TextDecoder().decode(bytes));
  };

/**
 * Fetches a file's bytes from a provider, as `requestProvider` sends it:
 * at most `maxBytes`, larger is refused.
 */
export const bytesFromProvider =
  (spec: ProviderSpec) =>
  async (
    access: ProviderAccess,
    url: string,
    maxBytes: number
  ): Promise<Uint8Array> => {
    const { bytes } = await requestProvider(
      spec,
      access,
      url,
      undefined,
      maxBytes
    );
    return bytes;
  };

/**
 * Posts `body` to a provider, as `requestProvider` sends it: its answer's
 * text and content type (a batch endpoint's multipart answer).
 */
export const postToProvider =
  (spec: ProviderSpec) =>
  async (
    access: ProviderAccess,
    url: string,
    body: string,
    contentType: string
  ): Promise<{ text: string; contentType: string }> => {
    const answer = await requestProvider(spec, access, url, {
      body,
      contentType,
    });
    return {
      text: new TextDecoder().decode(answer.bytes),
      contentType: answer.contentType,
    };
  };
