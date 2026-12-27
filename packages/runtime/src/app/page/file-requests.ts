import { appFilesPath, fileLimits } from "@grasp-os/shared/app-file-limits";

import { budgetWait } from "../client/client-retry.ts";
import { refusalIn, retryDelay, sleep } from "../client/client-shared.ts";
import { readState } from "./file-answers.ts";
import type { UploadState } from "./file-answers.ts";
import { following, stallWatch } from "./stall-watch.ts";

// How the file channel (file-channel.ts) sends its requests to its App's
// address, over the frame's own link (frame-link.ts): none waiting
// forever, and a lost one sent again unchanged, so the same upload under
// the same key.

/** How the channel reaches core: a path on the frame's own address, and the request. */
export type CoreFetch = (path: string, init: RequestInit) => Promise<Response>;

/** How one frame's file requests are sent. */
interface FileRequestsOptions {
  readonly fetch: CoreFetch;
  /**
   * How long one request of an upload (a chunk's, the longest, among
   * them) or a small answer may take before it counts as lost and is sent
   * again; `fileLimits.chunkSendMs` unless given.
   */
  readonly chunkMs?: number;
}

/** A request, with a JSON body to send when it has one. */
export type ChannelInit = RequestInit & { readonly json?: unknown };

/**
 * What stops a request: `cancel` at once, and its time limit. `true`
 * bounds the whole request by the limit; `"progress"` (a file's bytes,
 * however large) only the time with nothing arriving.
 */
export interface Bounds {
  readonly cancel?: AbortSignal | undefined;
  readonly bounded: true | "progress";
}

/** How often a lost request is sent again before the channel gives up. */
export const attempts = 5;

/** The longest the channel waits before it sends a lost request again. */
const retryCapMs = 8000;

/** The code of a failure, if it has one. */
export const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;

/** The details of a failure, if it has any. */
const detailsOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "details" in error
    ? error.details
    : undefined;

/** Whether a failure is a lost answer, worth sending again unchanged. */
export const isLost = (error: unknown): boolean => {
  const code = codeOf(error);
  return (
    code === undefined ||
    code === "internal.unexpected" ||
    code === "page.rate_limited" ||
    // Its body took core too long to read: sent again, or resumed.
    code === "request.timeout"
  );
};

/**
 * How long to wait after `error`, the `tried`th loss in a row, before
 * asking again: a refusal for the request budget waits for it.
 */
export const waitAfterLoss = (error: unknown, tried: number): number =>
  codeOf(error) === "page.rate_limited"
    ? budgetWait(detailsOf(error))
    : retryDelay(tried, retryCapMs);

/** A response's JSON body. */
export const bodyOf = async (response: Response): Promise<unknown> =>
  await response.json();

/** The path of `resource`'s files, under which every request goes. */
const base = (resource: string): string =>
  `${appFilesPath}/${encodeURIComponent(resource)}`;

/** The requests of one frame's file channel. */
export const fileRequests = ({
  fetch,
  chunkMs = fileLimits.chunkSendMs,
}: FileRequestsOptions) => {
  /** One request; core's refusal thrown with its code, a lost one without. */
  const send = async (path: string, init: ChannelInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    const { json, ...rest } = init;
    if (json !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(path, {
      ...rest,
      headers,
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    if (response.ok) {
      return response;
    }
    throw await refusalIn(response);
  };

  /**
   * One request, and `read` of its answer, as every request of the
   * channel is sent (`Bounds`). One that takes longer than `chunkMs` is
   * lost (no code), so it is sent again; bounded by progress, before its
   * headers, the same, and while its body is read, the read fails, so a
   * stalled transfer ends and frees what it held.
   */
  const attempt = async <Answer>(
    path: string,
    init: ChannelInit,
    read: (response: Response) => Promise<Answer>,
    { cancel, bounded }: Bounds
  ): Promise<Answer> => {
    const watch = bounded === "progress" ? stallWatch(chunkMs) : undefined;
    const limit = watch?.signal ?? AbortSignal.timeout(chunkMs);
    const signals = [cancel, limit].filter(
      (signal): signal is AbortSignal => signal !== undefined
    );
    try {
      const response = await send(path, {
        ...init,
        signal: AbortSignal.any(signals),
      });
      // Its headers came: progress, so the body's first piece gets a
      // whole stall's time of its own.
      watch?.touch();
      return await read(
        watch === undefined ? response : following(response, watch)
      );
    } catch (error) {
      watch?.stop();
      if (limit.aborted && cancel?.aborted !== true) {
        throw new Error("A request's answer took too long.", { cause: error });
      }
      throw error;
    }
  };

  /**
   * `attempt`, sent again while the answer is lost (a connection that
   * drops partway through the body too), up to `attempts` times: the same
   * request each time, so the same upload, under the same key. `cancel`
   * stops it, a wait between attempts too.
   */
  const sendAgain = async <Answer>(
    path: string,
    init: ChannelInit,
    read: (response: Response) => Promise<Answer>,
    bounds: Bounds
  ): Promise<Answer> => {
    for (let tried = 1; ; tried += 1) {
      let waitMs: number;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        return await attempt(path, init, read, bounds);
      } catch (error) {
        if (!isLost(error) || tried >= attempts) {
          throw error;
        }
        waitMs = waitAfterLoss(error, tried);
      }
      // oxlint-disable-next-line no-await-in-loop -- backing off between attempts
      await sleep(waitMs, bounds.cancel);
    }
  };

  /** An upload's state, as core answers `path`, each attempt bounded. */
  const stateAt = async (
    path: string,
    init: ChannelInit,
    cancel?: AbortSignal
  ): Promise<UploadState> =>
    await sendAgain(
      path,
      init,
      async (response) => readState(await bodyOf(response)),
      { cancel, bounded: true }
    );

  return { base, attempt, sendAgain, stateAt };
};

/** The requests of one frame's file channel. */
export type FileRequests = ReturnType<typeof fileRequests>;
