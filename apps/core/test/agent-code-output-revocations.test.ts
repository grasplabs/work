import { describe, expect, it, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  says,
} from "./agent-chat.ts";
import {
  chatsWith,
  refusalsIn,
  watchOutput,
  withRevocationReads,
} from "./agent-code-runs.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { signedInWithRole } from "./sign-in.ts";
import { teamsConversationOf, conversationTurn } from "./teams-door.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).

const idp = mockIdp();

const { newChat, grantedChat } = chatsWith(idp);

describe("chat agent code output", () => {
  it("streams nothing a run logs after a revocation, even with no call to notice it", async () => {
    const { stub, chat, personId, ask, revoke } = await grantedChat(
      "export default async () => { console.log('before'); await new Promise((settle) => setTimeout(settle, 2_500)); console.log('after the revoke'); await new Promise((settle) => setTimeout(settle, 2_500)); return 'done'; };"
    );
    const { seen, latest } = await watchOutput(stub, chat.id, personId);

    const reply = ask("Log it.");
    await vi.waitFor(
      () => {
        expect(latest()?.text).toBe("before");
      },
      { timeout: 10_000, interval: 50 }
    );
    await revoke();
    await reply;

    expect(
      seen.some(
        ({ output }) => output?.text.includes("after the revoke") === true
      )
    ).toBeFalsy();
    await expect(codeStatuses(stub, chat.id)).resolves.toStrictEqual([
      "revoked",
    ]);
    expect(seen.at(-1)?.output ?? null).toBeNull();
  });

  it("drops what a run showed once a call of its finds a revocation", async () => {
    const { stub, chat, personId, ask, revoke } = await grantedChat(
      "export default async (self, env) => { console.log('shown'); await new Promise((settle) => setTimeout(settle, 2_500)); try { await env.chat.info(); } catch {} await new Promise((settle) => setTimeout(settle, 1_000)); return 'done'; };"
    );
    const { seen, latest } = await watchOutput(stub, chat.id, personId);

    const reply = ask("Log, then look.");
    await vi.waitFor(
      () => {
        expect(latest()?.text).toBe("shown");
      },
      { timeout: 10_000, interval: 50 }
    );
    await revoke();
    await reply;

    // Gone before the step's result came: with the refused call, not after.
    // (The recall before the question carries a result of its own first.)
    const shownAt = seen.findIndex(({ output }) => output?.text === "shown");
    const resultAt = seen.findIndex(({ result }, at) => result && at > shownAt);
    expect(
      seen.slice(shownAt, resultAt).some(({ output }) => output === null)
    ).toBeTruthy();
  });

  it("shows nothing of a run whose revocation read fails, hands nothing of it on, and records it as unchecked, never as a revocation", async () => {
    const { stub, chat, personId, ask } = await newChat(
      codeStep(
        "export default async () => { console.log('read'); await new Promise((settle) => setTimeout(settle, 1_500)); return 'secret'; };"
      ),
      says("Done.")
    );
    const { seen } = await watchOutput(stub, chat.id, personId);

    await withRevocationReads(
      chatObjectOf(stub, chat.id),
      async () => {
        await Promise.resolve();
        throw new Error("D1 is down for a moment");
      },
      async () => {
        await ask("Log it.");
      }
    );

    const [result] = await codeResults(stub, chat.id);
    expect({
      shown: seen.some(({ output }) => output !== null),
      // Withheld as a revoked run is: nothing of what it returned.
      statuses: await codeStatuses(stub, chat.id),
      result: {
        isError: result?.isError,
        handedOn: result?.text.includes("secret"),
      },
    }).toStrictEqual({
      shown: false,
      statuses: ["revoked"],
      result: { isError: true, handedOn: false },
    });
    await vi.waitFor(
      async () => {
        const unchecked = await refusalsIn(chat.id, "agent.turn_unchecked");
        expect(
          unchecked.toSorted((a, b) =>
            String(a.method).localeCompare(String(b.method))
          )
        ).toStrictEqual([
          // The recall before the question, which records its own end too.
          {
            method: "brain.recall",
            outcome: "failed",
            reason: "agent.turn_unchecked",
          },
          // It, a run of the chat's too, and the code step: each run's end.
          {
            method: "executeCode",
            outcome: "failed",
            reason: "agent.turn_unchecked",
          },
          {
            method: "executeCode",
            outcome: "failed",
            reason: "agent.turn_unchecked",
          },
        ]);
      },
      { timeout: 10_000, interval: 100 }
    );
    await expect(
      refusalsIn(chat.id, "agent.run_revoked")
    ).resolves.toStrictEqual([]);
  });

  it("names the chat platform a chat came through in the record of a run it withheld unchecked", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const agentId = chatAgentId;
    const teams = await teamsConversationOf(userId);
    await fakeProvider(
      codeStep(
        "export default async () => { console.log('read'); await new Promise((settle) => setTimeout(settle, 1_500)); return 'secret'; };"
      ),
      says("Done.")
    );

    await withRevocationReads(
      teams.object,
      async () => {
        await Promise.resolve();
        throw new Error("D1 is down for a moment");
      },
      async () => {
        await conversationTurn(
          userId,
          "Log it.",
          { kind: "direct" },
          teams.conversation
        );
      }
    );

    await vi.waitFor(
      async () => {
        const events = await allEvents();
        const withheld = events.filter(
          ({ action, detail }) =>
            action === "agent.call" &&
            detail.chat === teams.chatId &&
            detail.reason === "agent.turn_unchecked"
        );
        expect(withheld.length).toBeGreaterThan(0);
        expect(
          new Set(withheld.map(({ actor }) => JSON.stringify(actor)))
        ).toStrictEqual(
          new Set([
            JSON.stringify({
              type: "agent",
              agentId,
              onBehalfOf: userId,
              via: "teams",
            }),
          ])
        );
      },
      { timeout: 10_000, interval: 100 }
    );
  });

  it("holds a line until a revocation read begun after it finds none, however slow", async () => {
    const { stub, chat, personId, ask } = await newChat(
      codeStep(
        "export default async () => { console.log('held'); await new Promise((settle) => setTimeout(settle, 1_000)); return 'done'; };"
      ),
      says("Done.")
    );
    const { seen } = await watchOutput(stub, chat.id, personId);

    // Every read takes longer than the run: the line is never shown before
    // the step's result, which shows it.
    await withRevocationReads(
      chatObjectOf(stub, chat.id),
      async () => {
        await scheduler.wait(3000);
      },
      async () => {
        await ask("Log it.");
      }
    );

    expect(seen.some(({ output }) => output !== null)).toBeFalsy();
    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      {
        isError: false,
        text: JSON.stringify({ logs: ["held"], returned: "done" }),
      },
    ]);
  });
});
