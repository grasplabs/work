/**
 * Fails a test that reached anything outside the fakes it set up, naming
 * each request, so a test can never quietly reach a real provider or lean
 * on one nobody scripted. What leaves core's tests and how each way is
 * watched:
 *
 * - core's own `fetch`: the fake IdP stands in for it in every file that
 *   signs people in (test/idp.ts), and throws for anything but the IdPs'
 *   keys and tokens; core may catch that, so each call it threw for is
 *   kept here too.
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
import { afterEach, beforeEach, vi } from "vite-plus/test";
import { z } from "zod";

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

/**
 * Guards each test of the calling file: after it, anything it reached
 * that no fake served fails it. Called after `mockIdp()`, whose stand-in
 * for `fetch` it watches.
 */
export const guardNetwork = (): void => {
  const marks = { connect: 0, model: 0 };
  const fromCore: string[] = [];
  beforeEach(async () => {
    fromCore.length = 0;
    const standIn = vi.mocked(globalThis.fetch).getMockImplementation();
    if (standIn === undefined) {
      throw new Error("Call mockIdp() before guardNetwork()");
    }
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      try {
        return await standIn(input, init);
      } catch (error) {
        const { method, url } = new Request(input, init);
        fromCore.push(`${method} ${url}`);
        throw error;
      }
    });
    const before = await unplannedBehindConnect();
    marks.connect = before.length;
    marks.model = unscriptedRequests.length;
  });
  afterEach(async () => {
    const behindConnect = await unplannedBehindConnect();
    const reached = [
      ...fromCore.map((request) => `core fetched ${request}`),
      ...behindConnect
        .slice(marks.connect)
        .map((request) => `connect fetched ${request}`),
      ...unscriptedRequests
        .slice(marks.model)
        .map((url) => `the model was asked past its script at ${url}`),
    ];
    if (reached.length > 0) {
      throw new Error(
        `Reached what no fake served:\n- ${reached.join("\n- ")}`
      );
    }
  });
};
