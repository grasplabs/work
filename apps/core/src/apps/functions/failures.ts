import { KnownError } from "@grasp-os/runtime/app";
import type { JsonValue } from "@grasp-os/runtime/app";
import { knownErrorDetailsOf } from "@grasp-os/runtime/host";
import type { ErrorCategory } from "@grasp-os/shared/error-categories";
import { internalErrors, isExpectedError } from "@grasp-os/shared/errors";
import {
  knownErrorDetailsMaxBytes,
  knownErrorMessageMaxLength,
  isKnownErrorCode,
} from "@grasp-os/shared/function-limits";
import {
  categoryOf,
  isPlatformCode,
  isRetryableCode,
  jsonOf,
  functionErrors,
} from "@grasp-os/shared/functions";
import type { AppErrorPayload } from "@grasp-os/shared/functions";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";

import { SandboxUnavailableError } from "../../sandbox/host-client.ts";
import { sandboxVerdictOf } from "../../sandbox/session.ts";
import {
  PackageFilesUnreadError,
  PackageTextsBusyError,
} from "../versions/server-packages.ts";
import type { OpenChannel } from "./channel.ts";
import type { Run } from "./invocation.ts";
import { bytesOf, entriesOf } from "./json-values.ts";

// What a failed call becomes (host.ts). This file alone holds which errors
// are the platform's own and which an App threw: App code can't pass one of
// its own off as the platform's, and a caller gets nothing it shouldn't.

/** The most of a draft's failure a preview is told (`draftFailure`). */
const draftFailureMaxLength = 2000;

/**
 * Errors the host made or got from its own subsystems (the store, the
 * App's roles, the channel's capabilities): the only expected errors a
 * caller gets as they are (`payloadOf`). An error with an expected code
 * that App code made, or one its getters threw while the host read what
 * it returned, is never among them.
 */
const hostErrors = new WeakSet<object>();

/** `error`, branded as the host's. */
export const hostError = <Failure extends Error>(error: Failure): Failure => {
  hostErrors.add(error);
  return error;
};

/** Brands an expected error the host raised to App code (the channel's). */
export const trust = (error: Error): void => {
  hostErrors.add(error);
};

/**
 * Runs `work`, host code that touches no App value, branding the expected
 * errors it throws as the host's.
 */
export const trusted = async <Answer>(
  work: () => Answer | Promise<Answer>
): Promise<Answer> => {
  try {
    return await work();
  } catch (error) {
    if (isExpectedError(error)) {
      hostErrors.add(error);
    }
    throw error;
  }
};

/**
 * Runs `work`, which reads a value App code made: whatever it throws (a
 * getter's error among them) becomes an unexpected failure, logged.
 */
export const fromApp = <Answer>(work: () => Answer): Answer => {
  try {
    return work();
  } catch (error) {
    log.error("function.app_value_threw", errorFields(error));
    throw Object.assign(new Error("Unexpected failure"), { unexpected: true });
  }
};

/** Domain failures App code threw, as the host rebuilt them: code and details. */
const domainFailures = new WeakMap<
  object,
  { readonly code: string; readonly details: Json | undefined }
>();

/**
 * `error` as a run of App code may end with it: a failure the host
 * decided (its own branded errors, a rebuilt domain failure, an
 * unexpected one), or anything else, which nothing decided and so is
 * unexpected. What a run throws passes through this before any host code
 * that brands errors can see it.
 */
export const sealed = (error: unknown): unknown => {
  if (
    typeof error === "object" &&
    error !== null &&
    (hostErrors.has(error) ||
      domainFailures.has(error) ||
      Object.hasOwn(error, "unexpected"))
  ) {
    return error;
  }
  log.error("function.unsealed_failure", errorFields(error));
  return Object.assign(new Error("Unexpected failure"), { unexpected: true });
};

/** The SDK's own refusals of a query or write App code built wrongly. */
const sdkDefinitionCodes: ReadonlySet<unknown> = new Set([
  "query.unknown_table",
  "query.unknown_index",
  "query.invalid_range",
  "query.invalid_filter",
  "query.invalid_terminal",
]);

/** A property of something App code threw, read without trusting it. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/**
 * The message App code sees for a function it called that failed
 * unexpectedly (`forCaller`): what a draft's code that caught it and
 * threw it on says, never why it failed.
 */
const callerSeesUnexpected = internalErrors.create(
  "internal.unexpected"
).message;

/** Told what App code threw, and the error the host fails with for it. */
type Teller = (
  thrown: { name: unknown; message: unknown; details: unknown },
  failed: object
) => void;

/**
 * What a draft's code threw, as the preview is told it: the name and
 * message that crossed from the sandbox, an error rebuilt there whose
 * message a non-error thrown, or one past the sandbox's size, may have
 * lost. Undefined for a message that isn't text.
 */
const saidOf = (name: unknown, message: unknown): string | undefined => {
  if (typeof message !== "string") {
    return undefined;
  }
  const named = typeof name === "string" ? name : "";
  return named === "" || message === ""
    ? named || message
    : `${named}: ${message}`;
};

/**
 * What each nested function's unexpected failure said, by the error it
 * failed with, as the host holds it: `forCaller` gives App code a token
 * for it (`Told.nested`), so the one App code throws on is told, never
 * another it handled.
 */
const nestedSaid = new WeakMap<object, string>();

/** The token a nested failure App code threw on carries (`forCaller`). */
const tokenOf = (details: unknown): string | undefined => {
  const token: unknown =
    typeof details === "object" && details !== null
      ? Reflect.get(details, "failure")
      : undefined;
  return typeof token === "string" ? token : undefined;
};

/**
 * Keeps what a draft's code threw for its App's preview (`draftFailure`),
 * told once the call has failed with it (`hostFunctionCall`): an attempt a
 * stale read discards, or a call that answers after all, tells nothing.
 * A nested function's failure is kept by the error it failed with, and
 * told only when the function the caller named throws on that very error
 * (its token, `Told.nested`): the platform's generic text alone, or a
 * failure it handled, says nothing of why the call failed.
 */
export const tellerOf = (run: Run): Teller | undefined => {
  if (run.invocation.draftFailure === undefined) {
    return undefined;
  }
  return ({ name, message, details }, failed) => {
    const said = saidOf(name, message);
    if (said === undefined) {
      return;
    }
    const token = tokenOf(details);
    // The platform's generic text alone: what the nested failure App
    // code threw on said, if its token names one.
    const generic = message === callerSeesUnexpected;
    const nested = token === undefined ? undefined : run.told.nested.get(token);
    const told = generic ? nested : said;
    if (told === undefined) {
      return;
    }
    if (run.depth > 0) {
      nestedSaid.set(failed, told);
      return;
    }
    run.told.failure = told.slice(0, draftFailureMaxLength);
  };
};

/**
 * What App code's failure `thrown` becomes, decided by the host (host.ts's
 * threat model): a domain failure the host rebuilt from a valid `KnownError`, an
 * expected error `open`'s channel raised, `contract.invalid_query` for
 * the SDK's own refusals, or `internal.unexpected`.
 */
export const failureOf = (
  thrown: unknown,
  open: OpenChannel,
  requestId: string,
  path: string,
  tell?: Teller
): Error => {
  // Every read of what App code threw may run its getters: what they
  // throw is an unexpected failure, never taken for the host's.
  let failure: {
    code: unknown;
    message: unknown;
    name: unknown;
    details: unknown;
  };
  try {
    failure = {
      code: field(thrown, "code"),
      message: field(thrown, "message"),
      name: field(thrown, "name"),
      details: field(thrown, "details"),
    };
  } catch (error) {
    log.error("function.failure_threw", {
      requestId,
      path,
      ...errorFields(error),
    });
    return Object.assign(new Error("Unexpected failure"), { unexpected: true });
  }
  const { code, message, name } = failure;
  if (
    name === "KnownError" &&
    isKnownErrorCode(code) &&
    !isPlatformCode(code)
  ) {
    const details = fromApp(() =>
      failure.details === undefined
        ? undefined
        : knownErrorDetailsOf(failure.details)
    );
    if (
      typeof message !== "string" ||
      message.length === 0 ||
      message.length > knownErrorMessageMaxLength ||
      (failure.details !== undefined && details === undefined)
    ) {
      return hostError(
        functionErrors.create("contract.invalid_error", {
          maxMessageLength: knownErrorMessageMaxLength,
          maxDetailsBytes: knownErrorDetailsMaxBytes,
        })
      );
    }
    const domain = new Error(message);
    domainFailures.set(domain, { code, details });
    return domain;
  }
  if (typeof code === "string" && isPlatformCode(code)) {
    const raised = open.raised(code);
    if (raised !== undefined) {
      const failed = hostError(raised);
      if (code === "internal.unexpected") {
        // A nested call's unexpected failure, thrown on: why it failed is
        // the nested call's (`tellerOf`).
        tell?.(failure, failed);
      }
      return failed;
    }
  }
  if (sdkDefinitionCodes.has(code)) {
    return hostError(functionErrors.create("contract.invalid_query"));
  }
  log.error("function.failed", {
    requestId,
    path,
    code: typeof code === "string" ? code : undefined,
  });
  const failed = Object.assign(new Error("Unexpected failure"), {
    unexpected: true,
  });
  tell?.(failure, failed);
  return failed;
};

/** The error each verdict of the sandbox's becomes for a function's caller. */
const sandboxCodes = {
  cpu: "function.cpu_exceeded",
  memory: "function.memory_exceeded",
  deadline: "function.deadline_exceeded",
  refused: "function.sandbox_refused",
  busy: "function.sandbox_busy",
  call_limit: "function.call_limit",
  ended: "function.ended",
} as const;

const isSandboxVerdict = (
  verdict: string | undefined
): verdict is keyof typeof sandboxCodes =>
  verdict !== undefined && Object.hasOwn(sandboxCodes, verdict);

/**
 * What a function the on-prem sandbox ended fails with, or undefined for
 * any other failure: the App's (CPU time, memory, deadline, what its code
 * sent) or the platform's, to try again (its share of the sandbox in use,
 * the sandbox down), or its release's package files not read before
 * the call (apps/versions/server-packages.ts `PackageFilesUnreadError`). A
 * crash stays `internal.unexpected`. Only what core made: never a property App
 * code may set on an error it throws.
 */
export const sandboxFailureOf = (
  thrown: unknown,
  { requestId, path, depth }: { requestId: string; path: string; depth: number }
): Error | undefined => {
  if (thrown instanceof PackageTextsBusyError) {
    // Others' package files took this isolate's room for reading them
    // past the call's own time: nothing of it ran, to try again.
    log.warn("function.packages_busy", { requestId, path, depth });
    return hostError(functionErrors.create("function.sandbox_busy"));
  }
  if (thrown instanceof SandboxUnavailableError) {
    log.error("function.sandbox_unavailable", {
      requestId,
      path,
      depth,
      ...errorFields(thrown),
    });
    // Only a call that surely never started ran nothing, to try again; one
    // that may have started is an unknown outcome, never to repeat blindly.
    return hostError(
      functionErrors.create(
        thrown.started
          ? "function.sandbox_lost"
          : "function.sandbox_unavailable"
      )
    );
  }
  if (thrown instanceof PackageFilesUnreadError) {
    // Its release's package files, read by core before the call: the
    // App's code never ran.
    log.error("function.packages_unread", {
      requestId,
      path,
      depth,
      ...errorFields(thrown.failure),
    });
    return hostError(thrown.failure);
  }
  const verdict = sandboxVerdictOf(thrown);
  if (!isSandboxVerdict(verdict)) {
    return undefined;
  }
  // Every function of the call running in the process logs its own: the
  // deepest of them was running when it was ended, its callers waiting.
  log.warn("function.sandbox_ended", { requestId, path, depth, verdict });
  return hostError(functionErrors.create(sandboxCodes[verdict]));
};

/** The details of an expected error a caller may get: JSON, bounded, the host's only. */
const safeDetails = (details: unknown): Json | undefined => {
  const json = jsonOf(details);
  if (!isRecord(json)) {
    return undefined;
  }
  // The generations a read depended on are the host's own.
  const rest = entriesOf(json, (key) => key !== "generations");
  return bytesOf(rest) <= knownErrorDetailsMaxBytes ? rest : undefined;
};

/**
 * What `error` is, as its caller is told (`payloadOf`): the App's own
 * failure (`domain`), the category of an error the host raised, or an
 * unexpected one (`operational`).
 */
export const categoryOfFailure = (error: unknown): ErrorCategory => {
  if (error instanceof Error && domainFailures.has(error)) {
    return "domain";
  }
  return isExpectedError(error) &&
    hostErrors.has(error) &&
    error.code !== "internal.unexpected"
    ? categoryOf(error.code)
    : "operational";
};

/** What a caller gets of `error`, in request `requestId`. */
export const payloadOf = (
  error: unknown,
  requestId: string,
  path: string
): AppErrorPayload => {
  const domain = error instanceof Error ? domainFailures.get(error) : undefined;
  if (error instanceof Error && domain !== undefined) {
    const { code, details } = domain;
    return {
      code,
      message: error.message,
      category: "domain",
      retryable: false,
      requestId,
      ...(details === undefined ? {} : { details }),
    };
  }
  // Only an expected error the host made or got from its own subsystems
  // counts: one with a platform code from anywhere else is unexpected.
  // The opaque failure a channel raised carries its request ID in its
  // details; the payload has it at the top, as for any other.
  if (
    isExpectedError(error) &&
    hostErrors.has(error) &&
    error.code !== "internal.unexpected"
  ) {
    const details = safeDetails(error.details);
    return {
      code: error.code,
      message: error.message,
      category: categoryOfFailure(error),
      retryable: isRetryableCode(error.code),
      requestId,
      ...(details === undefined ? {} : { details }),
    };
  }
  if (error instanceof Error && !Object.hasOwn(error, "unexpected")) {
    log.error("function.failed", { requestId, path, ...errorFields(error) });
  }
  return {
    code: "internal.unexpected",
    message: internalErrors.create("internal.unexpected").message,
    category: "operational",
    retryable: false,
    requestId,
  };
};

/**
 * What a failure becomes for App code that called the failing function:
 * a domain failure the `KnownError` it was (App code may handle it or throw
 * it on), an expected platform error as it is, anything else
 * `internal.unexpected`, its cause logged already.
 */
export const forCaller = (error: unknown, run: Run): Error => {
  const { requestId } = run.invocation;
  const domain = error instanceof Error ? domainFailures.get(error) : undefined;
  if (error instanceof Error && domain !== undefined) {
    // A fresh `KnownError` each time, of the SDK's own class (what App code
    // catches with `instanceof` when it runs in this isolate; across one,
    // the SDK's runner rebuilds it): nothing the host keeps, so nothing
    // App code does to it reaches a caller.
    // SAFETY: details a domain failure carries are JSON, as
    // `knownErrorDetailsOf` copied them.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const details = structuredClone(domain.details) as JsonValue | undefined;
    return new KnownError(domain.code, error.message, details);
  }
  // What a draft's nested function threw, kept by a token App code is
  // handed with it: told only if it throws on this very failure. Read
  // before a host error passes on as it is: a nested function that threw
  // on one failure it caught fails with its channel's copy of the last
  // one it was raised, whose token names that other failure.
  const said =
    typeof error === "object" && error !== null
      ? nestedSaid.get(error)
      : undefined;
  if (said === undefined && isExpectedError(error) && hostErrors.has(error)) {
    return error;
  }
  const token = said === undefined ? undefined : crypto.randomUUID();
  if (said !== undefined && token !== undefined) {
    run.told.nested.set(token, said);
  }
  const opaque = internalErrors.create(
    "internal.unexpected",
    token === undefined ? { requestId } : { requestId, failure: token }
  );
  opaque.stack = undefined;
  return opaque;
};
