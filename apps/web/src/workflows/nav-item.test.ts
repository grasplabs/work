import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { describe, expect, it } from "vite-plus/test";

import { workflowsWaitingIn } from "./nav-item.tsx";

// The sidebar's Workflows count, from the open items of what waits that
// its Home row counts: each workflow whose runs wait for the person's
// answer, once.

const at = "2026-10-14T09:00:00.000Z";

/** A decision a run of `workflow` waits for the person to answer. */
const decision = (id: string, workflow: string): WaitingItem => ({
  kind: "decision",
  id: `decision:${id}`,
  at,
  urgent: true,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: [],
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

/** A start an agent asked for: something to approve, of no workflow's decision. */
const heldStart = (id: string): WaitingItem => ({
  kind: "heldStart",
  id: `heldStart:${id}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: ["confirm", "decline"],
  start: {
    id,
    workflow: "wf-1",
    workflowName: "Invoices",
    args: {},
    argsHash: "hash",
    chatId: "chat-1",
    requestedAt: at,
    expiresAt: at,
  },
});

describe("the sidebar's Workflows count", () => {
  it("counts each workflow that waits for the person once, however many of its runs ask", () => {
    const items = [
      decision("d1", "invoices"),
      decision("d2", "invoices"),
      decision("d3", "onboarding"),
      heldStart("s1"),
    ];

    expect({
      waiting: workflowsWaitingIn(items),
      none: workflowsWaitingIn([heldStart("s1")]),
      unknown: workflowsWaitingIn(),
    }).toStrictEqual({ waiting: 2, none: 0, unknown: undefined });
  });
});
