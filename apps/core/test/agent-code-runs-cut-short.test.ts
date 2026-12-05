import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  readResult,
  says,
  setObjectEnv,
} from "./agent-chat.ts";
import { chatsWith, heldCall, runRecords } from "./agent-code-runs.ts";
import { mockIdp } from "./idp.ts";

// A chat's agent, through the Workspace object: the loop, its scripts in
// pi's code mode in a sandbox of their person's, and the model gateway,
// all real (agent-chat.ts). A script's run and its record are the chat's
// own object's; what happens to a script that a restart or the runtime
// cut short.

const idp = mockIdp();

const { newChat, heldChat } = chatsWith(idp);

/**
 * The Worker Loader, with each call of a sandbox it loads ended by the
 * runtime, as memory running out ends it.
 */
const stoppingLoader = (): WorkerLoader => {
  const loader = env.LOADER;
  return new Proxy(loader, {
    get: (target, property): unknown =>
      property === "get"
        ? (...args: Parameters<WorkerLoader["get"]>) =>
            new Proxy(target.get(...args), {
              get: (worker, name): unknown =>
                name === "getEntrypoint"
                  ? () => ({
                      execute: async () => {
                        await Promise.resolve();
                        throw new Error("Worker exceeded memory limit.");
                      },
                    })
                  : Reflect.get(worker, name),
            })
        : Reflect.get(target, property),
  });
};

describe("a script cut short", () => {
  it("is taken up again where it was once a restart of its chat's object cut it short: a finished call never runs again, the one under way is said to have been cut off, and the turn goes on", async () => {
    const { stub, chat, ask, holding, release } = await heldChat(
      `const before = (await tools.chatInfo()).chatId; ${heldCall}; return before === (await tools.chatInfo()).chatId;`
    );

    // The question's call breaks with the restart, or its Workspace asks
    // the turn again and hears its end: the turn goes on either way.
    const reply = ask("Look twice.").then(
      () => "settled",
      () => "settled"
    );
    await holding();
    // The chat's object dies, as a restart ends it: everything in flight
    // fails.
    await runInDurableObject(
      chatObjectOf(stub, chat.id),
      (_instance, state) => {
        state.abort("restart");
      }
    ).catch(() => "aborted");
    await release();
    await expect(reply).resolves.toBe("settled");
    // The heartbeat that takes a turn a restart cut short up again: a read
    // of what waits no longer opens the chat's run for nothing.
    await runDurableObjectAlarm(chatObjectOf(stub, chat.id));

    await vi.waitFor(
      async () => {
        await expect(codeResults(stub, chat.id)).resolves.toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const [result] = await codeResults(stub, chat.id);
    const { error = "" } = readResult(result?.text);
    const runs = await runRecords(stub, chat.id);
    expect({
      // The call the restart cut off may have run: never sent again
      // blindly, and the script hears so.
      cutOff: error.includes(
        "Tool connectionsCall was interrupted and may have partially run"
      ),
      // What it called before ran once, before the restart.
      before: error.includes("chatInfo (ok), connectionsCall (error)"),
      // Its run is the one it opened, taken up again.
      runs: runs.map(({ status }) => status),
    }).toStrictEqual({ cutOff: true, before: true, runs: ["threw"] });
  });

  it("records a script whose sandbox the runtime stopped as crashed, and the turn goes on", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep("return 1;"),
      says("Done.")
    );
    const restore = await setObjectEnv(chatObjectOf(stub, chat.id), {
      LOADER: stoppingLoader(),
    });
    try {
      await expect(ask("Run it.")).resolves.toMatchObject({
        outcome: "answered",
      });
    } finally {
      await restore();
    }
    await expect(codeStatuses(stub, chat.id)).resolves.toStrictEqual([
      "crashed",
    ]);
  });
});
