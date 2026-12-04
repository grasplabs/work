/**
 * The deployer's fake Cloudflare API (its test/cloudflare-api-mock.ts) for
 * each test in a file, with the fake's router in place of the admin's
 * `ROUTER` too, through which the admin calls organizations' cores.
 */
import { env } from "cloudflare:workers";
import { beforeEach, vi } from "vite-plus/test";

import { mockCloudflareApi } from "../../deployer/test/cloudflare-api-mock.ts";
import { fakeCloudflareApi } from "../../deployer/test/cloudflare-api.ts";

/** The fake that lets `token` (the deployer's) in, the router included. */
export const mockCloudflare = (
  token: string,
  fake = fakeCloudflareApi(token)
): ReturnType<typeof fakeCloudflareApi> => {
  mockCloudflareApi(token, fake);
  beforeEach(() => {
    vi.spyOn(env.ROUTER, "fetch").mockImplementation(fake.router);
  });
  return fake;
};
