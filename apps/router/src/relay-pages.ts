import { strictTransportSecurity } from "@grasp-os/shared/http";

/**
 * The limits' window, as `AUTH_RATE_LIMIT`, `INTERVIEW_RATE_LIMIT`,
 * `VOICE_RATE_LIMIT`, `RPC_RATE_LIMIT`, `CHANNELS_RATE_LIMIT`,
 * `WEBHOOK_RATE_LIMIT` and `WEBHOOK_SOURCE_RATE_LIMIT` all have it in
 * wrangler.jsonc.
 */
export const limitPeriodS = 60;

/** The OAuth relay's pages: a fixed title and line each, never anything a request carried. */
const relayPages = {
  invalid: {
    status: 400,
    title: "This sign-in can't go on",
    line: "The link it came back with isn't valid, or is too old. Go back to your Grasp workspace and start again.",
  },
  unknownClient: {
    status: 404,
    title: "This workspace isn't available",
    line: "The workspace this sign-in started at isn't served here. Go back to it and start again.",
  },
  notFound: {
    status: 404,
    title: "Not found",
    line: "There is nothing at this address.",
  },
  methodNotAllowed: {
    status: 405,
    title: "Not allowed",
    line: "This address only takes your browser coming back from signing in.",
  },
  rateLimited: {
    status: 429,
    title: "Too many attempts",
    line: "Wait a minute, then go back to your Grasp workspace and start again.",
  },
  unavailable: {
    status: 503,
    title: "Try again in a moment",
    line: "Grasp couldn't finish this just now. Go back to your Grasp workspace and start again.",
  },
} as const;
export type RelayPage = keyof typeof relayPages;

/**
 * The headers of every answer the relay makes: never stored, never
 * framed, never leaking its URL (an OAuth code, a state) to where it
 * leads, with HSTS on https.
 */
export const relayHeaders = (url: URL): Headers => {
  const headers = new Headers({
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  });
  if (url.protocol === "https:") {
    headers.set("strict-transport-security", strictTransportSecurity);
  }
  return headers;
};

/** One of the relay's plain pages (`relayPages`). */
export const relayPage = (url: URL, page: RelayPage): Response => {
  const { status, title, line } = relayPages[page];
  const headers = relayHeaders(url);
  headers.set("content-type", "text/html; charset=utf-8");
  if (page === "methodNotAllowed") {
    headers.set("allow", "GET");
  }
  if (page === "rateLimited") {
    headers.set("retry-after", String(limitPeriodS));
  }
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><h1>${title}</h1><p>${line}</p></html>`,
    { status, headers }
  );
};
