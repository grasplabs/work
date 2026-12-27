import { homeBriefLimits } from "@grasp-os/shared/home-preferences";

import type { BriefConnection, ListedMessage } from "./home-brief.ts";
import { addressIn } from "./home-calls.ts";

// The links a Home brief may carry: to a meeting's video call, its page in
// the calendar and a mail's thread, each only on the hosts listed here.

const videoHosts: ReadonlySet<string> = new Set([
  "meet.google.com",
  "teams.microsoft.com",
  "teams.live.com",
  "zoom.us",
  "webex.com",
  "whereby.com",
  "meet.jit.si",
]);

export const isVideoUrl = (parsed: URL): boolean => {
  const host = parsed.hostname.toLowerCase();
  return (
    videoHosts.has(host) ||
    host.endsWith(".zoom.us") ||
    host.endsWith(".webex.com")
  );
};

const calendarHosts: ReadonlySet<string> = new Set([
  "calendar.google.com",
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.live.com",
]);

/**
 * Calendar web URL allowlist: dedicated calendar hosts, plus Google's real
 * `htmlLink` host (`www.google.com`) restricted strictly to `/calendar/` so
 * redirectors such as `/url?q=` can never pass.
 */
export const isCalendarUrl = (parsed: URL): boolean => {
  const host = parsed.hostname.toLowerCase();
  if (calendarHosts.has(host)) {
    return true;
  }
  return host === "www.google.com" && parsed.pathname.startsWith("/calendar/");
};

const outlookMailHosts: ReadonlySet<string> = new Set([
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.live.com",
]);

/** Mail web URL allowlist for Outlook `webLink` values. */
const isOutlookMailUrl = (parsed: URL): boolean =>
  outlookMailHosts.has(parsed.hostname.toLowerCase());

/** Mail web URL allowlist for Gmail thread URLs built from stored thread IDs. */
const isGmailMailUrl = (parsed: URL): boolean =>
  parsed.hostname.toLowerCase() === "mail.google.com" &&
  parsed.pathname.startsWith("/mail/");

/**
 * Validated HTTPS URL matching `allowed` with no embedded credentials or
 * non-default port, bounded to `maxUrlLength`, or null.
 */
export const safeUrlOn = (
  raw: string | null,
  allowed: (parsed: URL) => boolean
): string | null => {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > homeBriefLimits.maxUrlLength) {
    return null;
  }
  const parsed = URL.parse(trimmed);
  if (
    parsed === null ||
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !allowed(parsed) ||
    parsed.href.length > homeBriefLimits.maxUrlLength
  ) {
    return null;
  }
  return parsed.href;
};

const gmailThreadIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;

/**
 * Validated HTTPS link to open a mail thread in Gmail or Outlook:
 * - Gmail: constructed strictly from stored `threadId` (`SyncAbout.thread`) and
 *   the connection's own account email (never from mail text or headers).
 * - Outlook: Graph's webLink, restricted to Outlook web hosts.
 */
export const mailUrlOf = (
  connection: BriefConnection,
  { thread: threadId, link }: ListedMessage["about"]
): string | null => {
  if (connection.source === "native" && connection.provider === "google") {
    if (!gmailThreadIdPattern.test(threadId)) {
      return null;
    }
    const account = addressIn(connection.account);
    const query =
      account === null ? "" : `?authuser=${encodeURIComponent(account)}`;
    return safeUrlOn(
      `https://mail.google.com/mail/${query}#all/${encodeURIComponent(threadId)}`,
      isGmailMailUrl
    );
  }
  if (connection.source === "native" && connection.provider === "microsoft") {
    return safeUrlOn(link, isOutlookMailUrl);
  }
  return null;
};
