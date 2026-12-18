import { describe, expect, it } from "vite-plus/test";

import { chiefId, createCoreTeammatesPort } from "./live-port.ts";
import type { CoreProposal, CoreTeammate, CoreTeammates } from "./live-port.ts";
import type { TeammatesPort } from "./teammates.ts";

// The page's calls as core's: what each asks of `session.teammates`, with
// core itself stood in for, and what the page shows of core's answers.

const proposal: CoreProposal = {
  id: "draft-1",
  revision: 3,
  generation: 7,
  principal: "t-1",
  status: "pending",
  forcedAsksFirstReason: "external_disclosure_policy",
  threadId: "thread-1",
  triggerMessageId: "message-1",
  recipient: "noor@elbers.example",
  subject: "Pricing",
  draftBody: "Hi Noor, it is 10 euros.",
  approvedBody: null,
  proposalHash: "hash-3",
  evidence: {
    citedFacts: [
      { id: "fact-1", statement: "10 euros", source: "the Brain", version: 2 },
    ],
    calendarSlots: [],
    playbookSkillName: "answer-customers",
    playbookVersion: 4,
  },
  failureCode: null,
  createdAt: "2026-12-18T09:00:00.000Z",
  decidedBy: null,
  canUndo: false,
};

const teammate: CoreTeammate = {
  id: "t-1",
  name: "Pip",
  handle: "pip",
  role: "Every customer email",
  address: "pip@acme.example",
  sponsorId: "me",
  status: "active",
  generation: 7,
  trustMode: "asks_first",
  trustEligibility: {
    eligible: false,
    cleanApprovals: 1,
    requiredApprovals: 3,
    blockedReason: "Approve 2 more drafts unchanged.",
  },
  externalDisclosurePolicy: "confirm_each",
  playbookSkillName: "answer-customers",
  calendarConnectionIds: [],
  pendingCount: 1,
  canManage: true,
};

const colleagues: CoreTeammate = {
  ...teammate,
  id: "t-2",
  name: "Quill",
  handle: "quill",
  sponsorId: "sophie",
  canManage: false,
};

/** What core answers to what only reads. */
const reads: Readonly<Record<string, unknown>> = {
  list: [teammate, colleagues],
  pendingForSponsor: [
    {
      id: "draft-1",
      principal: "t-1",
      status: "pending",
      recipient: "noor@elbers.example",
      subject: "Pricing",
    },
  ],
  history: { items: [proposal], nextCursor: null },
  mailbox: { items: [{ threadId: "thread-1" }], nextCursor: null },
  threadMessages: [
    {
      id: "m-1",
      direction: "inbound",
      sender: "noor@elbers.example",
      subject: "Pricing",
      body: "What does it cost?",
      messageId: "message-1",
      createdAt: "2026-12-18T08:59:00.000Z",
    },
  ],
  playbook: {
    skillName: "answer-customers",
    version: 4,
    text: "Be brief",
    updatedAt: "2026-12-17T09:00:00.000Z",
  },
  followUps: [],
};

/** Every call of core's is answered by its name alone, here from a table. */
const isCore = (stub: unknown): stub is CoreTeammates =>
  typeof stub === "object" && stub !== null;

/** The page's port on a stood-in core, with what it was asked to do, its reads left out. */
const opened = async (answers: Readonly<Record<string, unknown>> = {}) => {
  const asked: unknown[][] = [];
  const answer = (name: string): unknown =>
    name in answers ? answers[name] : reads[name];
  const core: unknown = new Proxy(
    {},
    {
      get:
        (_, name: string) =>
        async (...args: unknown[]) => {
          await Promise.resolve();
          if (!(name in reads)) {
            asked.push([name, ...args]);
          }
          const given = answer(name);
          if (given instanceof Error) {
            throw given;
          }
          return given;
        },
    }
  );
  if (!isCore(core)) {
    throw new Error("No core to ask");
  }
  const port = createCoreTeammatesPort({
    ask: async (ask) => await ask(core),
    you: { id: "me", name: "Me", role: "Admin" },
    company: "Acme",
    people: [],
    assignOthers: true,
    simulate: true,
    now: () => new Date("2026-12-18T10:00:00.000Z"),
    later: () => () => {
      // Nothing is read again by itself here.
    },
    visible: () => true,
  });
  await Promise.allSettled([port.list()]);
  await Promise.allSettled([port.get("t-1")]);
  return { asked, port };
};

const pageOf = (port: TeammatesPort) => {
  const state = port.state();
  if (state.status !== "ready") {
    throw new Error(`Not ready: ${state.status}`);
  }
  return state.page;
};

const decision = { teammateId: "t-1", proposalId: "draft-1", generation: 7 };
const mail = {
  from: "Noor",
  address: "noor@elbers.example",
  subject: "Pricing",
  text: "What does it cost?",
};
const lesson = {
  version: 4,
  changes: [
    {
      before: undefined,
      after: { id: "new", text: "End with", phrase: "Bye!", since: 5 },
    },
  ],
};

describe("the page's calls to core", () => {
  it.each<[string, (port: TeammatesPort) => Promise<unknown>, unknown[]]>([
    [
      "pause",
      async (port) => {
        await port.pause("t-1");
      },
      ["pause", "t-1"],
    ],
    [
      "resume",
      async (port) => {
        await port.resume("t-1");
      },
      ["resume", "t-1"],
    ],
    [
      "promoteTrust",
      async (port) => {
        await port.promoteTrust("t-1");
      },
      ["promoteTrust", "t-1"],
    ],
    [
      "demoteTrust",
      async (port) => {
        await port.demoteTrust("t-1");
      },
      ["demoteTrust", "t-1"],
    ],
    [
      "setDisclosurePolicy",
      async (port) => {
        await port.setDisclosurePolicy({
          teammateId: "t-1",
          policy: "never_external",
        });
      },
      [
        "update",
        { teammateId: "t-1", externalDisclosurePolicy: "never_external" },
      ],
    ],
    [
      "updatePlaybook with the whole text",
      async (port) => {
        await port.updatePlaybook({
          teammateId: "t-1",
          to: { version: 4, text: "Be kind" },
        });
      },
      [
        "updatePlaybook",
        { teammateId: "t-1", instruction: "Be kind", replaceBody: true },
      ],
    ],
    [
      "approveProposal, its edit and its lesson in one call",
      async (port) => {
        await port.approveProposal({
          ...decision,
          revision: 3,
          hash: "hash-3",
          text: "Hi Noor, 10 euros. Bye!",
          lesson,
        });
      },
      [
        "approveProposal",
        {
          ...decision,
          revision: 3,
          proposalHash: "hash-3",
          editedBody: "Hi Noor, 10 euros. Bye!",
          updatePlaybook: "End with: “Bye!”",
        },
      ],
    ],
    [
      "approveProposal as it was written",
      async (port) => {
        await port.approveProposal({
          ...decision,
          revision: 3,
          hash: "hash-3",
          text: proposal.draftBody,
        });
      },
      ["approveProposal", { ...decision, revision: 3, proposalHash: "hash-3" }],
    ],
    [
      "dismissProposal",
      async (port) => {
        await port.dismissProposal(decision);
      },
      ["dismissProposal", decision],
    ],
    [
      "undoProposal",
      async (port) => {
        await port.undoProposal(decision);
      },
      ["undoProposal", decision],
    ],
    [
      "retryProposal",
      async (port) => {
        await port.retryProposal(decision);
      },
      ["retryProposal", decision],
    ],
    [
      "reconcileUnknownOutcome",
      async (port) => {
        await port.reconcileUnknownOutcome({
          ...decision,
          outcome: "happened",
        });
      },
      ["reconcileUnknownOutcome", { ...decision, outcome: "happened" }],
    ],
    [
      "simulateInbound",
      async (port) => {
        await port.simulateInbound({ teammateId: "t-1", mail });
      },
      [
        "simulateInbound",
        {
          teammateId: "t-1",
          kind: "custom",
          from: mail.address,
          subject: mail.subject,
          body: mail.text,
        },
      ],
    ],
    [
      "startFollowUp",
      async (port) => {
        await port.startFollowUp({ teammateId: "t-1", proposalId: "draft-1" });
      },
      [
        "startFollowUp",
        {
          teammateId: "t-1",
          threadId: "thread-1",
          contact: "noor@elbers.example",
          subject: "Pricing",
        },
      ],
    ],
  ])("ask core for %s", async (_, act, call) => {
    const { asked, port } = await opened();
    await act(port);
    expect(asked).toStrictEqual([call]);
  });

  it("make a teammate, and give its ID", async () => {
    const { asked, port } = await opened({
      create: { ...teammate, id: "t-9" },
    });
    const id = await port.create({
      name: "Moss",
      look: { shape: "orb", hue: "leaf" },
      role: "Invoices",
      handle: "moss",
      instructions: "Be brief",
      owner: "sophie",
    });
    expect({ id, asked }).toStrictEqual({
      id: "t-9",
      asked: [
        [
          "create",
          {
            name: "Moss",
            role: "Invoices",
            handle: "moss",
            sponsorId: "sophie",
            playbookInstructions: "Be brief",
          },
        ],
      ],
    });
  });

  it("test it without a proposal of core's, and show the answer as a test", async () => {
    const { asked, port } = await opened({
      rehearseShadow: {
        generation: 7,
        subject: "Re: Pricing",
        draftBody: "It is 10 euros.",
        evidence: proposal.evidence,
      },
    });
    await port.rehearseShadow({ teammateId: "t-1", mail });
    const last = pageOf(port)
      .teammates.find(({ id }) => id === "t-1")
      ?.desk?.thread.at(-1);
    expect({ asked, last }).toMatchObject({
      asked: [
        [
          "rehearseShadow",
          {
            teammateId: "t-1",
            contact: mail.address,
            subject: mail.subject,
            message: mail.text,
          },
        ],
      ],
      last: {
        kind: "proposal",
        proposal: { rehearsal: true, reply: { text: "It is 10 euros." } },
      },
    });
  });

  it("don't write over a playbook that changed since it was read", async () => {
    const { asked, port } = await opened();
    await expect(
      port.updatePlaybook({
        teammateId: "t-1",
        to: { version: 3, text: "Be kind" },
      })
    ).rejects.toThrow("Its playbook changed");
    expect(asked).toStrictEqual([]);
  });
});

describe("what the page shows of core", () => {
  it("has the Chief of Staff first, the person's own with its desk, and a colleague's without one", async () => {
    const { port } = await opened();
    const { teammates, waiting } = pageOf(port);
    expect(
      teammates.map(({ id, access, desk }) => ({
        id,
        inspects: access.canInspectThread,
        thread: desk?.thread.map(({ kind }) => kind),
      }))
    ).toStrictEqual([
      { id: chiefId, inspects: true, thread: [] },
      { id: "t-1", inspects: true, thread: ["mail", "checks", "proposal"] },
      { id: "t-2", inspects: false, thread: undefined },
    ]);
    expect(waiting).toStrictEqual([
      {
        teammate: "t-1",
        proposal: "draft-1",
        to: "noor@elbers.example",
        subject: "Pricing",
        status: "pending",
      },
    ]);
  });
});
