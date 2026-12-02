/**
 * The fake Cloudflare API (test/cloudflare-api.ts) in place of `fetch` for
 * each test in a file, emptied after each, its dispatch namespace in
 * place of the admin's `DISPATCHER` (Grasp's account's namespace for the
 * tests' stage, where every client's scripts run), and its router in
 * place of the admin's `ROUTER`. Every run a test starts
 * (a deploy the reconciler starts after a staff change, say) is settled
 * before they go (`settleRuns`): one still going would meet the real
 * bindings, which workerd can't serve.
 */
import { clientsNamespace, platformAccountId } from "@grasp-os/shared/names";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { fakeCloudflareApi } from "./cloudflare-api.ts";
import { testStage } from "./grasp-account.ts";
import { settleRuns, settleTimeoutMs, trackRuns } from "./runs.ts";

/**
 * A fake Cloudflare API that lets `token` (the deployer's) in, for each
 * test in the file: it answers `fetch` in the tests' isolate, which
 * is also where the admin's runs' steps run. Files that share a harness
 * pass its `fake`, each registering its own hooks.
 */
export const mockCloudflareApi = (
  token: string,
  fake = fakeCloudflareApi(token)
) => {
  const namespace = fake.dispatcher(
    platformAccountId,
    clientsNamespace(testStage)
  );
  beforeEach(() => {
    trackRuns();
    vi.spyOn(globalThis, "fetch").mockImplementation(fake.fetch);
    vi.spyOn(env.DISPATCHER, "get").mockImplementation(
      (name) =>
        // SAFETY: a stand-in user Worker: only `fetch`, which the admin calls.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        namespace.get(name) as Fetcher
    );
    vi.spyOn(env.ROUTER, "fetch").mockImplementation(fake.router);
  });
  afterEach(async () => {
    try {
      await settleRuns();
    } finally {
      vi.restoreAllMocks();
      fake.reset();
    }
  }, settleTimeoutMs + 10_000);
  return fake;
};
