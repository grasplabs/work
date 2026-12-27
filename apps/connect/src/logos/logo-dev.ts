import { retryAfterOf } from "@grasp-os/runtime/connector";
import type { CatalogLogo } from "@grasp-os/shared/connector-catalog";
import { readAtMost } from "@grasp-os/shared/http";
import { z } from "zod";

import { logoTypeOf } from "./logo-type.ts";

// Both the catalog preparation script and Connect use Logo.dev's server
// API. Only the API sees the key. Its signed download goes to one image
// host without credentials. Neither request follows redirects. Errors omit
// the key, domain and signed address, including any underlying fetch error.
const logoDevLookup = "https://api.logo.dev/v2/brands/logo";
const imageHost = "img.logo.dev";
const imagePath = "/assets/";
const maxLookupBytes = 64 * 1024;
const maxLogoBytes = 256 * 1024;
export const logoTimeoutMs = 15_000;

const answerSchema = z.object({ data: z.object({ url: z.string() }) });

export class LogoUnavailableError extends Error {
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(response?: Response) {
    super(
      response
        ? `Logo.dev answered ${response.status}`
        : "Logo.dev didn't answer"
    );
    this.name = "LogoUnavailableError";
    this.status = response?.status;
    const reset = response?.headers.get("ratelimit-reset")?.trim() ?? "";
    this.retryAfterSeconds =
      response === undefined
        ? undefined
        : (retryAfterOf(response) ??
          (/^\d+$/u.test(reset) ? Number(reset) : undefined));
  }
}

/** Refuse oversized answers while reading, whatever their headers say. */
const readAnswer = async (
  url: URL,
  headers: Record<string, string>,
  maxBytes: number
): Promise<Uint8Array | undefined> => {
  const response = await fetch(url, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(logoTimeoutMs),
  });
  const body: ReadableStream<Uint8Array> | null = response.body;
  if (response.status !== 200) {
    await body?.cancel();
    if (response.status === 400 || response.status === 404) {
      return undefined;
    }
    throw new LogoUnavailableError(response);
  }
  return body === null
    ? undefined
    : await readAtMost(body, maxBytes, logoTimeoutMs);
};

const imageOf = (bytes: Uint8Array): URL | undefined => {
  let answer: unknown;
  try {
    answer = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)
    );
  } catch {
    return undefined;
  }
  const parsed = answerSchema.safeParse(answer);
  const url = parsed.success ? URL.parse(parsed.data.data.url) : null;
  if (
    url === null ||
    url.protocol !== "https:" ||
    url.host !== imageHost ||
    url.username !== "" ||
    url.password !== "" ||
    !url.pathname.startsWith(imagePath) ||
    url.pathname.length === imagePath.length
  ) {
    return undefined;
  }
  url.searchParams.set("size", "128");
  url.searchParams.set("format", "png");
  return url;
};

/**
 * Fetch a public brand domain's raster logo. A missing or malformed answer
 * gives null. An outage, rate limit or refused key may recover later.
 */
export const logoDevLogo = async (
  key: string,
  domain: string
): Promise<CatalogLogo | null> => {
  const lookup = new URL(logoDevLookup);
  lookup.searchParams.set("domain", domain);
  try {
    const answer = await readAnswer(
      lookup,
      {
        accept: "application/json",
        authorization: `Bearer ${key}`,
      },
      maxLookupBytes
    );
    const image = answer === undefined ? undefined : imageOf(answer);
    if (image === undefined) {
      return null;
    }
    const bytes = await readAnswer(image, { accept: "image/*" }, maxLogoBytes);
    if (bytes === undefined) {
      return null;
    }
    const contentType = logoTypeOf(bytes);
    return contentType === undefined ? null : { contentType, bytes };
  } catch (error) {
    throw error instanceof LogoUnavailableError
      ? error
      : new LogoUnavailableError();
  }
};
