/**
 * Work shared by the requests of one isolate (packages/shared/src/
 * shared-runs.ts) on plain workerd, where a request's work is cancelled
 * with it: a stand-in core (apps/core/test/workerd/shared-run-worker.ts)
 * runs a check through `SANDBOX_HOST`, here a host of the test's own that
 * answers only when told. A page that navigates away mid-check closes its
 * connection and cancels its request; the check must not go with it.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import path from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { serveStandIn } from "./workerd-stand-in.ts";
import { cleanUp, tempDir } from "./workerd-test-server.ts";

/** A host that holds its first call until `answer` and counts every call. */
const heldHost = async () => {
  const socket = path.join(tempDir(), "host.sock");
  const calls = Promise.withResolvers<true>();
  const answered = Promise.withResolvers<true>();
  let count = 0;
  let held: ServerResponse | undefined;
  const server: Server = createServer((request, response) => {
    count += 1;
    if (count === 1) {
      held = response;
      // Its caller gone before the answer, or the answer sent: either way
      // the first call is over for the host.
      response.on("close", () => {
        answered.resolve(true);
      });
      calls.resolve(true);
      return;
    }
    response.end(`check ${count}`);
  });
  server.listen(socket);
  await once(server, "listening");
  return {
    socket,
    firstCall: calls.promise,
    firstOver: answered.promise,
    calls: () => count,
    answer: () => {
      held?.end("check 1");
    },
    close: () => {
      server.close();
    },
  };
};

describe("a check shared by the requests of one isolate", () => {
  afterAll(() => {
    cleanUp();
  });

  it("runs on once the request that started it is cancelled, and its answer is the next request's", async () => {
    const host = await heldHost();
    try {
      const core = await serveStandIn("shared-run-worker.ts", host.socket);
      // A page asks over its connection to core, then navigates away
      // while its check runs on the host, which closes the connection.
      const page = new WebSocket(new URL("page", core.replace("http", "ws")));
      await once(page, "open");
      page.send("check");
      await host.firstCall;
      page.close(4000, "Navigated away");
      await once(page, "close");
      host.answer();
      await host.firstOver;

      const next = await fetch(new URL("check", core));

      expect({ answer: await next.text(), calls: host.calls() }).toStrictEqual({
        answer: "check 1",
        calls: 1,
      });
    } finally {
      host.close();
    }
  }, 60_000);
});
