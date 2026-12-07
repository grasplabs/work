import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { describe, expect, it } from "vite-plus/test";

import type { InboxItem } from "../inbox/items.ts";
import { workflowsWaitingIn } from "./nav-item.tsx";

// The sidebar's Workflows count, from what its Inbox view read of what
// waits: each workflow whose runs wait for the person's answer, once.

const at = "2026-10-14T09:00:00.000Z";

/** An item of what waits, as the inbox lists it. */
const item = (id: string, source: InboxItem["source"]): InboxItem => ({
  id,
  kind: source.type === "decision" ? "decision" : "signInAgain",
  title: id,
  context: id,
  body: [],
  facts: [],
  date: at,
  urgent: true,
  source,
});

/** A decision a run of `workflow` waits for the person to answer. */
const decision = (id: string, workflow: string): InboxItem =>
  item(`decision:${id}`, {
    type: "decision",
    decision: {
      id,
      workflowResource: {
        id: workflowResourceIdSchema.parse(workflow),
        name: workflow,
      },
      workflow: workflowIdSchema.parse(workflow),
      run: runIdSchema.parse(`run-${id}`),
      description: "Approve this invoice?",
      status: "open",
      expiresAt: at,
      revision: `revision-${id}`,
    },
  });

describe("the sidebar's Workflows count", () => {
  it("counts each workflow that waits for the person once, however many of its runs ask", () => {
    const items = [
      decision("d1", "invoices"),
      decision("d2", "invoices"),
      decision("d3", "onboarding"),
      item("signIn:c1", { type: "reconnect", integration: "microsoft" }),
    ];

    expect({
      waiting: workflowsWaitingIn(items),
      none: workflowsWaitingIn([
        item("signIn:c1", { type: "reconnect", integration: "microsoft" }),
      ]),
      unknown: workflowsWaitingIn(),
    }).toStrictEqual({ waiting: 2, none: 0, unknown: undefined });
  });
});
