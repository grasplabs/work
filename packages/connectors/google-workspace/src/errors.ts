// Connect's own Worker imports this module, so it may import types only:
// nothing of the SDK or the runtime at run time. `vp run
// check:runtime-boundary` refuses the SDK it reaches at run time, which
// connect lists only as a devDependency.
import type { VendorErrors } from "@grasp-os/sdk/connector";

// How Google's error answers read, alone: nothing here is imported at run
// time, so connect's own Gmail and Drive pollers (connect's
// google-events.ts) read Google's refusals by this same rule without
// loading anything of the SDK, which connect never does.

/**
 * The reasons Google gives a 403 that is a rate limit (Calendar and Drive
 * answer 403 as often as 429): the request was refused before anything
 * was done.
 */
const rateLimitReasons: ReadonlySet<string> = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
]);

/**
 * The reasons Google refuses a whole API to the OAuth client's Cloud
 * project, one not switched on there: Gmail, Calendar and Drive name it
 * `accessNotConfigured` in their `errors`, and the newer APIs only
 * `SERVICE_DISABLED`, in the `ErrorInfo` of their `details`. No
 * connection fixes it, so nobody is asked to connect again for it. A
 * token that lacks a scope is `insufficientPermissions` (or
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT`), and stays a refusal of its access.
 */
const serviceOffReasons: ReadonlySet<string> = new Set([
  "accessNotConfigured",
  "SERVICE_DISABLED",
]);

/**
 * The reasons Google refuses a service because the customer's Workspace
 * admins switched it off for apps like Grasp: Drive and Gmail name it
 * `domainPolicy` ("The domain administrators have disabled Drive apps",
 * "… Gmail apps").
 * Only whoever manages Google Workspace at the company switches it on: no
 * connection fixes it, and it is not Grasp's own switch
 * (`serviceOffReasons`).
 */
const orgBlockedReasons: ReadonlySet<string> = new Set(["domainPolicy"]);

/** The `@type` of Google's `ErrorInfo` detail. */
const errorInfoType = "type.googleapis.com/google.rpc.ErrorInfo";

/** A property of an object, if `value` is one. */
const propertyOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The reason of the first `ErrorInfo` among an error's `details`. */
const errorInfoReason = (details: unknown): unknown =>
  Array.isArray(details)
    ? propertyOf(
        details.find((each) => propertyOf(each, "@type") === errorInfoType),
        "reason"
      )
    : undefined;

/**
 * How Google's error answers read: `{ error: { status, errors: [{ reason }],
 * details: [{ "@type": "...ErrorInfo", reason }] } }`. Its reason
 * (`notFound`, `rateLimitExceeded`), or else its `ErrorInfo`'s, which the
 * newer APIs (Sheets, Cloud Identity) give alone (`SERVICE_DISABLED`), or
 * else its status (`NOT_FOUND`), is passed on, never its message. 409 (a
 * duplicate), 412 (a precondition) and 413 refuse a request as not valid,
 * besides 400.
 */
export const googleErrors = {
  code: (body) => {
    const error = propertyOf(body, "error");
    const errors = propertyOf(error, "errors");
    const reason = Array.isArray(errors)
      ? propertyOf(errors[0], "reason")
      : undefined;
    if (typeof reason === "string") {
      return reason;
    }
    const info = errorInfoReason(propertyOf(error, "details"));
    if (typeof info === "string") {
      return info;
    }
    const status = propertyOf(error, "status");
    return typeof status === "string" ? status : undefined;
  },
  isThrottled: (status, code) =>
    status === 403 && code !== undefined && rateLimitReasons.has(code),
  isServiceOff: (status, code) =>
    status === 403 && code !== undefined && serviceOffReasons.has(code),
  isOrgBlocked: (status, code) =>
    status === 403 && code !== undefined && orgBlockedReasons.has(code),
  invalid: [400, 409, 412, 413],
} satisfies VendorErrors;
