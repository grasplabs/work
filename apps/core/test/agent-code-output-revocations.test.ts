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

const { newChat } = chatsWith(idp);

describe("chat agent code output", () => {
  it("hands nothing on of a run whose revocation read fails, and records it as unchecked, never as a revocation", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "export default async () => { console.log('read'); await scheduler.wait(1_500); return 'secret'; };"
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
        await ask("Log it.");
      }
    );

    const [result] = await codeResults(stub, chat.id);
    expect({
      // Withheld as a revoked run is: nothing of what it returned.
      statuses: await codeStatuses(stub, chat.id),
      result: {
        isError: result?.isError,
        handedOn: result?.text.includes("secret"),
      },
    }).toStrictEqual({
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
        "export default async () => { console.log('read'); await scheduler.wait(1_500); return 'secret'; };"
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
});
