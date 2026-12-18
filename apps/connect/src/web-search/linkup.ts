import type { WebFreshness } from "@grasp-os/shared/capability";
import type { WebSearchHit } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import {
  isPrivateHost,
  isMetadataHost,
  carriesAddress,
} from "@grasp-os/shared/private-hosts";
import { z } from "zod";

import type { WebSearchAdapter } from "./index.ts";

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
});
const responseSchema = z.object({ results: z.array(z.unknown()) });
const page = (raw: unknown): WebSearchHit[] => {
  const parsed = result.safeParse(raw);
  if (!parsed.success) {
    return [];
  }
  const { name, content } = parsed.data;
  const url = URL.parse(parsed.data.url);
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    return [];
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (
    host === "" ||
    host.split(".").includes("") ||
    isPrivateHost(host) ||
    isMetadataHost(host) ||
    carriesAddress(host)
  ) {
    return [];
  }
  url.hostname = host;
  const publishedAt =
    publishedAtOf(parsed.data.publishedAt) ??
    publishedAtOf(parsed.data.publishedDate) ??
    publishedAtOf(parsed.data.date);
  return [
    {
      title: clipped(name, 200),
      url: url.href,
      host,
      excerpt: clippedExcerpt(content, excerptMaxLength),
      ...(publishedAt === undefined ? {} : { publishedAt }),
    },
  ];
};

const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

export const linkup = (key: string): WebSearchAdapter => ({
  millidollars: 5,
  search: async (query, deadline, maxResults, fromDate) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return "unbilled";
    }
    const response = await fetch("https://api.linkup.so/v1/search", {
      method: "POST",
      // workerd rejects redirect: "error". Manual never follows a redirect,
      // and the non-2xx check below rejects it before reading its body.
      redirect: "manual",
      signal: AbortSignal.timeout(remaining),
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: query,
        depth: "fast",
        outputType: "searchResults",
        includeImages: false,
        maxResults,
        maxTokensPerSnippet,
        ...(fromDate === undefined ? {} : { fromDate }),
      }),
    });
    const body = bodyOf(response);
    const left = deadline - Date.now();
    if (left <= 0 || !response.ok || response.redirected || !body) {
      await body?.cancel();
      // Only explicit request, authentication, credit and rate refusals.
      // A timeout, transport failure or server error may follow a billed search.
      if (
        left > 0 &&
        !response.redirected &&
        [400, 401, 402, 403, 429].includes(response.status)
      ) {
        return "unbilled";
      }
      throw new Error("Search failed.");
    }
    const bytes = await readAtMost(body, 64 * 1024, left);
    if (!bytes || Date.now() >= deadline) {
      throw new Error("Search incomplete.");
    }
    return responseSchema
      .parse(JSON.parse(new TextDecoder().decode(bytes)))
      .results.flatMap(page)
      .slice(0, maxResults);
  },
});
