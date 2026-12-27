import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createWorkflowResource } from "../src/workflows/resources.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import { release, requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { eventsWaiting } from "./outside-fed.ts";
import { toldDuring } from "./pages-told.ts";
import { calledAs } from "./sealed-apps.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { definitionOf, ended, endOf, started } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Every way what an App may hold grows (permissions/reach-widened.ts), and
// whose open pages are told to look again as it does: each App that may hold
// what gained a source, and no App apart. How far a grant carries through a
// chain of workflows is workflow-bindings.test.ts's.

const idp = mockIdp();

/** An App with an action that reads the Brain, declaring no permission to. */
const recalling = withFiles(testApp({}), {
  "server/brain.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const ask = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const pack = await ctx.brain.recall({ question: "What does the company do?", budget: { tokens: 500 } });
    return pack.items.length;
  },
});
`,
});

/** A workflow's recall of the Brain by the Brain's own alias. */
const recallStep = {
  id: "recalled",
  type: "call",
  brain: "brain",
  action: "recall",
  args: {
    question: "What does the company do?",
    budget: { tokens: 500 },
  },
};

type Person = Awaited<ReturnType<typeof signedInApi>>;

const newApp = async (builder: Person): Promise<string> => {
  const { id } = await builder.api.apps.create({ name: "Notes" });
  return id;
};

/** A workflow of `builder`'s, published with `step`: its ID. */
const workflowOf = async (builder: Person, step: object = idleStep) => {
  const by = await builder.api.whoami();
  const workflow = await createWorkflowResource(env, by, `reach-${unique()}`);
  await publishDefinition(
    env,
    by,
    workflow.id,
    definitionOf({ steps: [step] })
  );
  return workflow.id;
};

/** Grants App `app` `actions` on workflow `workflow`, as an admin does. */
const onWorkflow = async (
  builder: Person,
  app: string,
  workflow: Awaited<ReturnType<typeof workflowOf>>,
  actions: string[]
): Promise<void> => {
  await requestGranted(idp, builder, {
    subject: { type: "app", appId: appIdSchema.parse(app) },
    object: { type: "workflow", workflowId: workflow },
    actions,
    binding: `WORKFLOW_${unique().toUpperCase()}`,
  });
};

describe("what an App may hold growing", { timeout: 120_000 }, () => {
  it("tells the granted App's pages, and no App's apart", async () => {
    const builder = await signedInApi(idp, "builder");
    const [granted] = [await newApp(builder), await newApp(builder)];

    await expect(
      toldDuring(
        async () =>
          await requestGranted(idp, builder, {
            subject: { type: "app", appId: appIdSchema.parse(granted) },
            object: { type: "platform" },
            actions: ["brain"],
            binding: "LEDGER",
          })
      )
    ).resolves.toStrictEqual([granted]);
  });

  it("tells the pages of each App following or sending to a workflow granted more, and no App's apart", async () => {
    const builder = await signedInApi(idp, "builder");
    const workflow = await workflowOf(builder);
    // One follows the workflow's runs, one sends them events: neither
    // starts it. Apart starts another workflow.
    const reader = await newApp(builder);
    const sender = await newApp(builder);
    const apart = await newApp(builder);
    await onWorkflow(builder, reader, workflow, ["read"]);
    await onWorkflow(builder, sender, workflow, ["send"]);
    await onWorkflow(builder, apart, await workflowOf(builder), ["start"]);

    await expect(
      toldDuring(
        async () =>
          await requestGranted(idp, builder, {
            subject: { type: "workflow", workflowId: workflow },
            object: { type: "platform" },
            actions: ["brain"],
            binding: "BRAIN",
          })
      )
    ).resolves.toStrictEqual([reader, sender].toSorted());
  });

  it("tells an App's pages as it first reads the Brain by default, and not as it reads it again", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await newApp(builder);
    await release(builder, app, recalling);
    const by = await builder.api.whoami();
    const ask = async () =>
      await calledAs(by, app, { name: "brain.ask", kind: "action" });

    const first = await toldDuring(ask);
    const again = await toldDuring(ask);

    expect({ first, again }).toStrictEqual({ first: [app], again: [] });
  });

  it("tells the pages of each App starting a workflow as the workflow first reads the Brain by default, and no App's apart", async () => {
    const builder = await signedInApi(idp, "builder");
    const by = await builder.api.whoami();
    const workflow = await workflowOf(builder, recallStep);
    const starter = await newApp(builder);
    const apart = await newApp(builder);
    await onWorkflow(builder, starter, workflow, ["start"]);
    await onWorkflow(builder, apart, await workflowOf(builder), ["start"]);

    let ran: unknown;
    const told = await toldDuring(async () => {
      ran = endOf(await ended(by, workflow, await started(by, workflow)));
    });

    expect({ ran, told }).toStrictEqual({
      ran: { status: "completed", output: { status: "done" } },
      told: [starter],
    });
  });

  it("tells the pages of each App following a workflow once an admin approves it events from outside", async () => {
    // An admin's workflow, whose runs wait for a webhook source's events,
    // not yet approved, and an App of theirs that follows its runs.
    const admin = await signedInApi(idp, "admin");
    const { workflow, approval } = await eventsWaiting(
      await admin.api.whoami(),
      "source"
    );
    const app = await newApp(admin);
    await onWorkflow(admin, app, workflow, ["read"]);

    await expect(
      toldDuring(
        async () =>
          await admin.api.bindingApprovals.approve(
            { type: "workflow", id: workflow },
            approval
          )
      )
    ).resolves.toStrictEqual([app]);
  });
});
