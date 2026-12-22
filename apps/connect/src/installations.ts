import type { McpManifest } from "@grasp-os/runtime/connector";
import type {
  InstalledAccount,
  InstalledAccounts,
} from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import { isRecord } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";

// Installing Grasp's app at a vendor, as connecting leads to it. Some
// vendors' apps reach only what an owner there installed them on, and
// signing in doesn't install them: a built-in whose app is such names
// where the vendor counts the installations the person can reach
// (`mcp.installations`, runtime's manifest.ts). Right after they signed in
// with Grasp's app, connect asks that count with their new token; where
// it is none and the deployment names the app's install page (the store's
// `install`, providers.ts), the person goes there, and back through the
// OAuth relay to core's callback, where the count is asked again. Only
// that count says whether the app is installed: nothing the vendor puts
// in the address coming back (an installation's ID) is read, as anyone
// can type one. The token goes only to the URL the release pins, on its
// sign-in's issuer's host or a name under it, as a GET that follows no
// redirect; nothing of the answer is kept or logged but the count. A
// connection's page asks the same URL, with the connection's token, which
// accounts the app is installed on, where the built-in says how its answer
// lists them (`accounts`): only their names, kinds, reach and whether each
// is suspended are read, the names as plain text of bounded length, and
// nothing of it is kept.

/** How long a count may take: past it, connecting goes on without one. */
export const installationsDeadlineMs = 5000;

/** The most of an answer read for its count: a page of installations. */
const maxAnswerBytes = 1024 * 1024;

/** The value at `pointer` (RFC 6901, names alone) in `value`, if any. */
const valueAt = (value: unknown, pointer: string): unknown => {
  let at = value;
  for (const name of pointer.split("/").slice(1)) {
    if (!isRecord(at) || !Object.hasOwn(at, name)) {
      return undefined;
    }
    at = at[name];
  }
  return at;
};

/**
 * How a count is timed: its clock, and how long it may take in all, the
 * answer's headers and body together. Tests pass their own.
 */
export interface CountTiming {
  now: () => number;
  ms: number;
}

const realTiming: CountTiming = {
  now: () => Date.now(),
  ms: installationsDeadlineMs,
};

type InstallationsCheck = NonNullable<McpManifest["installations"]>;

/** How a vendor's answer lists the accounts Grasp's app is installed on. */
type InstalledAccountsCheck = NonNullable<InstallationsCheck["accounts"]>;

/**
 * The vendor's answer at `check.url` to the person whose `accessToken` it
 * is, parsed: one GET that follows no redirect, within `timing.ms` for
 * headers and body together, read up to `maxAnswerBytes`. None for
 * anything else, logged by its status alone: nothing of the answer is.
 */
const answerOf = async (
  check: InstallationsCheck,
  accessToken: string,
  connector: string,
  timing: CountTiming
): Promise<{ answer: unknown } | undefined> => {
  const endsAt = timing.now() + timing.ms;
  try {
    const response = await fetch(check.url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
        // Some vendors' APIs refuse a request that names no client.
        "user-agent": "Grasp",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(timing.ms),
    });
    const body: ReadableStream<Uint8Array> | null = response.body;
    // What is left of the one deadline, for the body.
    const left = endsAt - timing.now();
    if (response.status !== 200 || body === null || left <= 0) {
      await body?.cancel();
      log.warn("installations.unread", { connector, status: response.status });
      return undefined;
    }
    const bytes = await readAtMost(body, maxAnswerBytes, left);
    if (bytes === undefined) {
      log.warn("installations.unread", { connector, status: 200 });
      return undefined;
    }
    return { answer: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    log.warn("installations.unread", { connector });
    return undefined;
  }
};

/**
 * The whole number of zero or more at `pointer` in `answer`, if one is
 * there that a number holds exactly (`Number.isSafeInteger`): a count
 * past that (`1e308`) is none, as a count of nothing.
 */
const countIn = (answer: unknown, pointer: string): number | undefined => {
  const count = valueAt(answer, pointer);
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? count
    : undefined;
};

/**
 * Whether Grasp's app is installed anywhere the person whose `accessToken`
 * it is can reach, as `check` counts it: `true` above zero, `false` at
 * zero; unknown for anything else (another status, no whole number of
 * zero or more there, an answer too long, no answer within `timing.ms`,
 * headers and body together), so connecting never waits on it.
 */
export const isInstalled = async (
  check: InstallationsCheck,
  accessToken: string,
  connector: string,
  timing: CountTiming = realTiming
): Promise<boolean | undefined> => {
  const read = await answerOf(check, accessToken, connector, timing);
  const count =
    read === undefined ? undefined : countIn(read.answer, check.count);
  if (read !== undefined && count === undefined) {
    log.warn("installations.unread", { connector, status: 200 });
  }
  return count === undefined ? undefined : count > 0;
};

/** The most installed accounts a page shows: those after are "more". */
export const maxInstalledAccounts = 100;

/** The longest name of an installed account shown: a longer one isn't. */
export const maxAccountNameLength = 256;

/**
 * Characters no account's name shown holds: controls, invisible format
 * characters (a right-to-left override among them), and line and
 * paragraph separators. A name with any isn't shown.
 */
const unshownCharacters = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * `value` as an account's name is shown: text of 1 to
 * `maxAccountNameLength` characters with none of `unshownCharacters`, and
 * not only blanks; none for anything else.
 */
const shownName = (value: unknown): string | undefined =>
  typeof value === "string" &&
  value.length <= maxAccountNameLength &&
  value.trim() !== "" &&
  !unshownCharacters.test(value)
    ? value
    : undefined;

/** The name `values` gives `value`, if it gives it one. */
const nameOf = <Name extends string>(
  value: unknown,
  values: readonly (readonly [Name, string])[]
): Name | undefined => values.find(([, each]) => each === value)?.[0];

/**
 * Whether the mark `mark` says an installation is suspended: by `true` or
 * a time, not by `null`, `false` or nothing; neither for anything else.
 */
const suspendedBy = (mark: unknown): boolean | undefined => {
  if (mark === true || (typeof mark === "string" && mark !== "")) {
    return true;
  }
  if (mark === undefined || mark === null || mark === false) {
    return false;
  }
  return undefined;
};

/**
 * Item `item` of the vendor's list as `accounts` says to read it: its
 * name (`shownName`); its kind and reach where each has one of the two
 * values the release names, and none otherwise; and whether it is
 * suspended (`suspendedBy`). Nothing else of the item is read. None where
 * its name or its suspended mark can't be read so.
 */
const accountOf = (
  item: unknown,
  { name: nameAt, kind, reach, suspended: suspendedAt }: InstalledAccountsCheck
): InstalledAccount | undefined => {
  const name = shownName(valueAt(item, nameAt));
  const suspended = suspendedBy(
    suspendedAt === undefined ? undefined : valueAt(item, suspendedAt)
  );
  if (name === undefined || suspended === undefined) {
    return undefined;
  }
  const kindIs =
    kind === undefined
      ? undefined
      : nameOf(valueAt(item, kind.at), [
          ["organization", kind.organization],
          ["personal", kind.personal],
        ]);
  const reachIs =
    reach === undefined
      ? undefined
      : nameOf(valueAt(item, reach.at), [
          ["all", reach.all],
          ["selected", reach.selected],
        ]);
  return {
    name,
    ...(kindIs === undefined ? {} : { kind: kindIs }),
    ...(reachIs === undefined ? {} : { reach: reachIs }),
    suspended,
  };
};

/**
 * The accounts Grasp's app is installed on that the person whose
 * `accessToken` it is can reach, as the vendor lists them in its first
 * answer at `check.url`, read as `check.accounts` says: at most
 * `maxInstalledAccounts`, each that can't be read so dropped
 * (`accountOf`), and how many more the vendor counts or lists than those
 * shown (`more`). Fetched as a count is (`answerOf`); unread where that
 * fails or nothing is a list where `accounts.at` says.
 */
export const readInstalledAccounts = async (
  check: InstallationsCheck & { accounts: InstalledAccountsCheck },
  accessToken: string,
  connector: string,
  timing: CountTiming = realTiming
): Promise<InstalledAccounts> => {
  const read = await answerOf(check, accessToken, connector, timing);
  const list =
    read === undefined ? undefined : valueAt(read.answer, check.accounts.at);
  if (read === undefined || !Array.isArray(list)) {
    if (read !== undefined) {
      log.warn("installations.unread", { connector, status: 200 });
    }
    return { read: false };
  }
  const accounts = list
    .slice(0, maxInstalledAccounts)
    .flatMap((item: unknown) => accountOf(item, check.accounts) ?? []);
  // A count the list contradicts, fewer than it holds, or none, is the
  // list's own length: "more" is never below zero.
  const listed = Math.max(countIn(read.answer, check.count) ?? 0, list.length);
  return { read: true, accounts, more: listed - accounts.length };
};

/**
 * The address of the vendor's page where Grasp's app is installed,
 * `install` as the deployment's store names it, with the `state` that
 * brings the person back. This rests on one thing the vendor's
 * documentation says but nothing here checks: that, the app installed (or
 * an owner asked to), the vendor sends the browser to the app's setup
 * address, the OAuth relay, with this `state` as it was given. A vendor
 * that drops it leaves the person on the relay, which refuses a request
 * without a state of its own; the connection made before stays.
 */
export const installAddress = (install: string, state: string): string => {
  const url = new URL(install);
  url.searchParams.set("state", state);
  return url.href;
};
