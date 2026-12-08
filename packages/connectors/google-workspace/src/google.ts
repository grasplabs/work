import { ToolError, v } from "@grasp-os/sdk/connector";

// Google's APIs, as this connector's tools reach them: gmail.googleapis.com
// (Gmail), www.googleapis.com (Calendar, Drive) and sheets.googleapis.com
// (Sheets), through connect's egress, which adds the token and lets through
// only the called tool's routes (threat model R9, Q11).
//
// Addressing. Gmail and Calendar name their resource in the path, by
// address: `/gmail/v1/users/{userId}/...`, `/calendar/v3/calendars/
// {calendarId}/...`, never Google's aliases `me` and `primary`, so the
// egress binds every request to the mailbox or calendar a call's
// capability names. Drive has no path of its own per drive: it takes a
// shared drive in the query (`corpora=drive&driveId=...`) and addresses a
// file by its ID alone, so drive.ts holds each call to its drive itself.
// Sheets, the same: a spreadsheet is a Drive file, addressed by its ID
// alone, so sheets.ts reads its Drive metadata first and goes no further
// unless it is in the bound drive.
//
// Batch endpoints are never declared, and the egress strips method
// override headers, which Google honours on a POST. None of the endpoints
// used echoes request headers into its answer (the token would reach this
// code if one did).

export const gmailHost = "gmail.googleapis.com";
export const apisHost = "www.googleapis.com";
export const sheetsHost = "sheets.googleapis.com";

/** Where Google's OpenID userinfo endpoint is (its discovery document). */
export const userinfoHost = "openidconnect.googleapis.com";

/**
 * An address as `v.string().email()` holds one: an RFC 5321 mailbox,
 * ASCII and unquoted. A path argument's one format is `segment`, so the
 * handler holds it to this too.
 */
const address = v.string().email();

/**
 * Refuses `value` of the argument `name` unless it names a mailbox or a
 * calendar by its address (`address`), never by Google's alias for the
 * token's own (`me`, `primary`), so a call's capability binds every
 * request to the address it names, and a mailbox's address is all its
 * message's `From` header says.
 */
export const checkAddressed = (name: string, value: string): void => {
  if (address["~standard"].validate(value).issues !== undefined) {
    throw new ToolError(
      `Invalid input: ${name} is an address, never one of Google's aliases`,
      { code: "invalid" }
    );
  }
};

/** A Google OAuth scope, by its name: `drive.readonly`. */
export const googleScope = (name: string): string =>
  `https://www.googleapis.com/auth/${name}`;

/** Where a list goes on: Google's page token, or null on its last page. */
export const nextOf = (token: string | undefined): string | null =>
  token === undefined || token === "" ? null : token;

/**
 * The reasons a refused download is known to pass, or to be no refusal of
 * the one file or message at all
 * (https://developers.google.com/workspace/drive/api/guides/handle-errors,
 * https://developers.google.com/workspace/gmail/api/guides/handle-errors):
 * Drive's download quota of a file (`downloadQuotaExceeded`), a use limit
 * reached (`quotaExceeded`, which errors.ts leaves a refusal, as it may
 * last hours, but which passes and is no refusal of the item), a token
 * Google no longer takes (a 401's `authError`, or the newer APIs'
 * `UNAUTHENTICATED`) and one without the scope (`insufficientPermissions`,
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT`), which hold for every item alike.
 * Rate limits come as `throttled` already (`googleErrors.isThrottled`).
 */
const passingRefusals: ReadonlySet<string> = new Set([
  "downloadquotaexceeded",
  "quotaexceeded",
  "autherror",
  "unauthenticated",
  "insufficientpermissions",
  "access_token_scope_insufficient",
]);

/**
 * Whether `error` refuses one item's content for a reason not known to
 * pass (`passingRefusals`): a sync's content read gives that item none and
 * goes on, as a refusal of one item would otherwise fail every read that
 * asks for it, and the items asked with it. Such an item has no content
 * until its version moves. A refusal that names no reason can't be told
 * from a token refused, and isn't one. Reasons are compared in lower
 * case: Google writes the same reason in more than one case across its
 * APIs and versions.
 */
export const isLastingRefusal = (error: unknown): boolean =>
  error instanceof ToolError &&
  error.details?.code === "access_denied" &&
  error.reason !== undefined &&
  !passingRefusals.has(error.reason.toLowerCase());

/**
 * A value connect's egress sends as one segment of a path: no `/`, `\`,
 * `?`, `#`, `%`, `;` or `:`, no control character, not `.`, `..` or a
 * batch endpoint's name (`batch`), which the egress refuses.
 */
const PathSegment = v.string().min(1).segment();

/**
 * Whether `id` can be sent on its own path (`PathSegment`): one that
 * can't is never asked for. Refused at the egress, it would fail the
 * whole read it is in, every time it is asked for.
 */
export const isPathSegment = (id: string): boolean => {
  const checked = PathSegment["~standard"].validate(id);
  return !(checked instanceof Promise) && checked.issues === undefined;
};
