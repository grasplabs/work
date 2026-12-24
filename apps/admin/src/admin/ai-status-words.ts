/**
 * A client's AI in one plain line, as its Setup says it, from what its
 * core reported (src/clients/ai-status.ts): which provider its
 * organization connected, and whether its real calls work.
 */
import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import type {
  GraspChatsBlocked,
  ProviderTrouble,
} from "@grasp-os/shared/ai-providers";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";

/** A provider's name for people, from its id as the core sent it: the id itself for one this admin doesn't know. */
export const providerName = (provider: string): string => {
  const known = aiProviderIdSchema.safeParse(provider);
  return known.success ? aiProviders[known.data].label : provider;
};

const minuteMs = 60 * 1000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** How long before `now` `at` was, in a few words: "5 min ago". */
export const agoWords = (at: number, now: number): string => {
  const since = Math.max(0, now - at);
  if (since < minuteMs) {
    return "just now";
  }
  if (since < hourMs) {
    return `${String(Math.floor(since / minuteMs))} min ago`;
  }
  if (since < dayMs) {
    const hours = Math.floor(since / hourMs);
    return `${String(hours)} ${hours === 1 ? "hour" : "hours"} ago`;
  }
  const days = Math.floor(since / dayMs);
  return `${String(days)} ${days === 1 ? "day" : "days"} ago`;
};

/** When `at` was, in UTC: "14:02" today, "29 Oct, 14:02" before. */
const sinceWords = (at: number, now: number): string => {
  const when = new Date(at);
  const time = when.toISOString().slice(11, 16);
  const sameDay =
    when.toISOString().slice(0, 10) ===
    new Date(now).toISOString().slice(0, 10);
  if (sameDay) {
    return `${time} UTC`;
  }
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(when);
  return `${day}, ${time} UTC`;
};

/** What a provider's failing calls show, by the HTTP class seen, in a few words. */
const troubleWords: Readonly<Record<ProviderTrouble, string>> = {
  refused: "refusing the key",
  not_answering: "not answering",
  limiting: "limiting requests",
};

/**
 * The client's own AI in one plain line, from what its core reported
 * (`null`: it couldn't be asked), by its organization's default provider:
 * "OpenAI connected · working · last used 5 min ago", "OpenAI connected ·
 * refusing the key since 14:02 UTC" (or "not answering", "limiting
 * requests": what was seen, never a guess at why) from the first such
 * failure after the last call that worked, "OpenAI connected · not used
 * yet", or "not connected yet".
 */
export const aiStatusLine = (
  report: AiStatusReport | null,
  now: number = Date.now()
): string => {
  if (report === null) {
    return "Unavailable";
  }
  const [first, ...others] = report.providers.filter(
    ({ kind }) => kind === "organization"
  );
  if (first === undefined) {
    return "Not connected yet";
  }
  const more =
    others.length === 0 ? "" : ` (and ${String(others.length)} more)`;
  const connected = `${providerName(first.provider)}${more} connected`;
  const { lastOkAt, failingSince, failingClass } = first;
  if (failingSince !== null && failingClass !== null) {
    return `${connected} · ${troubleWords[failingClass]} since ${sinceWords(failingSince, now)}`;
  }
  if (lastOkAt === null) {
    return `${connected} · not used yet`;
  }
  return `${connected} · working · last used ${agoWords(lastOkAt, now)}`;
};

/** An amount in millionths of a US dollar, to the cent. */
const dollars = (micros: number): string =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(micros / 1_000_000);

/** Why a new chat can't start on Grasp's AI, for the staff who can change it. */
const blockedWords: Readonly<Record<GraspChatsBlocked, string>> = {
  limit: "the limit is less than one chat reserves, so no chat can start",
  spent: "too little is left for a new chat to start",
  held: "other requests hold the rest, so no new chat can start. Those under review are on its AI use page",
};

/**
 * The company's use of Grasp's AI this month in a few words, while it
 * runs its AI on Grasp's key: what it came to against its limit, and that
 * its AI is stopped once it reached it, or that chats can't start. None for a company on its own
 * key, one whose core reports none, or one that couldn't be asked.
 */
export const graspAiLine = (report: AiStatusReport | null): string | null => {
  const use = report?.graspAi;
  if (use === undefined) {
    return null;
  }
  const spent = dollars(use.spentMicros);
  const limit = dollars(use.limitMicros);
  if (use.reached) {
    return `${spent}, at its limit of ${limit}: its AI is stopped until next month, or until its admin connects a key of its own.`;
  }
  return use.chatsBlocked === undefined
    ? `${spent} of ${limit}`
    : `${spent} of ${limit}: ${blockedWords[use.chatsBlocked]}.`;
};
