/**
 * Fails a test that reached anything outside the fakes it set up, naming
 * each request, so a test can never quietly reach a real provider or lean
 * on one nobody scripted; and fails the file for what reached outside
 * between its tests or after its last. What leaves core's tests and how
 * each way is watched:
 *
 * - core's own `fetch`: for the file, one that keeps each call and throws
 *   stands in for it, so a call between tests is seen too (mockIdp's
 *   restore of its spy puts this one back, not the runtime's). In each
 *   test the fake IdP stands in (test/idp.ts) and throws for anything but
 *   the IdPs' keys, tokens and names; core may catch that, so each call it
 *   threw for is kept too.
 * - connect's `fetch`: its outbound service is the providers Worker
 *   (vite.config.ts), which keeps each request no fake served: a host none
 *   answers for, and a model provider's request with a key no test planned
 *   (test/connect-providers.ts `unplannedUrl`).
 * - the model past its script: a test's provider keeps each request it
 *   had no reply left for (test/model-provider.ts `unscriptedRequests`).
 *
 * Every binding else is workerd's own (Durable Objects, D1, R2, the
 * Worker Loader, email), ours (connect), or a fake (the providers Worker,
 * Linear's server in Node): none reaches a network.
 */
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vite-plus/test";
import { z } from "zod";

import { backgroundCallsQuiet, quietHookMs } from "./background-calls.ts";
import { unplannedUrl } from "./connect-providers.ts";
import { unscriptedRequests } from "./model-provider.ts";
import { testBinding } from "./test-env.ts";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** What reached the internet behind connect that no fake served, so far. */
const unplannedBehindConnect = async (): Promise<string[]> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  const response = await providers.fetch(unplannedUrl);
  return z.array(z.string()).parse(await response.json());
};

/** What reached outside, one line each, for a failure's message. */
const failure = (when: string, reached: readonly string[]): Error =>
  new Error(`Reached what no fake served ${when}:\n- ${reached.join("\n- ")}`);

/**
 * Guards each test of the calling file: after it, anything it reached
 * that no fake served fails it; after the file, anything that reached
 * outside between its tests or after its last fails the file. Called after
 * `mockIdp()`, whose stand-in for `fetch` it watches.
 */
export const guardNetwork = (): void => {
  const marks = { connect: 0, model: 0 };
  /** Core's calls in the test under way. */
  const inTest: string[] = [];
  /** What reached outside while no test of the file ran. */
  const outside: string[] = [];
  const runtimeFetch = globalThis.fetch;
  /** Reads what reached outside since the marks, and moves them past it. */
  const sinceMarks = async (): Promise<string[]> => {
    const behindConnect = await unplannedBehindConnect();
    const reached = [
      ...behindConnect
        .slice(marks.connect)
        .map((request) => `connect fetched ${request}`),
      ...unscriptedRequests
        .slice(marks.model)
        .map((url) => `the model was asked past its script at ${url}`),
    ];
    marks.connect = behindConnect.length;
    marks.model = unscriptedRequests.length;
    return reached;
  };
  beforeAll(async () => {
    globalThis.fetch = async (input, init) => {
      const { method, url } = new Request(input, init);
      outside.push(`core fetched ${method} ${url}`);
      return await Promise.reject(new Error(`No fake serves ${method} ${url}`));
    };
    await sinceMarks();
  });
  beforeEach(async () => {
    inTest.length = 0;
    const standIn = vi.mocked(globalThis.fetch).getMockImplementation();
    if (standIn === undefined) {
      throw new Error("Call mockIdp() before guardNetwork()");
    }
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      try {
        return await standIn(input, init);
      } catch (error) {
        const { method, url } = new Request(input, init);
        inTest.push(`core fetched ${method} ${url}`);
        throw error;
      }
    });
    // What came between the last test's end and this one's start.
    outside.push(...(await sinceMarks()));
  });
  afterEach(async () => {
    const reached = [...inTest, ...(await sinceMarks())];
    if (reached.length > 0) {
      throw failure("in this test", reached);
    }
  });
  // The file's own hooks run before the setup file's, whose last waits
  // for the calls its tests left going (start-each-file.ts): that wait
  // comes here first, so what they reach is checked before the runtime's
  // fetch is back.
  afterAll(async () => {
    let reached: string[];
    try {
      await backgroundCallsQuiet();
      reached = [...outside, ...(await sinceMarks())];
    } finally {
      globalThis.fetch = runtimeFetch;
    }
    if (reached.length > 0) {
      throw failure("between this file's tests or after its last", reached);
    }
  }, quietHookMs);
};
