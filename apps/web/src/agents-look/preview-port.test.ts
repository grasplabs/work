// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import type { Proposal, TeammatesPort } from "./teammates.ts";
import {
  proposalsOf,
  settle,
  steppedPort,
  stillPort,
  teammateOf,
} from "./test-page.tsx";

// The preview keeps core's rules: what a decision is made on, what a pause
// makes void, how trust is earned, and that a yes and its lesson are one.

const inbox = "inbox-triage";

const waiting = (port: TeammatesPort): Proposal => {
  const found = proposalsOf(port, inbox).findLast(
    ({ status }) => status === "pending"
  );
  if (found === undefined) {
    throw new Error("Nothing waits");
  }
  return found;
};

const decisionOn = (
  port: TeammatesPort,
  proposal: Proposal = waiting(port)
) => ({
  teammateId: inbox,
  proposalId: proposal.id,
  generation: teammateOf(port, inbox).desk?.generation ?? 0,
});

const approve = async (
  port: TeammatesPort,
  change: Partial<Parameters<TeammatesPort["approveProposal"]>[0]> = {}
): Promise<void> => {
  const proposal = waiting(port);
  await port.approveProposal({
    ...decisionOn(port, proposal),
    revision: proposal.revision,
    hash: proposal.hash,
    text: proposal.reply.text,
    ...change,
  });
  await settle();
};

const lesson = {
  version: 1,
  changes: [
    {
      before: undefined,
      after: { id: "short", text: "Keep it short", since: 2 },
    },
  ],
};

describe("the preview's teammates", () => {
  it.each([
    ["an older text", { hash: "another" }],
    ["an older revision", { revision: 0 }],
    ["an older generation", { generation: 0 }],
    ["an older playbook", { lesson: { ...lesson, version: 0 } }],
  ])("refuse a yes given to %s, and learn nothing from it", async (_, on) => {
    const port = stillPort();
    await expect(approve(port, { lesson, ...on })).rejects.toThrow("changed");
    expect({
      status: waiting(port).status,
      version: teammateOf(port, inbox).desk?.playbook?.version,
    }).toStrictEqual({ status: "pending", version: 1 });
  });

  it("send by themselves once three drafts went out as they were, and ask again after a pause", async () => {
    const port = stillPort();
    const trust = () => teammateOf(port, inbox).desk?.trust;
    await expect(port.promoteTrust(inbox)).rejects.toThrow("Approve 1 more");
    await approve(port);
    await port.promoteTrust(inbox);
    await port.setDisclosurePolicy({
      teammateId: inbox,
      policy: "known_thread_allowed",
    });
    const before = trust();
    await port.pause(inbox);
    await port.resume(inbox);
    expect({ before, after: trust() }).toMatchObject({
      before: {
        mode: "does_it_then_tells_you",
        policy: "known_thread_allowed",
      },
      after: {
        mode: "asks_first",
        policy: "confirm_each",
        cleanApprovals: 0,
        eligible: false,
      },
    });
  });

  it("send only where they may, and say why they ask otherwise", async () => {
    const port = stillPort();
    await approve(port);
    await port.promoteTrust(inbox);
    const mail = {
      from: "Noor Elbers",
      address: "noor@elbers.example",
      subject: "Pricing",
      text: "Is there any room in the price?",
    };
    const stands = [];
    for (const policy of [
      "confirm_each",
      "never_external",
      "known_thread_allowed",
      "known_thread_allowed",
    ] as const) {
      // One email after another is the point.
      // oxlint-disable-next-line no-await-in-loop
      await port.setDisclosurePolicy({ teammateId: inbox, policy });
      // oxlint-disable-next-line no-await-in-loop
      await port.simulateInbound({ teammateId: inbox, mail });
      // oxlint-disable-next-line no-await-in-loop
      await settle();
      stands.push(proposalsOf(port, inbox).at(-1)?.status);
    }
    // Someone who wrote before is a known thread.
    expect(stands).toStrictEqual(["pending", "pending", "sent", "sent"]);
  });

  it("write nothing more once paused in the middle of it, and void what waited", async () => {
    const { port, step } = steppedPort();
    await port.rehearseShadow({
      teammateId: inbox,
      mail: {
        from: "Noor Elbers",
        address: "noor@elbers.example",
        subject: "Pricing",
        text: "Is there any room in the price?",
      },
    });
    await step();
    await step();
    const before = proposalsOf(port, inbox).length;
    const { id } = waiting(port);
    await port.pause(inbox);
    for (let turn = 0; turn < 8; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one beat after another
      await step();
    }
    const after = proposalsOf(port, inbox);
    expect({
      written: after.length - before,
      waited: after.find((proposal) => proposal.id === id)?.status,
      mood: teammateOf(port, inbox).mood,
    }).toStrictEqual({ written: 0, waited: "invalidated", mood: "paused" });
  });

  it("don't send a yes taken back, nor one whose teammate was paused before it went", async () => {
    const { port, step } = steppedPort();
    const proposal = waiting(port);
    const statusNow = () =>
      proposalsOf(port, inbox).find(({ id }) => id === proposal.id)?.status;
    await approve(port);
    await port.undoProposal(decisionOn(port, proposal));
    await step();
    await step();
    const takenBack = statusNow();
    await approve(port);
    await port.pause(inbox);
    await step();
    await step();
    expect({ takenBack, paused: statusNow() }).toStrictEqual({
      takenBack: "pending",
      paused: "invalidated",
    });
  });

  it("refuse a draft written anew once it was decided on meanwhile", async () => {
    const { port, step } = steppedPort();
    const decision = decisionOn(port);
    const writing = Promise.allSettled([port.redraftProposal(decision)]);
    await port.dismissProposal(decision);
    for (let turn = 0; turn < 4; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one beat after another
      await step();
    }
    const [ended] = await writing;
    expect({
      ended: ended.status,
      stands: proposalsOf(port, inbox).find(
        ({ id }) => id === decision.proposalId
      )?.status,
    }).toStrictEqual({ ended: "rejected", stands: "aside" });
  });

  it("take a person's word for one nobody could follow, and only then can it be asked again", async () => {
    const port = stillPort();
    const lost = proposalsOf(port, inbox).find(
      ({ status }) => status === "unknown_outcome"
    );
    const decision = decisionOn(port, lost);
    await expect(port.retryProposal(decision)).rejects.toThrow("changed");
    await port.reconcileUnknownOutcome({
      ...decision,
      outcome: "not_happened",
    });
    await port.retryProposal(decision);
    expect(
      proposalsOf(port, inbox).find(({ id }) => id === decision.proposalId)
    ).toMatchObject({ status: "pending", revision: 2 });
  });

  it("leave a colleague's to them", async () => {
    await expect(stillPort().pause("quotes")).rejects.toThrow(
      "Only Sophie Martens decides this."
    );
  });
});
