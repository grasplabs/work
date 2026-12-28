import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";

// Work shared by the requests of one isolate (@grasp-os/shared/shared-runs),
// on plain workerd (scripts/workerd/workerd-shared-runs.test.ts): a check whose
// answer is kept once it ends, as a build's or a type check's is kept in
// the cache (apps/versions/builds.ts `sharedThroughCache`), its work a call to
// `SANDBOX_HOST`, as a check on the sandbox host is. A page asks for it
// over a WebSocket of its own (`/page`), as over its connection to core;
// anyone else with a plain request (`/check`).

interface Env {
  SANDBOX_HOST: Fetcher;
}

const runs = new Map<string, SharedRun<string>>();

/** The check's answer, kept by its work once it ended. */
let kept: string | undefined;

/**
 * How long the check may take before it is taken for abandoned: long past
 * how long a loaded runner takes between the page's ask and the next
 * request, so a check that runs on is never replaced; short enough that
 * one that died is replaced while the test waits.
 */
const abandonAfterMs = 10_000;

/** The check's answer: kept, or the check's, shared with whoever asks meanwhile. */
const checked = async (env: Env): Promise<string> =>
  kept ??
  (await sharedRun(runs, "check", abandonAfterMs, async () => {
    const response = await env.SANDBOX_HOST.fetch("http://sandbox/check");
    kept = await response.text();
    return kept;
  }));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/check") {
      return new Response(await checked(env));
    }
    if (pathname !== "/page") {
      // Asked whether it serves yet (workerd-test-server.ts): no check.
      return new Response("serving");
    }
    const { 0: page, 1: core } = new WebSocketPair();
    core.accept();
    core.addEventListener("message", () => {
      void (async (): Promise<void> => {
        try {
          core.send(await checked(env));
        } catch {
          // The page went away, or the check failed: nobody to tell.
        }
      })();
    });
    return new Response(null, { status: 101, webSocket: page });
  },
};
