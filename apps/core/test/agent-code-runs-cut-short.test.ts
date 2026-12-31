import type { StorageWrite } from "@earendil-works/pi-durable";
import { agentErrors } from "@grasp-os/shared/agent";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { withheldResult } from "../src/chat/assistant/agent.ts";
import { piTablePrefix } from "../src/chat/entries.ts";
import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  pausedReply,
  readResult,
  says,
  setObjectEnv,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import {
  chatsWith,
  heldCall,
  revokedRow,
  runRecords,
  withRevocationReads,
} from "./agent-code-runs.ts";
import { withHostedHarness } from "./chat-harness-host.ts";
import type { HostGates } from "./chat-harness-host.ts";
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
    const reply = ask("Look twice.")
      .then(() => "settled")
      .catch(() => "settled");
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

    // Taken up as the object wakes, well before its heartbeat a minute on.
    await vi.waitFor(
      async () => {
        await expect(codeResults(stub, chat.id)).resolves.toHaveLength(1);
      },
      { timeout: 15_000, interval: 50 }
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

/** A key the script builds as it runs, so its source never holds it. */
const builtKey = `AKIA${"Z".repeat(16)}`;

/** A script that prints and returns {@link builtKey}. */
const keyScript =
  'const key = ["AKIA", "Z".repeat(16)].join(""); console.log("the key is " + key); return key;';

type Chat = Awaited<ReturnType<ReturnType<typeof chatsWith>["newChat"]>>;

/**
 * The chat's step of `tool` (its code step by default) as the model reads
 * it, with the details kept beside it, and the run its record keeps of it
 * (never the recall's).
 */
const stepOf = async (chat: Chat, tool = "codemode") => {
  const messages = await transcript(chat.stub, chat.chat.id);
  // The recall before a question names its calls `recall_…`.
  const results = messages.flatMap((message) =>
    message.role === "toolResult" &&
    message.toolName === tool &&
    !message.toolCallId.startsWith("recall_")
      ? [message]
      : []
  );
  const runs = await runRecords(chat.stub, chat.chat.id);
  return {
    results: results.map((message) => ({
      text: message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(""),
      details: message.details,
    })),
    runs: runs.map(({ id, status }) => ({ id, status })),
  };
};

/**
 * How the chat's next question goes once its code step's run rests on a
 * source no check confirms (as chat-withheld tests make one): `withheld`
 * when the step's result, found by the run it names, is withheld from
 * the request; else how it ended.
 */
const withheldLater = async (chat: Chat, runId: unknown): Promise<string> => {
  await runInDurableObject(
    chatObjectOf(chat.stub, chat.chat.id),
    (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES (?, ?, NULL)",
        runId,
        "handbook"
      );
    }
  );
  const asked = await chat
    .ask("And now?")
    .then(() => "answered")
    .catch(String);
  return asked === "answered" &&
    JSON.stringify(chat.provider.requests.at(-1)?.body).includes(withheldResult)
    ? "withheld"
    : asked;
};

/**
 * Waits until `done` says so, polled: a test and an object can't settle
 * each other's promises.
 */
const until = async (done: () => boolean): Promise<void> => {
  while (!done()) {
    // oxlint-disable-next-line no-await-in-loop -- until it is done
    await scheduler.wait(20);
  }
};

/** A revocation of a permission the chat's agent held in this chat, now. */
const revokedNow = async (chat: Chat): Promise<void> => {
  await revokedRow(chat.agent.agentId, {
    granted: true,
    chat: { workspaceId: chat.id, chatId: chat.chat.id },
  });
};

/**
 * Asks the chat's agent to run its step, and restarts the chat's object
 * once the step's run closed, while its end still reads whether a
 * permission was revoked since it opened: before its result is kept.
 * With `revoke`, a permission is revoked just then.
 */
const restartedAsRunEnds = async (chat: Chat, revoke: boolean) => {
  // A stub of its own each time: one that saw the object restart is
  // broken for good.
  const object = () => chatObjectOf(chat.stub, chat.chat.id);
  // Read by the test and the object as each waits, never resolved across
  // them: what the object resolves goes on in the object's I/O.
  let reached = false;
  let restarted = false;
  await withRevocationReads(
    object,
    async () => {
      // The recall before the question ends its run before the model is
      // asked: only the step's run is held.
      if (restarted || chat.provider.requests.length === 0) {
        return;
      }
      reached = true;
      await until(() => restarted);
      throw new Error("The object restarted");
    },
    async () => {
      const reply = chat
        .ask("Run it.")
        .then(() => "settled")
        .catch(() => "settled");
      await vi.waitFor(
        () => {
          expect(reached).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      if (revoke) {
        await revokedNow(chat);
      }
      await runInDurableObject(object(), (_instance, state) => {
        state.abort("restart");
      }).catch(() => "aborted");
      restarted = true;
      await expect(reply).resolves.toBe("settled");
      await vi.waitFor(
        async () => {
          await expect(
            codeResults(chat.stub, chat.chat.id)
          ).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
    }
  );
};

/** Whether `batches` keep the result of a step of `tool`, as it settles. */
const keepsResultOf = (
  batches: readonly (readonly StorageWrite[])[],
  tool: string
): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "entry" &&
        (write.value.model ?? []).some(
          (message) =>
            message.role === "toolResult" && message.toolName === tool
        )
    )
  );

/**
 * Asks the chat's agent to run its step (of `tool`, its code step by
 * default), on a host of the test's, and restarts the chat's object once
 * the step's run ended and was recorded, as the commit that keeps its
 * result is about to be stored. With `revoke`, a permission is revoked as
 * the run ends, so it ends revoked.
 */
const restartedAsResultKept = async (
  chat: Chat,
  revoke: boolean,
  tool = "codemode"
): Promise<boolean> => {
  const gates: HostGates = {};
  return await withHostedHarness(
    chatObjectOf(chat.stub, chat.chat.id),
    chat.personId,
    gates,
    async (hosted) => {
      let restarted = false;
      let revoked = false;
      gates.endRun = async () => {
        // The recall before the question ends its run before the model is
        // asked: only the step's run ends revoked.
        if (revoke && !revoked && chat.provider.requests.length > 0) {
          revoked = true;
          await revokedNow(chat);
        }
      };
      gates.storing = (batches) => {
        if (!restarted && keepsResultOf(batches, tool)) {
          restarted = true;
          throw new Error("The object restarted");
        }
      };
      await hosted
        .harness()
        .run(await hosted.request("Run it."))
        .catch(() => "restarted");
      await hosted.reopen();
      await hosted.settled();
      // pi takes the step up again as it opens: until it answers.
      await vi.waitFor(
        () => {
          expect(
            hosted.sql
              .exec<{ answers: number }>(
                `SELECT count(*) AS answers FROM ${piTablePrefix}entries WHERE record LIKE '%"stopReason":"stop"%'`
              )
              .one().answers
          ).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 }
      );
      return restarted;
    }
  );
};

/** What the model reads of a run a revocation closed. */
const revokedText = JSON.stringify({
  status: "revoked",
  error: agentErrors.create("agent.run_revoked").message,
});

describe("a code step whose chat's object restarts after its run closed, before its result is kept", () => {
  it("hands on its result as described, redacted and with its run, when the restart cuts the run's end short", async () => {
    const chat = await newChat(
      codeStep(keyScript),
      says("Done."),
      says("Withheld now.")
    );

    await restartedAsRunEnds(chat, false);

    const { results, runs } = await stepOf(chat);
    const [result] = results;
    const [run] = runs;
    expect({
      key: result?.text.includes(builtKey),
      redacted: result?.text.includes("[redacted]"),
      details: result?.details,
      runs: runs.length,
      withheld: await withheldLater(chat, run?.id),
    }).toStrictEqual({
      key: false,
      redacted: true,
      details: { status: "completed", runId: run?.id },
      runs: 1,
      withheld: "withheld",
    });
  });

  it("withholds its result when a permission was revoked before the restart cut the run's end short", async () => {
    const chat = await newChat(
      codeStep(keyScript),
      says("Done."),
      says("Withheld now.")
    );

    await restartedAsRunEnds(chat, true);

    const { results, runs } = await stepOf(chat);
    const [run] = runs;
    expect({
      results,
      runs,
      withheld: await withheldLater(chat, run?.id),
    }).toStrictEqual({
      results: [
        { text: revokedText, details: { status: "revoked", runId: run?.id } },
      ],
      runs: [{ id: run?.id, status: "revoked" }],
      withheld: "withheld",
    });
  });

  it("hands on its result as described, redacted and with its run, when the restart comes as its result is kept", async () => {
    const chat = await newChat(
      codeStep(keyScript),
      says("Done."),
      says("Withheld now.")
    );

    const restarted = await restartedAsResultKept(chat, false);

    const { results, runs } = await stepOf(chat);
    const [result] = results;
    const [run] = runs;
    expect({
      restarted,
      key: result?.text.includes(builtKey),
      redacted: result?.text.includes("[redacted]"),
      details: result?.details,
      runs: runs.length,
      withheld: await withheldLater(chat, run?.id),
    }).toStrictEqual({
      restarted: true,
      key: false,
      redacted: true,
      details: { status: "completed", runId: run?.id },
      runs: 1,
      withheld: "withheld",
    });
  });

  it("withholds the result of a run that ended revoked when the restart comes as its result is kept", async () => {
    const chat = await newChat(
      codeStep(keyScript),
      says("Done."),
      says("Withheld now.")
    );

    const restarted = await restartedAsResultKept(chat, true);

    const { results, runs } = await stepOf(chat);
    const [run] = runs;
    expect({
      restarted,
      results,
      runs,
      withheld: await withheldLater(chat, run?.id),
    }).toStrictEqual({
      restarted: true,
      results: [
        { text: revokedText, details: { status: "revoked", runId: run?.id } },
      ],
      runs: [{ id: run?.id, status: "revoked" }],
      withheld: "withheld",
    });
  });

  it("withholds the result of a tool's own call that ended revoked, which pi answers as cut off when the restart comes as its result is kept", async () => {
    const chat = await newChat(
      toolStep("searchBrain", { question: "What do we charge?" }),
      says("Done."),
      says("Withheld now.")
    );

    const restarted = await restartedAsResultKept(chat, true, "searchBrain");

    const { results, runs } = await stepOf(chat, "searchBrain");
    const [run] = runs;
    expect({
      restarted,
      results,
      runs,
      withheld: await withheldLater(chat, run?.id),
    }).toStrictEqual({
      restarted: true,
      results: [
        { text: revokedText, details: { status: "revoked", runId: run?.id } },
      ],
      runs: [{ id: run?.id, status: "revoked" }],
      withheld: "withheld",
    });
  });
});

/** Whether `batches` keep that turn `turnId` was stopped (`StoppedDoc`). */
const keepsStopOf = (
  batches: readonly (readonly StorageWrite[])[],
  turnId: string
): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        (write.type === "document.create" ||
          write.type === "document.change") &&
        JSON.stringify(write).includes(`"turnId":"${turnId}"`)
    )
  );

describe("a turn its person stopped, whose chat's object restarted before the stop reached pi", () => {
  it("stays stopped as the object wakes: nothing of it is set up again, its request is never sent again, and the turn ends stopped", async () => {
    const cut = pausedReply(says("Never finished."), 1);
    const chat = await newChat(cut.reply, says("Never asked."));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const request = await hosted.request("Hi.");
        const running = hosted
          .harness()
          .run(request)
          .catch(() => "restarted");
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000, interval: 20 }
        );
        // The stop is kept, and the object restarts before it stops pi's
        // run: pi closes as the commit that keeps it is stored.
        let restarted = false;
        gates.stored = (batches) => {
          if (!restarted && keepsStopOf(batches, request.turnId)) {
            restarted = true;
            throw new Error("The object restarted");
          }
        };
        await hosted
          .harness()
          .abort(request.turnId)
          .catch(() => "restarted");
        cut.release();
        await running;
        // Each read of the turn's guard from here on: what sets the turn up
        // again, and what each of its requests asks first.
        let guarded = 0;
        gates.turnGuard = async () => {
          guarded += 1;
          await Promise.resolve();
        };
        await hosted.reopen();
        // Until the turn settled, however it ends.
        await vi.waitFor(
          () => {
            expect(hosted.harness().activeTurn()).toBeUndefined();
          },
          { timeout: 10_000, interval: 20 }
        );
        await hosted.settled();
        return {
          restarted,
          guarded,
          active: hosted.harness().activeTurn(),
          stopped: hosted.sql
            .exec<{ stopped: number }>(
              `SELECT count(*) AS stopped FROM ${piTablePrefix}entries WHERE json_extract(record, '$.kind') = 'grasp.stopped' OR record LIKE '%"stopReason":"aborted"%'`
            )
            .one().stopped,
        };
      }
    );

    expect({ ...seen, requests: chat.provider.requests.length }).toStrictEqual({
      restarted: true,
      // Nothing of it is set up again, nor asked for.
      guarded: 0,
      active: undefined,
      stopped: 1,
      requests: 1,
    });
  });
});
