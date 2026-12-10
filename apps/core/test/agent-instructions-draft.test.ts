import { agentJobMax } from "@grasp-os/shared/agents";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { agentInstructionsDraftPurpose } from "../src/agent-instructions-draft.ts";
import { modelUsage } from "../src/db/core/schema.ts";
import { says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// Write with AI on an agent's Instructions (agent-instructions-draft.ts):
// rough notes, the agent's name and its apps' names, drafted into
// instructions and a job by the small model. From its threat model:
// someone who may not make an agent spends the company's model; the
// notes, the name and the apps reach the model as data, nothing else of
// the company's; an answer past an instruction file's or a job's limit is
// kept whole; an answer that isn't the draft is handed on; the call goes
// unmetered.

const idp = mockIdp();

const slow = { timeout: 60_000 };

const notes = "chase invoices older than 30 days, be friendly, cc finance";

/** The model's draft, as its JSON answer. */
const drafted = (instructions: string, job: string) =>
  says(JSON.stringify({ instructions, job }));

describe("drafting an agent's instructions", slow, () => {
  it("turns an admin's notes into instructions and a job, telling the model only the name, the notes and the apps, metered as a draft", async () => {
    const admin = await signedInApi(idp, "admin");
    const provider = await fakeProvider(
      drafted(
        "## Goal\n\nMake sure overdue invoices get a friendly reminder.\n",
        "Chases unpaid invoices and drafts the reminders."
      )
    );
    const draft = await admin.api.connections.draftAgentInstructions({
      name: "Invoice chaser",
      input: `  ${notes}  `,
      apps: ["Exact Online"],
    });
    const sent = JSON.stringify(provider.requests[0]?.body);
    const usage = await drizzle(env.DB)
      .select({ purpose: modelUsage.purpose })
      .from(modelUsage)
      .where(
        and(
          eq(modelUsage.personId, admin.userId),
          eq(modelUsage.purpose, agentInstructionsDraftPurpose)
        )
      );
    expect({
      draft,
      requests: provider.requests.length,
      told: [notes, "Invoice chaser", "Exact Online"].map((each) =>
        sent.includes(each)
      ),
      metered: usage.length,
    }).toStrictEqual({
      draft: {
        instructions:
          "## Goal\n\nMake sure overdue invoices get a friendly reminder.",
        job: "Chases unpaid invoices and drafts the reminders.",
      },
      requests: 1,
      told: [true, true, true],
      metered: 1,
    });
  });

  it("drafts for anyone while the company lets people have agents of their own, and for its admins alone once it doesn't", async () => {
    const [ann, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const provider = await fakeProvider(
      drafted("## Goal\n\nSort the inbox.", "Sorts the inbox."),
      drafted("## Goal\n\nSort the inbox.", "Sorts the inbox.")
    );
    const asked = { name: "Scribe", input: "sort my inbox" };
    const on = await outcome(ann.api.connections.draftAgentInstructions(asked));
    await admin.api.orgSettings.updateOwnAgents({ on: false });
    const off = {
      ann: await outcome(ann.api.connections.draftAgentInstructions(asked)),
      admin: await outcome(admin.api.connections.draftAgentInstructions(asked)),
    };
    await admin.api.orgSettings.updateOwnAgents({ on: true });
    expect({ on, off, requests: provider.requests.length }).toStrictEqual({
      on: "ok",
      off: { ann: "agent.own_off", admin: "ok" },
      requests: 2,
    });
  });

  it("asks the model nothing for empty notes, and cuts a draft to what an instruction file and a job hold", async () => {
    const admin = await signedInApi(idp, "admin");
    const provider = await fakeProvider(
      drafted("x".repeat(instructionsMaxLength + 50), "y".repeat(400))
    );
    const empty = await outcome(
      admin.api.connections.draftAgentInstructions({
        name: "Scribe",
        input: "   ",
      })
    );
    const long = await admin.api.connections.draftAgentInstructions({
      name: "Scribe",
      input: notes,
    });
    expect({
      empty,
      lengths: [long.instructions.length, long.job.length],
      requests: provider.requests.length,
    }).toStrictEqual({
      empty: "agent.record_invalid",
      lengths: [instructionsMaxLength, agentJobMax],
      requests: 1,
    });
  });

  it("refuses an answer that isn't a draft, with the model's failure, once", async () => {
    const admin = await signedInApi(idp, "admin");
    const provider = await fakeProvider(
      says("not JSON at all"),
      drafted("## Goal\n\nAsked again.", "Asked again.")
    );
    const failed = await outcome(
      admin.api.connections.draftAgentInstructions({
        name: "Scribe",
        input: notes,
      })
    );
    expect({
      failed: failed.startsWith("model."),
      requests: provider.requests.length,
    }).toStrictEqual({ failed: true, requests: 1 });
  });
});
