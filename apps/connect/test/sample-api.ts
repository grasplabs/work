/**
 * The sample connector's provider (test/fixtures/sample-connector.ts), and
 * every other host on the internet: whatever connect's egress handler lets
 * out lands here, where tests read it back. The provider answers what the
 * sample connector asks, and the probes' special cases (a redirect, a flood
 * of bytes); any other host takes whatever it is sent, as an attacker's
 * would. Tests can have it rate limit its next writes (`rateLimited`, or
 * as a 403, `refusingWrites`), carry them out and answer a refusal all the
 * same (`actingRefusals`), fail its next reads (`failingReads`), and hold
 * its next reads, writes or account lookups unanswered (`holdingReads`,
 * `holdingWrites`, `holdingLookups`) until they answer each (`held`), and
 * have its reads list more items than one (`listing`).
 */
import { sha256Hex } from "@grasp-os/shared/encoding";
import { beforeEach } from "vite-plus/test";

import { maxEgressResponseBytes } from "../src/network/egress.ts";
import { sampleHost, storageHost } from "./fixtures/sample-connector.ts";
import {
  sampleCookieHost,
  sampleCookieName,
} from "./fixtures/sample-cookie-connector.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import {
  sampleLoginApiHost,
  sampleLoginPath,
} from "./fixtures/sample-login-connector.ts";
import { samplePaidHost } from "./fixtures/sample-paid-connector.ts";
import { fakeInternet } from "./internet.ts";

/** The host an admin gives the sample app on a host of its own. */
export const sampleHostHost = "erp.sample-host.test";

/** More than the egress handler lets a connector read. */
const floodBytes = maxEgressResponseBytes + 2 * 1024 * 1024;
const floodChunk = new Uint8Array(64 * 1024);

const flood = (): ReadableStream<Uint8Array> => {
  let sent = 0;
  return new ReadableStream({
    pull: (controller) => {
      if (sent >= floodBytes) {
        controller.close();
        return;
      }
      sent += floodChunk.byteLength;
      controller.enqueue(floodChunk);
    },
  });
};

/** How often a held read looks for its answer, in ms. */
const heldPollMs = 5;

const itemsPath = /^\/v1\/mailboxes\/(?<mailbox>[^/]+)\/items$/u;

const downloadsPath = /^\/v1\/downloads\/(?<name>[^/]+)$/u;

const dealPath = /^\/api\/v2\/deals\/(?<id>\d+)$/u;

/** Downloads redirect to the provider's storage, as Graph's do. */
const download = (url: URL): Response | undefined => {
  const name = downloadsPath.exec(url.pathname)?.groups?.name;
  if (name === undefined) {
    return undefined;
  }
  const to = {
    elsewhere: "https://evil.test/file",
    // Another of the storage's hosts.
    others: "https://others.storage.test/file",
    // A storage host, but on another port, or with credentials.
    port: `https://${storageHost}:8443/file`,
    userinfo: `https://u:p@${storageHost}/file`,
  }[name];
  return Response.redirect(to ?? `https://${storageHost}/${name}`, 302);
};

/**
 * The storage: a file, a flood of bytes, a rate limit, or a redirect of
 * its own.
 */
const storage = (url: URL): Response => {
  switch (url.pathname) {
    case "/flood": {
      return new Response(flood());
    }
    case "/again": {
      return Response.redirect(`https://${storageHost}/file`, 302);
    }
    // Rate limited, with its reset in seconds and no Retry-After.
    case "/limited": {
      return new Response(null, {
        status: 429,
        headers: { "x-ratelimit-reset": "45" },
      });
    }
    default: {
      return new Response("file");
    }
  }
};

/**
 * The provider's answer to `method` at `url`, its item reads listing
 * `listing` items: `item-1` first, then the others by their number.
 */
const answer = (method: string, url: URL, listing: number): Response => {
  const redirected = download(url);
  if (redirected !== undefined) {
    return redirected;
  }
  const mailbox = itemsPath.exec(url.pathname)?.groups?.mailbox;
  if (mailbox !== undefined) {
    return method === "POST"
      ? Response.json({ id: `${mailbox}-sent` })
      : Response.json({
          items: Array.from({ length: listing }, (_, index) => ({
            id: `${decodeURIComponent(mailbox)}/item-${index + 1}`,
            subject: "Invoice",
          })),
        });
  }
  switch (url.pathname) {
    case "/v1/salesinvoices": {
      return Response.json({ items: [] });
    }
    case "/v1/probe/ok": {
      return new Response("ok");
    }
    case "/v1/probe/unavailable": {
      return new Response("Service Unavailable", { status: 503 });
    }
    case "/v1/probe/redirect": {
      return Response.redirect("https://evil.test/steal", 302);
    }
    case "/v1/probe/redirect-here": {
      return Response.redirect(`https://${sampleHost}/v1/probe/ok`, 307);
    }
    case "/v1/probe/flood": {
      return new Response(flood());
    }
    case "/v1/probe/empty": {
      return new Response(null, {
        status: 204,
        headers: { "content-length": String(floodBytes) },
      });
    }
    case "/v1/probe/flood-declared": {
      return new Response(new Uint8Array(floodBytes), {
        headers: { "content-length": String(floodBytes) },
      });
    }
    default: {
      return new Response("Not found", { status: 404 });
    }
  }
};

/**
 * A JSON body holding an account at `pointer` (RFC 6901), as a field
 * sign-in's check asks, or a session, as a login's answer holds it: an
 * array where a step is an index.
 */
const holding = (pointer: string): unknown => {
  let body: unknown = "an-account";
  for (const step of pointer.split("/").slice(1).toReversed()) {
    const inner = body;
    body = /^\d+$/u.test(step)
      ? Array.from({ length: Number(step) + 1 }, () => inner)
      : { [step.replaceAll("~1", "/").replaceAll("~0", "~")]: inner };
  }
  return body;
};

/** The sample provider and the rest of the internet, for each test in the file. */
export const fakeSampleApi = () => {
  /**
   * The checks of field sign-ins it answers as signed in: each URL, and
   * where its answer holds the account (connectors-harness.ts).
   */
  const fieldChecks = new Map<string, string>();
  /**
   * The logins of sign-ins with a call it answers with a session: each
   * URL, and where its answer holds the session (connectors-harness.ts).
   */
  const logins = new Map<string, string>();
  const counters = {
    /** How many of the next item writes it answers 429, doing nothing. */
    rateLimited: 0,
    /**
     * How many of the next item writes it refuses 403 as a rate limit named
     * only in its body, doing nothing, as Google does.
     */
    refusingWrites: 0,
    /**
     * The statuses it answers its next item writes with, each carried out
     * first, as a vendor that acts in part and still answers a 4xx.
     */
    actingRefusals: Array.of<number>(),
    /** The item writes it carried out. */
    written: 0,
    /** How many of the next item reads it answers 503. */
    failingReads: 0,
    /** How many of the next item reads it holds for the test to answer. */
    holdingReads: 0,
    /**
     * How many of the next item writes it carries out and then holds
     * unanswered for the test to answer (`held`), as a vendor that acted
     * and is slow to say so.
     */
    holdingWrites: 0,
    /** The deal writes the sample deals app carried out. */
    dealsWritten: 0,
    /**
     * How many of the next account lookups of a client's connector it
     * holds for the test to answer (`held`), its status the test's.
     */
    holdingLookups: 0,
    /** How many items its item reads list. */
    listing: 1,
  };
  /**
   * The held reads, in the order they arrived: a test answers one by
   * setting its status and headers. Plain values, which the request's
   * context looks for, since neither a response nor a promise's resolver
   * made in a test can be used in another request's context.
   */
  const held: { answer?: ResponseInit }[] = [];
  beforeEach(() => {
    counters.rateLimited = 0;
    counters.refusingWrites = 0;
    counters.actingRefusals = [];
    counters.written = 0;
    counters.failingReads = 0;
    counters.holdingReads = 0;
    counters.holdingWrites = 0;
    counters.dealsWritten = 0;
    counters.holdingLookups = 0;
    counters.listing = 1;
    held.length = 0;
    fieldChecks.clear();
    logins.clear();
  });
  const answerItems = async (method: string, url: URL): Promise<Response> => {
    const isItems = itemsPath.test(url.pathname);
    const isWrite = method === "POST" && isItems;
    if (method === "GET" && isItems && counters.holdingReads > 0) {
      counters.holdingReads -= 1;
      const read: { answer?: ResponseInit } = {};
      held.push(read);
      while (read.answer === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- waits for the test
        await scheduler.wait(heldPollMs);
      }
      return new Response(null, read.answer);
    }
    if (isWrite && counters.holdingWrites > 0) {
      counters.holdingWrites -= 1;
      counters.written += 1;
      const write: { answer?: ResponseInit } = {};
      held.push(write);
      while (write.answer === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- waits for the test
        await scheduler.wait(heldPollMs);
      }
      return new Response(null, write.answer);
    }
    const actingRefusal = isWrite ? counters.actingRefusals.shift() : undefined;
    if (actingRefusal !== undefined) {
      counters.written += 1;
      return new Response("Refused", { status: actingRefusal });
    }
    if (isWrite && counters.refusingWrites > 0) {
      counters.refusingWrites -= 1;
      return Response.json(
        { error: { errors: [{ reason: "rateLimitExceeded" }] } },
        { status: 403 }
      );
    }
    if (isWrite && counters.rateLimited > 0) {
      counters.rateLimited -= 1;
      return new Response("Too Many Requests", { status: 429 });
    }
    if (method === "GET" && isItems && counters.failingReads > 0) {
      counters.failingReads -= 1;
      return new Response("Service Unavailable", { status: 503 });
    }
    if (isWrite) {
      counters.written += 1;
    }
    return answer(method, url, counters.listing);
  };
  /**
   * The account a client connector's key is for: one of its own for each
   * key, or the one its part before a `~` names, as keys of one account
   * (`acct~1`, `acct~2`); held first while `holdingLookups` says so.
   */
  const lookUp = async (request: Request): Promise<Response> => {
    const [account = ""] = (request.headers.get("authorization") ?? "").split(
      "~"
    );
    const hash = await sha256Hex(account);
    if (counters.holdingLookups === 0) {
      return Response.json({ id: hash.slice(0, 16) });
    }
    counters.holdingLookups -= 1;
    const lookup: { answer?: ResponseInit } = {};
    held.push(lookup);
    while (lookup.answer === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the test
      await scheduler.wait(heldPollMs);
    }
    return Response.json({ id: hash.slice(0, 16) }, lookup.answer);
  };
  /** A field sign-in's check, as the vendor answers someone signed in. */
  const answerCheck = (request: Request, url: URL): Response | undefined => {
    const holds = fieldChecks.get(url.href);
    return request.method === "GET" && holds !== undefined
      ? Response.json(holding(holds))
      : undefined;
  };
  /** A sign-in's login, as the vendor answers the fields it was given. */
  const answerLogin = (request: Request, url: URL): Response | undefined => {
    const session = logins.get(url.href);
    return request.method === "POST" && session !== undefined
      ? Response.json(holding(session))
      : undefined;
  };
  const answerElse = async (request: Request, url: URL): Promise<Response> => {
    // The account a key is for, as a client's connector looks it up
    // (fixtures/client-probe/connector.ts): one of its own for each key.
    if (url.hostname === sampleHost && url.pathname === "/v1/whoami") {
      return await lookUp(request);
    }
    if (url.hostname === sampleHost) {
      return await answerItems(request.method, url);
    }
    // The apps that sign in with a call: their logins.
    if (
      url.hostname === sampleLoginApiHost &&
      url.pathname === sampleLoginPath
    ) {
      return Response.json({ token: "a-session" });
    }
    if (
      url.hostname === sampleCookieHost &&
      url.pathname === "/session/login"
    ) {
      return new Response(null, {
        status: 204,
        headers: { "set-cookie": `${sampleCookieName}=a-session` },
      });
    }
    // The app that declares events (sample-deals): its account lookup.
    if (
      url.hostname === sampleDealsHost &&
      url.pathname === "/api/v2/users/me"
    ) {
      return Response.json({ data: { id: "deals-api" } });
    }
    // Its deals, each read and renamed alike.
    const deal = dealPath.exec(url.pathname)?.groups?.id;
    if (url.hostname === sampleDealsHost && deal !== undefined) {
      if (request.method === "PATCH") {
        counters.dealsWritten += 1;
      }
      return Response.json({
        data: {
          id: Number(deal),
          title: "Renewal",
          status: "open",
          pipeline_id: 1,
          update_time: "2026-01-01T00:00:00Z",
          won_time: null,
        },
      });
    }
    // The app with a paid tool (sample-paid): its account lookup.
    if (url.hostname === samplePaidHost && url.pathname === "/me") {
      return Response.json({ id: "paid-api", email: "api@sample-paid.test" });
    }
    // An app on a host of its own (sample-host): its account lookup.
    if (url.hostname === sampleHostHost && url.pathname === "/v1/whoami") {
      return Response.json({ account: { id: "api", name: "API user" } });
    }
    return url.hostname.endsWith(".storage.test")
      ? storage(url)
      : new Response("Taken");
  };
  const { sent } = fakeInternet(
    async (request, url) =>
      answerCheck(request, url) ??
      answerLogin(request, url) ??
      (await answerElse(request, url))
  );
  return Object.assign(counters, { sent, held, fieldChecks, logins });
};
