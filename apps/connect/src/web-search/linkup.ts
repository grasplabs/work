import type { WebSearchHit } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import {
  isPrivateHost,
  isMetadataHost,
  carriesAddress,
} from "@grasp-os/shared/private-hosts";
import { z } from "zod";

import type { WebSearchAdapter } from "./index.ts";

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
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    isPrivateHost(url.hostname) ||
    isMetadataHost(url.hostname) ||
    carriesAddress(url.hostname)
  ) {
    return [];
  }
  return [{ title: name, url: url.href, host: url.hostname, excerpt: content }];
};

const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

export const linkup = (key: string): WebSearchAdapter => ({
  millidollars: 5,
  search: async (query, deadline) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error("Search expired.");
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
      }),
    });
    const body = bodyOf(response);
    if (!response.ok || response.redirected || !body) {
      await response.body?.cancel();
      throw new Error("Search failed.");
    }
    const bytes = await readAtMost(
      body,
      64 * 1024,
      Math.max(1, deadline - Date.now())
    );
    if (!bytes || Date.now() >= deadline) {
      throw new Error("Search incomplete.");
    }
    return responseSchema
      .parse(JSON.parse(new TextDecoder().decode(bytes)))
      .results.flatMap(page);
  },
});
