import type { WebFreshness } from "@grasp-os/shared/capability";
import type { WebSearchHit } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import { z } from "zod";

import { webIconUrlOf } from "./icon.ts";
import type { WebSearchAdapter } from "./index.ts";
import { publicPageOf } from "./public-url.ts";

const maxTokensPerSnippet = 300;
const excerptMaxLength = 1200;
const freshnessDays: Record<WebFreshness, number> = {
  day: 1,
  week: 7,
  month: 30,
};

/** Inclusive UTC calendar date (`YYYY-MM-DD`) sent to Linkup as `fromDate`. */
export const fromDateFor = (
  freshness: WebFreshness,
  now: number = Date.now()
): string =>
  new Date(now - freshnessDays[freshness] * 86_400_000)
    .toISOString()
    .slice(0, 10);

const safeSlice = (text: string, end: number): string => {
  const cut =
    end > 0 && (text.codePointAt(end - 1) ?? 0) > 0xff_ff ? end - 1 : end;
  return text.slice(0, cut).toWellFormed();
};

const clipped = (text: string, limit: number) =>
  text.length <= limit ? text : `${safeSlice(text, limit - 1).trimEnd()}…`;

const clippedExcerpt = (text: string, limit: number): string => {
  if (text.length <= limit) {
    return text;
  }
  const head = safeSlice(text, limit - 1);
  const minKeep = Math.floor(limit * 0.75);
  let sentenceEnd = -1;
  for (const match of text
    .slice(0, head.length + 1)
    .matchAll(/[.!?](?=\s)/gu)) {
    const end = match.index + 1;
    if (end <= head.length && end >= minKeep) {
      sentenceEnd = end;
    }
  }
  if (sentenceEnd !== -1) {
    return `${head.slice(0, sentenceEnd).trimEnd()}…`;
  }
  if (head.length < text.length && /\S/u.test(text[head.length] ?? "")) {
    const space = head.search(/\s+\S+$/u);
    if (space >= minKeep) {
      return `${head.slice(0, space).trimEnd()}…`;
    }
  }
  return `${head.trimEnd()}…`;
};

const dateOnly = /^(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})$/u;
const isoDateTime =
  /^(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu;

const isCalendarDate = (year: number, month: number, day: number): boolean => {
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const publishedAtOf = (raw: string | null | undefined): string | undefined => {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === "" || trimmed.length > 64) {
    return undefined;
  }
  const plain = dateOnly.exec(trimmed)?.groups;
  if (plain !== undefined) {
    return isCalendarDate(Number(plain.y), Number(plain.m), Number(plain.d))
      ? trimmed
      : undefined;
  }
  const full = isoDateTime.exec(trimmed)?.groups;
  if (
    full === undefined ||
    !isCalendarDate(Number(full.y), Number(full.m), Number(full.d))
  ) {
    return undefined;
  }
  const ms = Date.parse(trimmed.replace(" ", "T"));
  if (!Number.isFinite(ms)) {
    return undefined;
  }
  const parsed = new Date(ms);
  const year = parsed.getUTCFullYear();
  return year >= 1970 && year <= 2100 ? parsed.toISOString() : undefined;
};

const result = z.object({
  type: z.literal("text"),
  name: z.string(),
  url: z.string(),
  content: z.string(),
  publishedAt: z.string().nullish(),
  publishedDate: z.string().nullish(),
  date: z.string().nullish(),
  favicon: z.unknown().optional(),
});
const responseSchema = z.object({ results: z.array(z.unknown()) });
const page = (raw: unknown): WebSearchHit[] => {
  const parsed = result.safeParse(raw);
  if (!parsed.success) {
    return [];
  }
  const { name, content } = parsed.data;
  const url = publicPageOf(parsed.data.url);
  if (url === undefined) {
    return [];
  }
  const icon = webIconUrlOf(parsed.data.favicon);
  const publishedAt =
    publishedAtOf(parsed.data.publishedAt) ??
    publishedAtOf(parsed.data.publishedDate) ??
    publishedAtOf(parsed.data.date);
  return [
    {
      title: clipped(name, 200),
      url: url.href,
      host: url.hostname,
      excerpt: clippedExcerpt(content, excerptMaxLength),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(icon === undefined ? {} : { icon: icon.href }),
    },
  ];
};

const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

/** Most of one page a chat is given: some 5,000 tokens, within a tool result's 64 KB in any script. */
const pageMaxLength = 20_000;
/** Most of Linkup's answer read for one page: past it the page counts as one that can't be opened. */
const pageMaxBytes = 1024 * 1024;

const pageSchema = z.object({ markdown: z.string() });

/**
 * `markdown` without its pictures and addresses, a link as its words: an
 * address its author chose never reaches an answer or a mail.
 */
const withoutAddresses = (markdown: string): string =>
  markdown
    .replaceAll(/!\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)/gu, "")
    .replaceAll(/\[(?<words>[^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/gu, "$<words>")
    .replaceAll(/(?:https?:\/\/|www\.)[^\s<>()[\]]+/giu, "");

/** The first heading of `markdown`, for the page's name; its host where it has none. */
const titleOf = (markdown: string, host: string): string => {
  const heading = /^#{1,2}\s+(?<words>\S.*)$/mu.exec(markdown)?.groups?.words;
  return clipped((heading ?? host).trim(), 200);
};

/** Linkup's answer to `body` at `path` as JSON, or that it refused and so charged nothing. Throws when the charge is uncertain. */
const ask = async (
  key: string,
  path: "search" | "fetch",
  body: object,
  deadline: number,
  maxBytes: number
): Promise<{ json: unknown } | "unbilled"> => {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return "unbilled";
  }
  const response = await fetch(`https://api.linkup.so/v1/${path}`, {
    method: "POST",
    // workerd rejects redirect: "error". Manual never follows a redirect,
    // and the non-2xx check below rejects it before reading its body.
    redirect: "manual",
    signal: AbortSignal.timeout(remaining),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const stream = bodyOf(response);
  const left = deadline - Date.now();
  if (left <= 0 || !response.ok || response.redirected || !stream) {
    await stream?.cancel();
    // Only explicit request, authentication, credit and rate refusals.
    // A timeout, transport failure or server error may follow a billed call.
    if (
      left > 0 &&
      !response.redirected &&
      [400, 401, 402, 403, 429].includes(response.status)
    ) {
      return "unbilled";
    }
    throw new Error("Linkup failed.");
  }
  const bytes = await readAtMost(stream, maxBytes, left);
  if (!bytes || Date.now() >= deadline) {
    throw new Error("Linkup's answer is incomplete.");
  }
  return { json: JSON.parse(new TextDecoder().decode(bytes)) };
};

export const linkup = (key: string): WebSearchAdapter => ({
  millidollars: 5,
  search: async (query, deadline, maxResults, fromDate) => {
    const answer = await ask(
      key,
      "search",
      {
        q: query,
        depth: "fast",
        outputType: "searchResults",
        includeImages: false,
        maxResults,
        maxTokensPerSnippet,
        ...(fromDate === undefined ? {} : { fromDate }),
      },
      deadline,
      64 * 1024
    );
    return answer === "unbilled"
      ? answer
      : responseSchema
          .parse(answer.json)
          .results.flatMap(page)
          .slice(0, maxResults);
  },
  open: async (url, deadline) => {
    // Many price and news pages are empty until their own code ran, and
    // nothing says so beforehand. With it, a page costs what a query does.
    const answer = await ask(
      key,
      "fetch",
      { url: url.href, renderJs: true },
      deadline,
      pageMaxBytes
    );
    if (answer === "unbilled") {
      return answer;
    }
    const text = withoutAddresses(
      pageSchema.parse(answer.json).markdown
    ).trim();
    if (text === "") {
      throw new Error("The page has no text.");
    }
    return {
      url: url.href,
      host: url.hostname,
      title: titleOf(text, url.hostname),
      text: safeSlice(text, pageMaxLength),
      length: text.length,
    };
  },
});
