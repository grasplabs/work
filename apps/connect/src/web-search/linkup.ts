import type { WebSearchHit } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import {
  isPrivateHost,
  isMetadataHost,
  carriesAddress,
} from "@grasp-os/shared/private-hosts";
import { z } from "zod";

import type { WebSearchAdapter } from "./index.ts";

const maxResults = 5;
const clipped = (text: string, limit: number) =>
  text.length <= limit
    ? text
    : `${text
        .slice(0, limit - 1)
        .toWellFormed()
        .trimEnd()}…`;

const result = z.object({
  type: z.literal("text"),
  name: z.string(),
  url: z.string(),
  content: z.string(),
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
  return [
    {
      title: clipped(name, 200),
      url: url.href,
      host,
      excerpt: clipped(content, 2000),
    },
  ];
};

const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

export const linkup = (key: string): WebSearchAdapter => ({
  millidollars: 5,
  search: async (query, deadline) => {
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
        depth: "standard",
        outputType: "searchResults",
        includeImages: false,
        maxResults,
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
