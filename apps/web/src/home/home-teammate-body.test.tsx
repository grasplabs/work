// @vitest-environment happy-dom
import type { TeammateWaitingProposal } from "@grasp-os/shared/teammates";
import type { TeammateProposalItem } from "@grasp-os/shared/waiting";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { at } from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  openHome,
  press,
  staged,
} from "./home-harness.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const verdictsByStatus: Record<
  TeammateWaitingProposal["status"],
  TeammateProposalItem["verdicts"]
> = {
  pending: ["approve", "redraft", "dismiss"],
  failed: ["retry", "redraft", "dismiss"],
  sent_autonomously: ["acknowledge"],
  unknown_outcome: ["reconcile"],
};

const proposalItem = (
  status: TeammateWaitingProposal["status"],
  id = `prop_${status}`
): TeammateProposalItem => ({
  kind: "teammateProposal",
  id: `teammateProposal:tm_nova_home:${id}`,
  at,
  urgent: status !== "sent_autonomously",
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: verdictsByStatus[status],
  proposal: {
    id,
    revision: 1,
    generation: 2,
    principal: "tm_nova_home",
    principalName: "Nova",
    principalHandle: "nova",
    principalRole: "Handles customer quotes.",
    principalAddress: "nova.acme-1234@graspmail.com",
    sponsor: "user-1",
    requester: {
      type: "external_mail",
      address: "femke@hofstra.test",
      badge: "outside",
    },
    audience: {
      type: "external",
      addresses: ["femke@hofstra.test"],
      policy: "confirm_each",
    },
    status,
    trustMode: "asks_first",
    forcedAsksFirstReason: "default_asks_first",
    threadId: "<thr-1@graspmail.com>",
    recipient: "femke@hofstra.test",
    subject: "Re: Quote request",
    draftBody: "Hi Femke, here is the updated quote.",
    proposalHash: "a".repeat(64),
    citedFacts: [],
    hasContestedFacts: false,
    calendarSlots: [],
    threadPreview: "Can you send the quote?",
    threadMessageCount: 1,
    playbookSkillName: "teammate-nova",
    playbookVersion: 1,
    createdAt: at,
    canUndo: false,
  },
});

describe("Home teammate action card controls", () => {
  afterEach(() => {
    closeHome();
  });

  it("renders Send it / Decline on pending proposals and submits approve verdict", async () => {
    const home = await openHome({ items: [proposalItem("pending")] });
    const card = staged();
    await press(buttonIn(card, "Send it"));

    expect(home.asked.settle).toStrictEqual([
      {
        kind: "teammateProposal",
        principal: "tm_nova_home",
        proposalId: "prop_pending",
        generation: 2,
        revision: 1,
        proposalHash: "a".repeat(64),
        verdict: "approve",
      },
    ]);
  });

  it("renders Retry / Dismiss on failed proposals and submits retry verdict", async () => {
    const home = await openHome({ items: [proposalItem("failed")] });
    const card = staged();
    expect(buttonIn(card, "Dismiss")).toBeTruthy();
    await press(buttonIn(card, "Retry"));

    expect(home.asked.settle).toStrictEqual([
      {
        kind: "teammateProposal",
        principal: "tm_nova_home",
        proposalId: "prop_failed",
        generation: 2,
        verdict: "retry",
      },
    ]);
  });

  it("renders Acknowledge on sent_autonomously receipts and submits acknowledge verdict", async () => {
    const home = await openHome({
      items: [proposalItem("sent_autonomously")],
    });
    const card = staged();
    await press(buttonIn(card, "Acknowledge"));

    expect(home.asked.settle).toStrictEqual([
      {
        kind: "teammateProposal",
        principal: "tm_nova_home",
        proposalId: "prop_sent_autonomously",
        generation: 2,
        verdict: "acknowledge",
      },
    ]);
  });

  it("renders Redraft on pending and failed proposals and submits redraft verdict", async () => {
    const homePending = await openHome({ items: [proposalItem("pending")] });
    await press(buttonIn(staged(), "Redraft"));
    closeHome();

    const homeFailed = await openHome({ items: [proposalItem("failed")] });
    await press(buttonIn(staged(), "Redraft"));

    expect({
      pending: homePending.asked.settle,
      failed: homeFailed.asked.settle,
    }).toStrictEqual({
      pending: [
        {
          kind: "teammateProposal",
          principal: "tm_nova_home",
          proposalId: "prop_pending",
          generation: 2,
          verdict: "redraft",
        },
      ],
      failed: [
        {
          kind: "teammateProposal",
          principal: "tm_nova_home",
          proposalId: "prop_failed",
          generation: 2,
          verdict: "redraft",
        },
      ],
    });
  });

  it("renders Sent / Not sent on unknown_outcome items and submits revision-bound reconcile verdicts", async () => {
    const home = await openHome({ items: [proposalItem("unknown_outcome")] });
    const card = staged();
    expect(buttonIn(card, "Not sent")).toBeTruthy();
    await press(buttonIn(card, "Sent"));

    expect(home.asked.settle).toStrictEqual([
      {
        kind: "teammateProposal",
        principal: "tm_nova_home",
        proposalId: "prop_unknown_outcome",
        generation: 2,
        revision: 1,
        verdict: "reconcile",
        outcome: "happened",
      },
    ]);
  });
});
