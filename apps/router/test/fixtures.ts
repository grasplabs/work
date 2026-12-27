import type { RouterHost } from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vite-plus/test";

/** The value tests give the router's key in the local Secrets Store. */
export const testRouterKey = "test-router-key";

/** What the local Secrets Store (Miniflare) offers tests to manage a secret. */
interface SecretsStoreAdmin {
  create: (value: string) => Promise<string>;
  delete: (id: string) => Promise<void>;
}

/**
 * The local Secrets Store's admin API for `secret`, one of the router's
 * store bindings: how a test puts its value in the store, or takes it
 * out, as an operator would.
 */
export const secretAdmin = async (
  secret: SecretsStoreSecret
): Promise<SecretsStoreAdmin> => {
  // SAFETY: Miniflare's local Secrets Store binding answers this method with
  // its admin API, whose `create` and `delete` have these signatures.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const admin = Reflect.get(
    secret,
    "SecretsStoreSecret::admin_api"
  ) as () => Promise<SecretsStoreAdmin>;
  return await admin();
};

/** The local Secrets Store's admin API for the router's key. */
export const routerKeyAdmin = async (): Promise<SecretsStoreAdmin> =>
  await secretAdmin(env.ROUTER_KEY);

/** Puts `entry` in the hostname map, as the deployer does. */
export const mapHost = async (
  host: string,
  entry: RouterHost | Record<string, unknown>
): Promise<void> => {
  await env.ROUTER_HOSTS.put(host, JSON.stringify(entry));
};

type Answer = (request: Request) => Response | Promise<Response>;

/** A script's core by default: the core stand-in Worker (vite.config.ts). */
const throughStandIn: Answer = async (request) => {
  // SAFETY: vite.config.ts binds the core stand-in Worker as CORE_STAND_IN.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const core = Reflect.get(env, "CORE_STAND_IN") as Fetcher;
  return await core.fetch(request);
};

/** A request as it reached a client's script through the dispatch namespace. */
interface Dispatched {
  script: string;
  url: string;
  method: string;
  redirect: string;
  headers: Headers;
  body: string;
}

/**
 * A stand-in for the router's dispatch namespace (`CLIENT_DISPATCHER`), which runs
 * only on Cloudflare: `get(script)` hands back the client's core for each
 * of `scripts`, recording what reaches it, and throws for any other, as a
 * namespace does for a script it doesn't have. By default each core is
 * the core stand-in Worker (vite.config.ts), reached as a script is.
 */
export const fakeNamespace = (scripts: readonly string[]) => {
  const received: Dispatched[] = [];
  const asked: string[] = [];
  const known = new Set(scripts);
  let answer: Answer = throughStandIn;

  beforeEach(() => {
    received.length = 0;
    asked.length = 0;
    answer = throughStandIn;
    vi.spyOn(env.CLIENT_DISPATCHER, "get").mockImplementation((script) => {
      asked.push(script);
      if (!known.has(script)) {
        throw new Error(`Worker not found: ${script}`);
      }
      const userWorker: Pick<Fetcher, "fetch"> = {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          received.push({
            script,
            url: request.url,
            method: request.method,
            redirect: request.redirect,
            headers: new Headers(request.headers),
            body: await request.clone().text(),
          });
          return await answer(request);
        },
      };
      // SAFETY: a stand-in user Worker: only `fetch`, which the router calls.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return userWorker as Fetcher;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  return {
    received,
    /** Every script the router asked the namespace for, in order. */
    asked,
    /** Makes every script answer with `respond` instead, for this test. */
    answerWith: (respond: Answer): void => {
      answer = respond;
    },
  };
};
