import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { agentErrors } from "@grasp-os/shared/agent";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { codeRuntime } from "../src/chat/assistant/code-mode.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import {
  callsInto,
  chatObjectOf,
  chatOf,
  codeResults,
  codeStatuses,
  codeStep,
  conversationIn,
  decidedNotes,
  heldStepIn,
  says,
  setObjectEnv,
  stepDescription,
  testRunOpening,
  turnEnded,
} from "./agent-chat.ts";
import {
  chatsWith,
  heldCall,
  refusalsIn,
  revokedRow,
  runRecords,
  toolCallIds,
  withRevocationReads,
} from "./agent-code-runs.ts";
import { requestGranted, revokedUntold } from "./apps.ts";
import { heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).

const idp = mockIdp();

const { newChat, heldChat } = chatsWith(idp);

/** Connect, as the chat's object reaches it, that can't be reached to decline a held call. */
const declineUnreachable = (connect: Env["CONNECT"]): Env["CONNECT"] =>
  new Proxy(connect, {
    get: (target, name): unknown => {
      if (name === "declineUnwaited") {
        return async (): Promise<never> => {
          await Promise.resolve();
          throw new Error("Connect is out of reach");
        };
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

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

describe("chat agent code run leases", () => {
  it("keeps a record of every run: its call, its module's hash, the agent and runtime it ran on, and how it ended", async () => {
    // The script as the model wrote it, the line that says what it does
    // first (`codeStep`).
    const code = `// ${stepDescription}\nreturn 6 * 7;`;
    const { stub, chat, ask } = await newChat(
      codeStep("return 6 * 7;"),
      says("42.")
    );

    await ask("What is 6 * 7?");

    const [record] = await runRecords(stub, chat.id);
    const [toolCallId] = await toolCallIds(stub, chat.id);
    expect({ ...record, id: typeof record?.id }).toStrictEqual({
      id: "string",
      tool_call_id: toolCallId,
      source_hash: await sha256Hex(code),
      source_chars: code.length,
      agent: `@earendil-works/pi-durable@${piDurable.version}`,
      compatibility_date: "2026-09-15",
      // Plain workerd doesn't enforce the isolate's CPU limit, and the
      // record says so rather than claim it.
      runtime: "workerd",
      cpu_limit: "cpu_limit_unsupported",
      status: "completed",
    });
  });

  it("admits no write of a run whose lease closed, whatever it writes", async () => {
    const { stub, chat, personId } = await newChat();
    const object = chatObjectOf(stub, chat.id);
    // What a write asks right before it lands (chat/assistant/scope.ts,
    // `admitEffect`): an App's draft, which lives in core's database, too.
    const admitted = async (runId: string) => {
      const { call } = await object.admitFromCodeRun(personId, runId);
      return call;
    };

    // Open: admitted. Ended (completed, cancelled, timed out): refused.
    const ended = await object.openCodeRun(
      personId,
      crypto.randomUUID(),
      testRunOpening
    );
    const first = await admitted(ended);
    await object.endTurnRun(personId, ended, "wall_expired");
    // Revoked while open: refused as revoked, however it then ends.
    const revoked = await object.openCodeRun(
      personId,
      crypto.randomUUID(),
      testRunOpening
    );
    await object.revokeCodeRun(personId, revoked);

    expect({
      first,
      afterEnd: await admitted(ended),
      afterRevoke: await admitted(revoked),
      unknownRun: await admitted(crypto.randomUUID()),
      ending: await object
        .endTurnRun(personId, revoked, "completed")
        .then(({ status }) => status),
    }).toStrictEqual({
      first: "open",
      afterEnd: "ended",
      afterRevoke: "revoked",
      unknownRun: "ended",
      ending: "revoked",
    });
    await expect(
      runRecords(stub, chat.id).then((records) =>
        records.map(({ status }) => status)
      )
    ).resolves.toStrictEqual(["wall_expired", "revoked"]);
  });

  it("closes a run's lease when a permission of its agent is revoked while it runs, and admits nothing after", async () => {
    const admin = await signedInApi(idp, "admin");
    const { id: app } = await admin.api.apps.create({
      name: `Handbook ${crypto.randomUUID()}`,
    });
    // Held on a call of its own until the revoke came: the revoke closes
    // the run, not the wait.
    const { stub, chat, agent, ask, holding, release } = await heldChat(
      `await tools.chatInfo(); ${heldCall}; try { await tools.chatInfo(); return 'answered'; } catch (error) { return String(error.message); }`
    );
    const permission = await requestGranted(idp, admin, {
      subject: agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "HANDBOOK",
    });

    const reply = ask("Look twice.");
    await holding();
    await admin.api.permissions.revoke(permission);
    await release();
    await reply;

    // What the code returned rests on what was revoked: not handed on.
    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      {
        isError: true,
        text: JSON.stringify({
          status: "revoked",
          error: agentErrors.create("agent.run_revoked").message,
        }),
      },
    ]);
    await expect(
      runRecords(stub, chat.id).then((records) =>
        records.map(({ status }) => status)
      )
    ).resolves.toStrictEqual(["revoked"]);
    await vi.waitFor(
      async () => {
        await expect(
          refusalsIn(chat.id, "agent.run_revoked")
        ).resolves.toStrictEqual([
          {
            method: "chat.info",
            outcome: "refused",
            reason: "agent.run_revoked",
          },
        ]);
      },
      { timeout: 10_000, interval: 100 }
    );
  });

  it("notices a revocation the code never called after: it ends revoked, and hands on neither its result nor its logs", async () => {
    const admin = await signedInApi(idp, "admin");
    const { id: app } = await admin.api.apps.create({
      name: `Handbook ${crypto.randomUUID()}`,
    });
    const { stub, chat, agent, ask, holding, release } = await heldChat(
      `const files = await tools.chatFiles(); ${heldCall}; console.log('leaked', files.length); return 'read before the revoke';`
    );
    const permission = await requestGranted(idp, admin, {
      subject: agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "HANDBOOK",
    });

    const reply = ask("Look once.");
    // Revoked while the script waits on its last call, so it calls nothing
    // after: the run notices the revocation as it ends, not at a call.
    await holding();
    await admin.api.permissions.revoke(permission);
    await release();
    await reply;

    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      {
        isError: true,
        text: JSON.stringify({
          status: "revoked",
          error: agentErrors.create("agent.run_revoked").message,
        }),
      },
    ]);
    await expect(
      runRecords(stub, chat.id).then((records) =>
        records.map(({ status }) => status)
      )
    ).resolves.toStrictEqual(["revoked"]);
    // Noticed as the run ends: once, there.
    await vi.waitFor(
      async () => {
        await expect(
          refusalsIn(chat.id, "agent.run_revoked")
        ).resolves.toStrictEqual([
          {
            method: "codemode",
            outcome: "refused",
            reason: "agent.run_revoked",
          },
        ]);
      },
      { timeout: 10_000, interval: 100 }
    );
  });

  it("leaves a run alone when what was revoked never gave it authority: a request never granted, or another chat's permission", async () => {
    const { stub, chat, agent, ask, holding, release } = await heldChat(
      `await tools.chatInfo(); ${heldCall}; return (await tools.chatInfo()).chatId;`
    );

    const reply = ask("Look twice.");
    await holding();
    // As a person declining the chat's request stores it, and as a
    // revocation in another of the agent's chats does.
    const workspaceId = personalWorkspaceId(chat.personId);
    await revokedRow(agent.agentId, {
      granted: false,
      chat: { workspaceId, chatId: chat.id },
    });
    await revokedRow(agent.agentId, {
      granted: true,
      chat: { workspaceId, chatId: chatIdSchema.parse(crypto.randomUUID()) },
    });
    await release();
    await reply;

    await expect(codeStatuses(stub, chat.id)).resolves.toStrictEqual([
      "completed",
    ]);
    await expect(
      refusalsIn(chat.id, "agent.run_revoked")
    ).resolves.toStrictEqual([]);
  });

  it("takes a CPU limit as enforced only where the deployment says it runs on Cloudflare", () => {
    expect(
      [undefined, "workerd", "Cloudflare", "cloudflare"].map(
        (profile) =>
          codeRuntime(profile === undefined ? {} : { RUNTIME_PROFILE: profile })
            .cpuLimit
      )
    ).toStrictEqual([
      "cpu_limit_unsupported",
      "cpu_limit_unsupported",
      "cpu_limit_unsupported",
      "enforced",
    ]);
  });

  it("closes a run's lease as it ends whatever the revocation read does, and withholds its result when the read fails", async () => {
    const { stub, chat, personId, ask } = await newChat(
      codeStep("console.log('read'); return 'secret';"),
      says("Done.")
    );

    await withRevocationReads(
      chatObjectOf(stub, chat.id),
      async () => {
        await Promise.resolve();
        throw new Error("D1 is down for a moment");
      },
      async () => {
        await ask("Return it.");
      }
    );

    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      {
        isError: true,
        text: JSON.stringify({
          status: "revoked",
          error: agentErrors.create("agent.run_revoked").message,
        }),
      },
    ]);
    const [record] = await runRecords(stub, chat.id);
    expect(record?.status).toBe("revoked");
    const { call } = await chatObjectOf(stub, chat.id).admitFromCodeRun(
      personId,
      String(record?.id)
    );
    // Closed, as ended or, once the chat's guard withheld it first, as
    // revoked: nothing more of it is admitted either way.
    expect(["ended", "revoked"]).toContain(call);
  });

  it("ends a run that held a change for its person as revoked when a permission it ran on is revoked before it ends: the change dropped, nothing waits behind it, and the turn stopped as revoked, as any whose permission went", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const chat = await chatOf(
      person.userId,
      codeStep(
        // The send held for the person, and a search under way beside it.
        `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "One" } }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold-reply" } }).catch(() => null)]); return pending?.id ?? null;`
      ),
      says("I can't send it any more.")
    );
    const permission = await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send", "mail.search"],
      binding: "MAIL",
    });

    const asked = outcome(chat.ask("Send Ben the mail, then find his reply."));
    // The send waits for the person, and the search is at the mail server.
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
        // As connect holds it: the Inbox lists it only once its run parks.
        await expect(heldFor(person, "grasp")).resolves.toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    await admin.api.permissions.revoke(permission);
    await mail.release();
    const stopped = await asked;
    await turnEnded(chat);
    const object = chatObjectOf(chat.stub, chat.chat.id);
    // What the page shows after the thread: why it stopped, and Continue,
    // as for any turn a revocation stopped.
    const shown = await runInDurableObject(object, (instance) => {
      const { stopped: why, cutOff } = conversationIn(instance).shown;
      return { stopped: why?.code ?? null, cutOff };
    });
    const requests = chat.provider.requests.length;
    // Asked again, the model reads only the step's revoked result, never
    // a note of the change the revoke dropped.
    await chat.ask("Did it go?");
    const next = JSON.stringify(chat.provider.requests.at(-1)?.body);

    expect({
      // Nothing left for its person to decide, the run that would have
      // waited on it stops as revoked, which says why: the model is asked
      // nothing after the step.
      stopped,
      shown,
      requests,
      revokedResult: next.includes(
        JSON.stringify(agentErrors.create("agent.run_revoked").message).slice(
          1,
          -1
        )
      ),
      statuses: await codeStatuses(chat.stub, chat.chat.id),
      sent: await mail.did(),
      // Nothing left waiting for the person: the revoke dropped the change
      // made under it. No card, and the agent hears nothing of it.
      waiting: await inboxHeld(person),
      step: await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      ),
      notes: decidedNotes(chat.provider),
    }).toStrictEqual({
      stopped: "agent.history_revoked",
      shown: { stopped: "agent.history_revoked", cutOff: true },
      requests: 1,
      revokedResult: true,
      statuses: ["revoked"],
      sent: { calls: 0, sent: [] },
      waiting: [],
      step: null,
      notes: [],
    });
    await vi.waitFor(async () => {
      await expect(
        refusalsIn(chat.chat.id, "agent.run_revoked")
      ).resolves.toContainEqual({
        method: "codemode",
        outcome: "refused",
        reason: "agent.run_revoked",
      });
    });
  });

  it("stops a run that held a change for its person as revoked when a permission it ran on is revoked before it ends, though connect can't be reached to decline the change as it stops: declined at its next check, never listed or sent", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const chat = await chatOf(
      person.userId,
      codeStep(
        // The send held for the person, and a search under way beside it.
        `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "One" } }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold-reply" } }).catch(() => null)]); return pending?.id ?? null;`
      ),
      says("Not reached.")
    );
    const permission = await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send", "mail.search"],
      binding: "MAIL",
    });
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CONNECT: declineUnreachable(env.CONNECT),
    });
    let stopped: string;
    try {
      const asked = outcome(
        chat.ask("Send Ben the mail, then find his reply.")
      );
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
          // As connect holds it: the Inbox lists it only once its run parks.
          await expect(heldFor(person, "grasp")).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      await revokedUntold(permission);
      await mail.release();
      stopped = await asked;
    } finally {
      await restore();
    }
    // Still waiting in connect while it couldn't be reached; the Inbox
    // check then declines it before listing.
    const beforeInbox = await heldFor(person, "grasp");
    const waiting = await inboxHeld(person);
    const held = await heldFor(person, "grasp");

    expect({
      stopped,
      beforeInbox: beforeInbox.length,
      held: held.length,
      requests: chat.provider.requests.length,
      statuses: await codeStatuses(chat.stub, chat.chat.id),
      sent: await mail.did(),
      waiting: waiting.map(({ action }) => action),
      notes: decidedNotes(chat.provider),
    }).toStrictEqual({
      stopped: "agent.history_revoked",
      beforeInbox: 1,
      held: 0,
      requests: 1,
      statuses: ["revoked"],
      sent: { calls: 0, sent: [] },
      waiting: [],
      notes: [],
    });
    await turnEnded(chat);
  });

  it("declines what a run held for its person when its end can't read revocations, and records the run as unchecked", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const chat = await chatOf(
      person.userId,
      codeStep(
        // The send held for the person, and a search under way beside it:
        // the run waits on the send while the search still runs.
        `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "One" } }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold-reply" } }).catch(() => null)]); return pending?.id ?? null;`
      ),
      says("Done.")
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send", "mail.search"],
      binding: "MAIL",
    });
    let failing = false;
    let entered: string[] = [];
    await withRevocationReads(
      chatObjectOf(chat.stub, chat.chat.id),
      async () => {
        await Promise.resolve();
        if (failing) {
          throw new Error("D1 is down for a moment");
        }
      },
      async () => {
        // Each call into the chat's own object through a stub meanwhile:
        // the held call, kept with its run, is kept in process too.
        entered = await callsInto(chat.id, chat.chat.id, async () => {
          const asked = outcome(
            chat.ask("Send Ben the mail, then find his reply.")
          );
          // The send waits for the person, and the search is at the mail
          // server.
          await vi.waitFor(
            async () => {
              await expect(mail.holding()).resolves.toBeTruthy();
              // As connect holds it: the Inbox lists it only once its run parks.
              await expect(heldFor(person, "grasp")).resolves.toHaveLength(1);
            },
            { timeout: 20_000, interval: 50 }
          );
          // The run's end reads revocations, and can't.
          failing = true;
          await mail.release();
          await asked;
        });
        await turnEnded(chat);
      }
    );

    const waiting = await inboxHeld(person);
    const [turn] = await turnRecordsOf(chat.chat.id, 1);
    // What the page shows after it: why it stopped.
    const shown = await runInDurableObject(
      chatObjectOf(chat.stub, chat.chat.id),
      (instance) => conversationIn(instance).shown.stopped?.code ?? null
    );
    expect({
      // Its turn stops as one whose check couldn't run, which says so: not
      // as one that used what its person may no longer use.
      shown,
      code: turn?.code,
      // Kept in process, never through a stub of the chat's own object.
      keptThroughStub: entered.includes("keepHeld"),
      // Withheld as a revoked run is: nothing of it handed on.
      statuses: await codeStatuses(chat.stub, chat.chat.id),
      sent: await mail.did(),
      // Nothing left waiting for the person with no step behind it.
      waiting: waiting.map(({ action }) => action),
    }).toStrictEqual({
      shown: "agent.turn_unchecked",
      code: "unchecked",
      keptThroughStub: false,
      statuses: ["revoked"],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
    await vi.waitFor(async () => {
      await expect(
        refusalsIn(chat.chat.id, "agent.turn_unchecked")
      ).resolves.toContainEqual({
        method: "codemode",
        outcome: "failed",
        reason: "agent.turn_unchecked",
      });
    });
  });

  it("admits nothing a run does while its end reads revocations", async () => {
    // The script's call waits at its own read of revocations until the
    // run ends at its wall clock; the run's end then holds its read of
    // revocations until the call was refused, so the call goes on while
    // that read is under way.
    const chat = await heldChat(`${heldCall}; return "late";`);
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CODE_RUN_TIMEOUT_MS: "1000",
    });
    // Read by the test and the object as each waits, never resolved
    // across them: what the object resolves goes on in the object's I/O.
    let callHeld = false;
    let endReading = false;
    let refused = false;
    try {
      await withRevocationReads(
        chatObjectOf(chat.stub, chat.chat.id),
        async () => {
          // The recall before the question ends its run before the model
          // is asked: only the step's reads are held.
          if (chat.provider.requests.length === 0) {
            return;
          }
          if (!callHeld) {
            callHeld = true;
            await until(() => endReading);
          } else if (!endReading) {
            endReading = true;
            await until(() => refused);
          }
        },
        async () => {
          const reply = chat.ask("Look, then wait.");
          await vi.waitFor(
            async () => {
              await expect(
                refusalsIn(chat.chat.id, "agent.run_ended")
              ).resolves.toHaveLength(1);
            },
            { timeout: 20_000, interval: 100 }
          );
          refused = true;
          await reply;
        }
      );
    } finally {
      refused = true;
      endReading = true;
      await restore();
      await chat.release();
    }

    await expect(
      refusalsIn(chat.chat.id, "agent.run_ended")
    ).resolves.toStrictEqual([
      {
        method: "connections.call",
        outcome: "refused",
        reason: "agent.run_ended",
      },
    ]);
    await expect(codeStatuses(chat.stub, chat.chat.id)).resolves.toStrictEqual([
      "wall_expired",
    ]);
  });
});
