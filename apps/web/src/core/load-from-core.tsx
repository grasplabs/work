import {
  errorCodeOf,
  requestIdOf,
  withReference,
} from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { failureText } from "../errors/error-words.ts";
import { readWithin } from "./core-connection.ts";
import type { CoreConnection } from "./core-connection.ts";
import { CoreTimeoutError, deadline, isConnectionFailure } from "./core.ts";
import type { Session } from "./core.ts";

/** What a page read from core: its data, or why there is none. */
export type Loaded<T> =
  /**
   * Core out of reach; `slow`, a read went out and no answer came in time
   * (`CoreTimeoutError.asked`). Read again by itself either way.
   */
  | { state: "offline"; slow?: true }
  /** Core doesn't have it; `requestId` is the reference to quote, if any. */
  | { state: "missing"; requestId?: string }
  | { state: "refused"; message: string }
  | { state: "ready"; data: T };

/**
 * What a page can name that core may not have (any more): an App, a
 * workflow, a decision, a page, a chat, an agent, a teammate. Not
 * `request.not_found`, an endpoint this core doesn't know (an older one),
 * nor what a page reads along the way, such as a member: those stay
 * refusals, with their reference.
 */
const notFoundCodes = new Set([
  "app.not_found",
  "workflow.resource_unavailable",
  "brain.work_not_found",
  "decision.not_found",
  "page.not_found",
  "agent.chat_not_found",
  "agent.not_found",
  "teammate.not_found",
]);

// Read off the error itself: a family's codes are only known to
// `isExpectedError` once its module has loaded, and the page loads few.
const isNotFound = (error: unknown): boolean =>
  notFoundCodes.has(errorCodeOf(error) ?? "");

/**
 * What a page that couldn't get its data from core shows, by why: the
 * connection dropped under it (twice, for a read), as much as one that
 * never came, is core out of reach, and the socket's own words are no
 * reason to show, and so is a read that went out and wasn't answered in
 * time, said as core being slow; a thing core doesn't have is missing; any
 * other refusal carries core's reason.
 */
export const notLoaded = (
  error: unknown
): Exclude<Loaded<never>, { state: "ready" }> => {
  if (error instanceof CoreTimeoutError && error.asked) {
    return { state: "offline", slow: true };
  }
  if (error instanceof CoreTimeoutError || isConnectionFailure(error)) {
    return { state: "offline" };
  }
  if (isNotFound(error)) {
    const requestId = requestIdOf(error);
    return requestId === undefined
      ? { state: "missing" }
      : { state: "missing", requestId };
  }
  return { state: "refused", message: failureText(error) };
};

/** Every read `loadFromCore` started, as it handed it on. */
const reads = new WeakSet<Promise<unknown>>();

/** Those of them that came back without their data. */
const failed = new WeakSet<Promise<unknown>>();

/**
 * Reads a page's data with `read`, on the signed-in person's session over
 * the tab's connection, within a few seconds (`readWithin`): one that
 * loses its connection on the way is read again on the next; a read that
 * hangs, waits that long for a connection, or loses the next one too,
 * counts as core being out of reach, a read of something core doesn't have (renamed or removed) as
 * missing, and any other refusal carries core's reason. Given `left`, the
 * page's signal that it was left, a read still waiting for a connection
 * then is never sent. `read` gets the read's signal too, which ends with
 * its deadline or `left`, to end a request of its own (a `fetch`). One
 * that didn't load is marked so (`hasNotLoaded`). A read core itself waits on
 * another server for may take longer: as long as `within`.
 */
// Not async: an async wrapper would hand back a promise of its own, and a
// read that didn't load marks the very one a loader hands on.
// oxlint-disable-next-line typescript/promise-function-async -- see above
export const loadFromCore = <T,>(
  core: Pick<CoreConnection, "withSession">,
  read: (session: Session, signal: AbortSignal) => Promise<T>,
  left?: AbortSignal,
  within?: number
): Promise<Loaded<T>> => {
  const ends = deadline(within);
  const signal = left === undefined ? ends : AbortSignal.any([ends, left]);
  const { promise, resolve } = Promise.withResolvers<Loaded<T>>();
  reads.add(promise);
  void (async () => {
    try {
      const data = await readWithin(
        core,
        async (session) => await read(session, signal),
        signal
      );
      resolve({ state: "ready", data });
    } catch (error) {
      failed.add(promise);
      resolve(notLoaded(error));
    }
  })();
  return promise;
};

/** The states of a read that came back without its data. */
const notLoadedStates = new Set<string>(["offline", "missing", "refused"]);

/**
 * Whether what a route's loader returned holds a read that didn't load:
 * a `Loaded` without its data, or one handed on unawaited that came back
 * so, in it or a field or two down. A preload holding one isn't kept for
 * the click (navigation.ts). A read's data is never looked into. A promise
 * other than the one `loadFromCore` handed on (a helper's `async` around
 * it) can't be told while it waits, so it counts as not loaded: the click
 * reads it again rather than show a failure kept from the pointer.
 */
export const hasNotLoaded = (value: unknown, depth = 0): boolean => {
  if (value instanceof Promise) {
    return !reads.has(value) || failed.has(value);
  }
  if (typeof value !== "object" || value === null || depth > 2) {
    return false;
  }
  if ("state" in value && typeof value.state === "string") {
    return notLoadedStates.has(value.state);
  }
  return Object.values(value).some((each) => hasNotLoaded(each, depth + 1));
};

/**
 * What `read` reads, or null when core refuses it or can't be reached: a
 * read that may fail on its own without failing the page it is part of.
 */
export const orNull = async <T,>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch {
    return null;
  }
};

/**
 * What `read` answers, or null where core refuses it to the reader's role
 * (`role.forbidden`): a read a page sends without knowing whether the
 * reader may have it. Called inside the session's call, so the refusal
 * never reaches the connection, which would take it for the person's role
 * changed under the page and ask core who they are again.
 */
export const nullIfRefused = async <T,>(
  read: Promise<T>
): Promise<T | null> => {
  try {
    return await read;
  } catch (error) {
    if (roleErrors.codeOf(error) === "role.forbidden") {
      return null;
    }
    throw error;
  }
};

const unreachable = msg`Grasp can't be reached right now. Try again in a moment.`;
const slow = msg`Grasp is taking longer than usual. Try again in a moment.`;
const missing = msg`Not found. It may have been renamed or removed.`;

/** Why a read from core has no data, in words; nothing once it has. */
export const notLoadedText = (
  page: Loaded<unknown>,
  i18n: I18n
): string | undefined => {
  if (page.state === "offline") {
    return i18n._(page.slow === true ? slow : unreachable);
  }
  if (page.state === "missing") {
    // In a section of a page, with its reference: what the page named was
    // found, but not something it read along the way.
    return withReference(i18n._(missing), page.requestId);
  }
  return page.state === "refused" ? page.message : undefined;
};

/** Why a page has no data to show; nothing once it has. */
export const NotLoaded = ({ page }: { page: Loaded<unknown> }) => {
  const { i18n } = useLingui();
  return <ErrorText>{notLoadedText(page, i18n)}</ErrorText>;
};

/** What `page` answers, once it has: nothing before, or with no read. */
export const useAnswered = <T,>(
  page: Promise<T> | undefined
): T | undefined => {
  const [answered, setAnswered] = useState<{ page: Promise<T>; value: T }>();
  useEffect(() => {
    if (page === undefined) {
      return () => {
        // Nothing read.
      };
    }
    let current = true;
    void (async () => {
      const value = await page;
      if (current) {
        setAnswered({ page, value });
      }
    })();
    return () => {
      current = false;
    };
  }, [page]);
  return answered !== undefined && answered.page === page
    ? answered.value
    : undefined;
};

/**
 * What `read` last found: what it found before stays while a newer read is
 * on its way, or fails, so a refresh never empties the page.
 */
export const useLastData = <T,>(read: Promise<Loaded<T>>): T | undefined => {
  const page = useAnswered(read);
  const [last, setLast] = useState<{ data: T }>();
  if (page?.state === "ready" && page.data !== last?.data) {
    setLast({ data: page.data });
  }
  return last?.data;
};

/**
 * What a page read, as the object it was while a later read says the same:
 * a page is read again after every change made on it or beside it, and what
 * is drawn from a large read that came back alike is then not drawn again.
 * For what is only shown: a hook that holds something until the page is read
 * again tells the new read by its identity, so it takes the read as it came.
 * Plain JSON only: equality compares `JSON.stringify`, so values that
 * serialize alike (such as different `Map` or `Set` instances) compare equal.
 */
export const useSameRead = <T,>(read: T): T => {
  const [kept, setKept] = useState(read);
  const same = read === kept || JSON.stringify(read) === JSON.stringify(kept);
  if (!same) {
    setKept(read);
  }
  return same ? kept : read;
};
