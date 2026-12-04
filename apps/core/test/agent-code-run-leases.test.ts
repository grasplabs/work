import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { agentErrors } from "@grasp-os/shared/agent";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { describe, expect, it, vi } from "vite-plus/test";

import { codeRuntime, sourceHash } from "../src/code-mode.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import {
  callsInto,
  chatObjectOf,
  chatOf,
  codeResults,
  codeStatuses,
  codeStep,
  says,
  setObjectEnv,
  testRunOpening,
  turnEnded,
} from "./agent-chat.ts";
import {
  chatsWith,
  refusalsIn,
  revokedRow,
  runRecords,
  toolCallIds,
  withRevocationReads,
} from "./agent-code-runs.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).

const idp = mockIdp();

const { newChat } = chatsWith(idp);

describe("chat agent code run leases", () => {
  it("keeps a record of every run: its call, its module's hash, the agent and runtime it ran on, and how it ended", async () => {
    const code = "export default async () => 6 * 7;";
    const { stub, chat, ask } = await newChat(codeStep(code), says("42."));

    await ask("What is 6 * 7?");

    const [record] = await runRecords(stub, chat.id);
    const [toolCallId] = await toolCallIds(stub, chat.id);
    expect({ ...record, id: typeof record?.id }).toStrictEqual({
      id: "string",
      tool_call_id: toolCallId,
      source_hash: await sourceHash(code),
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
    // What a write asks right before it lands (agent-scope.ts,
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
    // Long enough that the revoke always comes first, however slow the
    // runner: the revoke closes the run, not the wait.
    const { stub, chat, agent, ask } = await newChat(
      codeStep(
        "export default async (self, env) => { await env.chat.info(); await new Promise((settle) => setTimeout(settle, 5_000)); try { await env.chat.info(); return 'answered'; } catch (error) { return String(error.message); } };"
      ),
      says("Done.")
    );
    const permission = await requestGranted(idp, admin, {
      subject: agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "HANDBOOK",
    });

    const reply = ask("Look twice.");
    await vi.waitFor(
      async () => {
        await expect(
          runRecords(stub, chat.id).then((records) => records.length)
        ).resolves.toBe(1);
      },
      { timeout: 10_000 }
    );
    await admin.api.permissions.revoke(permission);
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
    const { stub, chat, agent, ask } = await newChat(
      codeStep(
        "export default async (self, env) => { const files = await env.chat.files(); await new Promise((settle) => setTimeout(settle, 3_000)); console.log('leaked', files.length); return 'read before the revoke'; };"
      ),
      says("Done.")
    );
    const permission = await requestGranted(idp, admin, {
      subject: agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "HANDBOOK",
    });

    const reply = ask("Look once.");
    // Revoked once the code's one call was answered, so it calls nothing
    // after: the run notices the revocation as it ends, not at a call.
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        expect(
          events.some(
            ({ action, detail }) =>
              action === "agent.call" &&
              detail.chat === chat.id &&
              detail.method === "chat.files" &&
              detail.outcome === "ok"
          )
        ).toBeTruthy();
      },
      { timeout: 10_000, interval: 50 }
    );
    await admin.api.permissions.revoke(permission);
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
    // Noticed at the line it logged, which comes before its end and is
    // checked before the run closes: once, there.
    await vi.waitFor(
      async () => {
        await expect(
          refusalsIn(chat.id, "agent.run_revoked")
        ).resolves.toStrictEqual([
          {
            method: "output",
            outcome: "refused",
            reason: "agent.run_revoked",
          },
        ]);
      },
      { timeout: 10_000, interval: 100 }
    );
  });

  it("leaves a run alone when what was revoked never gave it authority: a request never granted, or another chat's permission", async () => {
    const { stub, chat, agent, ask } = await newChat(
      codeStep(
        "export default async (self, env) => { await env.chat.info(); await new Promise((settle) => setTimeout(settle, 1_500)); return (await env.chat.info()).chatId; };"
      ),
      says("Done.")
    );

    const reply = ask("Look twice.");
    await vi.waitFor(
      async () => {
        await expect(
          runRecords(stub, chat.id).then((records) => records.length)
        ).resolves.toBe(1);
      },
      { timeout: 10_000 }
    );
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
      codeStep(
        "export default async () => { console.log('read'); return 'secret'; };"
      ),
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

  it("declines what a run held for its person when its end can't read revocations, and records the run as unchecked", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const chat = await chatOf(
      person.userId,
      codeStep(
        `export default async (self, env) => { const { pending } = await env.connections.call("MAIL", "mail.send", { to: "ben@acme.test", subject: "One" }); try { await env.connections.call("MAIL", "mail.search", { query: "hold-reply" }); } catch {} return pending?.id ?? null; };`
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
          await vi.waitFor(
            async () => {
              await expect(mail.holding()).resolves.toBeTruthy();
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
    expect({
      entered,
      // Withheld as a revoked run is: nothing of it handed on.
      statuses: await codeStatuses(chat.stub, chat.chat.id),
      sent: await mail.did(),
      // Nothing left waiting for the person with no step behind it.
      waiting: waiting.map(({ action }) => action),
    }).toStrictEqual({
      entered: ["send"],
      statuses: ["revoked"],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
    await vi.waitFor(async () => {
      await expect(
        refusalsIn(chat.chat.id, "agent.turn_unchecked")
      ).resolves.toContainEqual({
        method: "executeCode",
        outcome: "failed",
        reason: "agent.turn_unchecked",
      });
    });
  });

  it("admits nothing a run does while its end reads revocations", async () => {
    // The run ends at its wall clock while its code still waits; the code
    // calls during the slow read of revocations that follows.
    const { stub, chat, ask } = await newChat(
      codeStep(
        "export default async (self, env) => { await new Promise((settle) => setTimeout(settle, 1_300)); await env.chat.files(); };"
      ),
      says("Done.")
    );
    await setObjectEnv(stub, { CODE_RUN_TIMEOUT_MS: "1000" });
    try {
      await withRevocationReads(
        chatObjectOf(stub, chat.id),
        async () => {
          await scheduler.wait(2000);
        },
        async () => {
          await ask("Wait, then look.");
        }
      );
    } finally {
      await setObjectEnv(stub, { CODE_RUN_TIMEOUT_MS: "" });
    }

    await vi.waitFor(
      async () => {
        await expect(
          refusalsIn(chat.id, "agent.run_ended")
        ).resolves.toStrictEqual([
          {
            method: "chat.files",
            outcome: "refused",
            reason: "agent.run_ended",
          },
        ]);
      },
      { timeout: 10_000, interval: 100 }
    );
    await expect(codeStatuses(stub, chat.id)).resolves.toStrictEqual([
      "wall_expired",
    ]);
  });
});
