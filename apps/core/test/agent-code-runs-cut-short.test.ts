import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  says,
  setObjectEnv,
} from "./agent-chat.ts";
import { chatsWith, runRecords, toolCallIds } from "./agent-code-runs.ts";
import { mockIdp } from "./idp.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).
// A code run's lease and record are the chat's own object's.

const idp = mockIdp();

const { newChat } = chatsWith(idp);

/**
 * The Worker Loader, with the call `stopped` of each run's harness
 * (`verify`, as its code loads, or `run`, as its function runs) ended by
 * the runtime, as memory running out ends it.
 */
const stoppingLoader = (stopped: "verify" | "run"): WorkerLoader => {
  const loader = env.LOADER;
  return new Proxy(loader, {
    get: (target, property): unknown =>
      property === "load"
        ? (...args: Parameters<WorkerLoader["load"]>) =>
            new Proxy(target.load(...args), {
              get: (worker, name): unknown =>
                name === "getEntrypoint"
                  ? (...entry: Parameters<typeof worker.getEntrypoint>) =>
                      new Proxy(worker.getEntrypoint(...entry), {
                        get: (harness, method): unknown =>
                          method === stopped
                            ? async () => {
                                await Promise.resolve();
                                throw new Error(
                                  "Worker exceeded memory limit."
                                );
                              }
                            : Reflect.get(harness, method),
                      })
                  : Reflect.get(worker, name),
            })
        : Reflect.get(target, property),
  });
};

describe("chat agent code run leases", () => {
  it("ends a run's lease a restart of its chat's object cuts short: its record says interrupted, its later calls are refused, and the turn goes on in its ChatSession", async () => {
    const { stub, chat, personId, provider, ask } = await newChat(
      codeStep(
        "export default async (self, env) => { await env.chat.info(); await scheduler.wait(5_000); return (await env.chat.info()).chatId; };"
      ),
      says("Done.")
    );

    // The question's call breaks with the restart, or its Workspace asks
    // the turn again and hears its end: the turn goes on either way.
    const reply = ask("Look twice.").then(
      () => "settled",
      () => "settled"
    );
    await vi.waitFor(
      async () => {
        await expect(
          runRecords(stub, chat.id).then((records) => records.length)
        ).resolves.toBe(1);
      },
      { timeout: 10_000 }
    );
    // The chat's object dies, as a restart ends it: everything in flight
    // fails.
    await runInDurableObject(
      chatObjectOf(stub, chat.id),
      (_instance, state) => {
        state.abort("restart");
      }
    ).catch(() => "aborted");

    // The object as it wakes again.
    const [record] = await runRecords(stub, chat.id);
    expect(record?.status).toBe("interrupted");
    // Its lease went with the object: its stubs answer as ended.
    await expect(
      chatObjectOf(stub, chat.id).callFromCodeRun(personId, String(record?.id))
    ).resolves.toMatchObject({ call: "ended" });
    // The turn goes on in the chat's ChatSession at once, not at its
    // heartbeat alarm a minute on: the run's step fails with the object it
    // ran in, and the model answers. Not run again.
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(2);
      },
      { timeout: 15_000 }
    );
    await expect(reply).resolves.toBe("settled");
    const [calls, results, runs] = await Promise.all([
      toolCallIds(stub, chat.id),
      codeResults(stub, chat.id),
      runRecords(stub, chat.id),
    ]);
    expect({
      calls: calls.length,
      failed: results.map(({ isError }) => isError),
      runs: runs.length,
    }).toStrictEqual({ calls: 1, failed: [true], runs: 1 });
  });

  it("records a run the runtime stopped as its function ran as crashed, and one stopped as its code loaded as not loaded", async () => {
    // One after the other: the Loader is the env's, which objects share.
    const ended: unknown[][] = [];
    for (const stopped of ["run", "verify"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- see above
      const { stub, chat, ask } = await newChat(
        codeStep("export default async () => 1;"),
        says("Done.")
      );
      // oxlint-disable-next-line no-await-in-loop -- see above
      const restore = await setObjectEnv(chatObjectOf(stub, chat.id), {
        LOADER: stoppingLoader(stopped),
      });
      try {
        // oxlint-disable-next-line no-await-in-loop -- see above
        await ask("Run it.");
      } finally {
        // oxlint-disable-next-line no-await-in-loop -- see above
        await restore();
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      ended.push(await codeStatuses(stub, chat.id));
    }
    expect(ended).toStrictEqual([["crashed"], ["load_failed"]]);
  });
});
