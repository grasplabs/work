import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import { agentErrors } from "@grasp-os/shared/agent";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { apisFor } from "../src/agent-apis.ts";
import { callableBy } from "../src/agent-capabilities.ts";
import { codeLimits } from "../src/code-mode.ts";
import { codemodeRemote } from "../src/codemode/sandbox-host.ts";
import {
  codeResults,
  codeStatuses,
  codeStep,
  readResult,
  says,
} from "./agent-chat.ts";
import { chatsWith, refusalsIn } from "./agent-code-runs.ts";
import { mockIdp } from "./idp.ts";

// A chat's scripts, through the Workspace object, in pi's code mode: the
// loop, pi's sandbox in a Dynamic Worker kept per person through the real
// Loader, and the model gateway, all real (agent-chat.ts). What a script
// can reach, what ends it, and whose sandbox it runs in.

const idp = mockIdp();

const { newChat, runStep, runEnded } = chatsWith(idp);

/** `env.LOADER`, recording the name of each isolate it is asked for. */
const namingLoader = (): { loader: WorkerLoader; names: string[] } => {
  const names: string[] = [];
  const loader: WorkerLoader = {
    get: (name, getCode) => {
      names.push(name ?? "");
      return env.LOADER.get(name, getCode);
    },
    load: (code) => env.LOADER.load(code),
  };
  return { loader, names };
};

/** Runs `code` as `personId`'s script, straight through pi's own sandbox API. */
const ranAs = async (loader: WorkerLoader, personId: string, code: string) => {
  const sandbox = new RemoteCodemodeSandbox({
    remote: () =>
      codemodeRemote({ ...env, LOADER: loader }, personId, async () => {
        await Promise.resolve();
      }),
  });
  try {
    return await sandbox.execute(code);
  } finally {
    await sandbox.close();
  }
};

describe("a chat's script", () => {
  it("reaches no network, none of core's bindings and no env: only its tools", async () => {
    const result = await runStep(
      'return { fetch: typeof fetch, connect: typeof connect, env: typeof env, process: typeof process, require: typeof require, caches: typeof caches, WebSocket: typeof WebSocket, importScripts: typeof importScripts, imports: await (async () => { try { await import("cloudflare:workers"); return "imported"; } catch { return "refused"; } })() };'
    );

    expect(readResult(result?.text).returned).toStrictEqual({
      fetch: "undefined",
      connect: "undefined",
      env: "undefined",
      process: "undefined",
      require: "undefined",
      caches: "undefined",
      WebSocket: "undefined",
      importScripts: "undefined",
      imports: "refused",
    });
  });

  it("is offered every capability its chat's code may call, and nothing else", async () => {
    const result = await runStep(
      "return ALL_TOOLS.map(({ name }) => name).toSorted();"
    );

    expect(readResult(result?.text).returned).toStrictEqual(
      // A person's own chat in Grasp, in a turn that builds nothing.
      apisFor(false, false, false)
        .flatMap(({ capabilities }) =>
          capabilities
            .filter((each) => callableBy(each, "code"))
            .map(({ name }) => name)
        )
        .toSorted()
    );
  });

  it("reads an API's own instructions from its namespace, as the model is told it may", async () => {
    const result = await runStep(
      'return { namespace: await describeNamespace("connections") };'
    );
    const connections = apisFor(false, false, false).find(
      ({ name }) => name === "connections"
    );

    expect(JSON.stringify(readResult(result?.text).returned)).toContain(
      JSON.stringify(connections?.instructions ?? connections?.summary).slice(
        1,
        60
      )
    );
  });

  it("runs in a sandbox kept for its person alone: theirs again next time, never another person's", async () => {
    const { loader, names } = namingLoader();

    const ran = await Promise.all([
      ranAs(loader, "person-ann", "return 1 + 1;"),
      ranAs(loader, "person-ben", "return 2 + 2;"),
      ranAs(loader, "person-ann", "return 3 + 3;"),
    ]);

    const [ann, ben, annAgain] = names;
    expect({
      ran: ran.map((each) => (each.ok ? each.value : each.error.message)),
      ann: ann?.startsWith("codemode:person:person-ann\u0000"),
      ben: ben?.startsWith("codemode:person:person-ben\u0000"),
      apart: ann !== ben,
      again: annAgain === ann,
    }).toStrictEqual({
      ran: [2, 4, 6],
      ann: true,
      ben: true,
      apart: true,
      again: true,
    });
  });

  it("is ended when it computes without end, as one failed script, and the chat goes on", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep("while (true) {}"),
      says("That didn't finish.")
    );

    const reply = await ask("Loop.");

    const [result] = await codeResults(stub, chat.id);
    expect({
      outcome: reply.outcome,
      failed: result?.isError,
      status: await codeStatuses(stub, chat.id),
    }).toStrictEqual({
      outcome: "answered",
      failed: true,
      // Stopped by the sandbox's interrupt budget, which pi reports as
      // the script running out of time.
      status: ["wall_expired"],
    });
  });

  it("fails at once when it waits on what can never settle", async () => {
    const ended = await runEnded(
      "await new Promise(() => {}); return 'never';"
    );

    expect({
      failed: ended.isError,
      status: ended.status,
    }).toStrictEqual({ failed: true, status: "threw" });
  });

  it("is refused past the source a script may have, before it runs", async () => {
    const ended = await runEnded(
      `return ${JSON.stringify("x".repeat(codeLimits.sourceChars))};`
    );

    expect(ended.isError).toBeTruthy();
    expect(ended.text).toContain(`${codeLimits.sourceChars}`);
  });

  it("stops a run's calls at the most one run may make, and audits that once", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "let answered = 0; let refused = 0; let message; for (let i = 0; i < 150; i++) { try { await tools.chatInfo(); answered += 1; } catch (error) { refused += 1; message = String(error.message); } } return { answered, refused, message };"
      ),
      says("Done.")
    );

    await ask("Run it.");

    const [result] = await codeResults(stub, chat.id);
    expect(readResult(result?.text).returned).toStrictEqual({
      answered: codeLimits.subRequests,
      refused: 150 - codeLimits.subRequests,
      message: agentErrors.create("agent.run_calls_spent").message,
    });
    // Fifty refusals, one audit event.
    await expect(
      refusalsIn(chat.id, "agent.run_calls_spent")
    ).resolves.toStrictEqual([
      {
        method: "chat.info",
        outcome: "refused",
        reason: "agent.run_calls_spent",
      },
    ]);
  });
});
