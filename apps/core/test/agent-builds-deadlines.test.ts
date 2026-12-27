import { actorOf } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  appDraftedAt,
  draftOf,
  saveDraft,
} from "../src/apps/drafts/drafted.ts";
import { discardInObject } from "../src/apps/drafts/object-drafts.ts";
import {
  endedRefusals,
  gatedFilesDuring,
  idp,
  setUp,
  slowFilesDuring,
} from "./agent-builds-harness.ts";
import type { FilesGate } from "./agent-builds-harness.ts";
import {
  chatObjectOf,
  codeStatuses,
  codeStep,
  says,
  setObjectEnv,
  toolResults,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import { mockIdpWith } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";

// the `build` API in a chat's code: the chat's agent building Apps for its
// person in the App's shared draft, and repairing what its checks report.
// These tests start from the ways it can fail: the agent builds past what
// its person may do (an App they don't build, or any App for someone who
// doesn't build), or not at all for someone who does; the agent writes a
// workflow into an App, whose calls no admin approves binding by binding;
// the agent's draft and a builder's commits overwrite each other; a draft
// that doesn't pass reaches the App; and a repair loop that never ends.

mockIdpWith(idp);

describe("building Apps from a chat", { timeout: 120_000 }, () => {
  it("lands no draft write whose run ran out of time while it was under way, with no grant to revoke", async () => {
    const { chat, existing } = await setUp([]);
    // Over the draft's first revision, as a fresh draft is: the write is
    // the script's only call, so its read of the App's files is the one
    // the gate holds.
    await fakeProvider(
      codeStep(
        `await tools.buildWrite({ app: ${JSON.stringify(existing)}, changes: { "src/routes/late.tsx": "import { createFileRoute } from \\"@tanstack/react-router\\";\\nconst Page = () => null;\\n\\nexport const Route = createFileRoute(\\"/late\\")({ component: Page });\\n" }, revision: 0 });`
      ),
      says("It ran out of time.")
    );
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CODE_RUN_TIMEOUT_MS: "1000",
    });

    // The write is let in, then held at its read of the App's files until
    // its script has run out of time: refused as it commits.
    const gate: FilesGate = { reached: false, released: false };
    try {
      await gatedFilesDuring(
        (key) => key.startsWith(`apps/${existing}/trees/`),
        gate,
        async () => {
          const reply = chat.ask("Write it.");
          await vi.waitFor(
            async () => {
              expect(gate.reached).toBeTruthy();
              await expect(
                codeStatuses(chat.stub, chat.chat.id)
              ).resolves.toStrictEqual(["wall_expired"]);
            },
            { timeout: 15_000, interval: 50 }
          );
          gate.released = true;
          await reply;
        }
      );
    } finally {
      await restore();
    }

    await vi.waitFor(
      async () => {
        await expect(endedRefusals(chat.chat.id)).resolves.toStrictEqual([
          "build.write",
        ]);
      },
      { timeout: 15_000, interval: 100 }
    );
    await expect(draftOf(env, existing)).resolves.toStrictEqual({
      base: 1,
      changes: {},
      definition: null,
      revision: 0,
    });
  });

  it("lands no file write the person stopped while it was under way", async () => {
    const { chat, existing } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: {
          "src/routes/late.tsx": `import { createFileRoute } from "@tanstack/react-router";
const Page = () => null;

export const Route = createFileRoute("/late")({ component: Page });
`,
        },
      }),
      says("Never asked."),
    ]);

    // The write is let in at once, then waits on the App's files while the
    // person presses Stop: refused as it commits. The chat shows the
    // question, the recall before it (its call and result), then the call
    // under way.
    await slowFilesDuring(chat.stub, async () => {
      const reply = chat.ask("Write it.");
      await vi.waitFor(
        async () => {
          await expect(
            transcript(chat.stub, chat.chat.id)
          ).resolves.toHaveLength(4);
        },
        { timeout: 10_000 }
      );
      await chatObjectOf(chat.stub, chat.chat.id).cancel(chat.personId);
      await expect(reply).resolves.toMatchObject({ outcome: "cancelled" });
    });

    // Described from its run's record, as every result with a run is: how
    // the call ended, and what pi says of the stop.
    const [written] = await toolResults(chat.stub, chat.chat.id);
    expect([written?.tool, written?.isError, written?.text]).toStrictEqual([
      "writeFile",
      true,
      JSON.stringify({
        status: "cancelled",
        error: "Tool writeFile was aborted",
      }),
    ]);
    await vi.waitFor(async () => {
      await expect(
        runInDurableObject(
          chatObjectOf(chat.stub, chat.chat.id),
          (_instance, state) =>
            state.storage.sql
              .exec<{ status: string }>(
                // The write's run, never the recall's before the question.
                "SELECT status FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\'"
              )
              .toArray()
              .map(({ status }) => status)
        )
      ).resolves.toStrictEqual(["cancelled"]);
    });
    // pi's result doesn't wait for the call: the write is refused as it
    // commits, after it.
    await vi.waitFor(
      async () => {
        await expect(endedRefusals(chat.chat.id)).resolves.toStrictEqual([
          "build.write",
        ]);
      },
      { timeout: 15_000, interval: 100 }
    );
    await expect(draftOf(env, existing)).resolves.toStrictEqual({
      base: 1,
      changes: {},
      definition: null,
      revision: 0,
    });
  });

  it("lands a draft write only over the revision it read, and keeps its revisions going when its changes are all gone", async () => {
    const { builder, existing } = await setUp([]);
    const writer = {
      by: {
        userId: builder.userId,
        role: "builder" as const,
        teams: [],
        staff: false,
        actor: actorOf({ userId: builder.userId, staff: false }),
      },
      detail: {},
    };
    const written = async (
      revision: number,
      changes: Record<string, string | null>
    ) =>
      await saveDraft(env, existing, revision, { changes }, writer)
        .then(() => "written")
        .catch((error: unknown) => draftErrors.codeOf(error));

    const outcomes = [
      await written(0, { "a.md": "a" }),
      // Another write read revision 0 too, and lost.
      await written(0, { "a.md": "b" }),
      // Its only change written back as the base has it: none left.
      await written(1, { "a.md": null }),
      // A write that read the draft before a discard lands on nothing.
      await discardInObject(await appDraftedAt(env, existing), writer.by, 2)
        .then(() => "discarded")
        .catch((error: unknown) => draftErrors.codeOf(error)),
      await written(2, { "b.md": "b" }),
      await written(3, { "c.md": "c" }),
    ];

    expect({
      outcomes,
      draft: await draftOf(env, existing),
    }).toStrictEqual({
      outcomes: [
        "written",
        "draft.conflict",
        "written",
        "discarded",
        "draft.conflict",
        "written",
      ],
      draft: {
        base: 1,
        changes: { "c.md": "c" },
        definition: null,
        revision: 4,
      },
    });
  });
});
