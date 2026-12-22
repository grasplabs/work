import { v } from "@grasp-os/runtime/app";
import type {
  DecisionAsks,
  PendingBindings,
  ServedAsks,
} from "@grasp-os/shared/binding-approvals";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { approveBinding } from "../src/binding-approvals.ts";
import { pendingBindings, pendingBindingsOf } from "../src/binding-requests.ts";
import { workflowAsks } from "../src/decision-asks.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { racingDb } from "./apps.ts";
import { outcome, unique } from "./sign-in.ts";
import { person } from "./workflow-calls.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Whom a workflow's live version asks to decide (decision-asks.ts), as an
// admin approving its decision is told, from its threat model: only those
// its published definition names are told, never its draft's, nor anything
// else of a step; only its builders and the admins are told; whether an
// approval covers someone is said by the rule a run asks by; and nothing
// it says approves anyone.

/** A decision step asking `recipients`, its words never to be told. */
const asking = (id: string, recipients: unknown) => ({
  id,
  type: "decide",
  title: "Confidential title",
  decision: "review",
  recipients,
  prompt: "Confidential question",
  input: { note: "Confidential detail" },
});

const definitionOf = (contract: string, steps: unknown[]): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: { approver: { kind: "person" } } },
    bindings: { decisions: { review: { contract } } },
    steps,
  });

/** A team of the organization with `members`, named Finance. */
const teamOf = async (...members: Identity[]): Promise<string> => {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Finance', 'organization', ?)"
    ).bind(id, Date.now()),
    ...members.map(({ userId }) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), id, userId, Date.now())
    ),
  ]);
  return id;
};

/** A workflow of a builder's, live with `steps`, its decision approved by nobody. */
const asksWorkflow = async (steps: unknown[]) => {
  const [admin, builder] = await Promise.all([
    person("admin"),
    person("builder"),
  ]);
  const contract = `review-${unique()}`;
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "decision",
    input: JSON.stringify(v.object({ note: v.string() }).descriptor),
    response: JSON.stringify(
      v.union(v.null(), v.object({ comment: v.string() })).descriptor
    ),
  });
  const { id } = await createWorkflowResource(env, builder, `asks-${unique()}`);
  const subject = { type: "workflow", id } as const;
  await publishDefinition(env, builder, id, definitionOf(contract, steps));
  return {
    admin,
    builder,
    id,
    contract,
    asks: async (by: Identity = admin): Promise<ServedAsks[]> =>
      await workflowAsks(env, by, id),
    pending: async (): Promise<PendingBindings[]> =>
      await pendingBindingsOf(env, admin, subject),
    approve: async (deciders: string[], version = 1) =>
      await approveBinding(env, admin, subject, {
        alias: "review",
        target: { kind: "decision", deciders },
        reviewed: { version },
      }),
  };
};

/** Core, with `act` done right before an approval is written. */
const beforeApproval = (act: () => Promise<void>): Env => ({
  ...env,
  DB: racingDb(act, /insert into "binding_approvals"/iu),
});

/** What serves the decision now: which approval, and whom it names. */
const servingOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT id, target FROM binding_approvals WHERE subject_id = ? AND status = 'active'"
  )
    .bind(id)
    .all<{ id: string; target: string }>();

/** How each asked stands, by decider. */
const statesOf = ([asks]: DecisionAsks[]) =>
  Object.fromEntries(
    (asks?.asked ?? []).map(({ decider, state }) => [decider, state])
  );

describe("whom a workflow's live version asks to decide", () => {
  it("is told as its decision waits, on Home and on its page: those its published steps name, each once, wherever they stand, and that a run chooses others", async () => {
    const eva = await person("user");
    const finance = await teamOf(eva);
    const { id, contract, builder, admin, pending } = await asksWorkflow([
      asking("first", ["role:admin", `person:${eva.userId}`]),
      {
        id: "branch",
        type: "if",
        condition: { $expr: "true" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [
          asking("second", [
            `team:${finance}`,
            "role:admin",
            { $expr: "args.approver" },
          ]),
        ],
      },
    ]);
    // Changed in the draft alone: nothing of it is live.
    const { revision } = await workflowDraft(env, builder, id);
    await editWorkflowDraft(env, builder, id, {
      revision,
      source: definitionOf(contract, [asking("first", ["role:user"])]),
    });

    const [own] = await pending();
    const everyone = await pendingBindings(env, admin);
    const listed = everyone.find(({ subject }) => subject.id === id);
    const waiting = {
      alias: "review",
      kind: "decision",
      contractId: contract,
      offered: [],
      asks: {
        alias: "review",
        asked: [
          { decider: "role:admin", name: null, state: "uncovered" },
          {
            decider: `person:${eva.userId}`,
            name: "Person",
            state: "uncovered",
          },
          { decider: `team:${finance}`, name: "Finance", state: "uncovered" },
        ],
        chosenByRun: true,
      },
    };
    // Exactly these fields: no title, question or detail of a step.
    expect({
      own: own?.bindings,
      listed: listed?.bindings,
    }).toStrictEqual({ own: [waiting], listed: [waiting] });
  });

  it("says by the rule a run asks by whom its approval covers: a person by themselves, their role or team, a team or role only by its own name", async () => {
    const [eva, sam, ada] = await Promise.all([
      person("user"),
      person("user"),
      person("admin"),
    ]);
    const finance = await teamOf(eva);
    const legal = await teamOf();
    const { asks, approve, pending } = await asksWorkflow([
      asking("ask", [
        `person:${eva.userId}`,
        `person:${sam.userId}`,
        `person:${ada.userId}`,
        `team:${finance}`,
        `team:${legal}`,
        "role:user",
      ]),
    ]);
    await approve([`team:${finance}`, "role:admin"]);
    const first = statesOf(await asks());
    // Someone in a role doesn't stand for everyone with it.
    await approve([`person:${sam.userId}`]);
    const next = statesOf(await asks());

    expect({ first, next, pending: await pending() }).toStrictEqual({
      first: {
        [`person:${eva.userId}`]: "covered",
        [`person:${sam.userId}`]: "uncovered",
        [`person:${ada.userId}`]: "covered",
        [`team:${finance}`]: "covered",
        [`team:${legal}`]: "uncovered",
        "role:user": "uncovered",
      },
      next: {
        [`person:${eva.userId}`]: "uncovered",
        [`person:${sam.userId}`]: "covered",
        [`person:${ada.userId}`]: "uncovered",
        [`team:${finance}`]: "uncovered",
        [`team:${legal}`]: "uncovered",
        "role:user": "uncovered",
      },
      // What it covers is only said: the approval serves as it did.
      pending: [],
    });
  });

  it("says a later version asks someone an approval kept from an earlier one doesn't cover", async () => {
    const eva = await person("user");
    const { id, contract, builder, asks, approve } = await asksWorkflow([
      asking("ask", ["role:admin"]),
    ]);
    const approval = await approve(["role:admin"]);
    const before = await asks();
    await publishDefinition(
      env,
      builder,
      id,
      definitionOf(contract, [asking("ask", [`person:${eva.userId}`])])
    );

    // Each with the version and the approval it was compared with.
    const compared = { alias: "review", approval: approval.id };
    expect({ before, after: await asks() }).toStrictEqual({
      before: [
        {
          ...compared,
          version: 1,
          asked: [{ decider: "role:admin", name: null, state: "covered" }],
          chosenByRun: false,
        },
      ],
      after: [
        {
          ...compared,
          version: 2,
          asked: [
            {
              decider: `person:${eva.userId}`,
              name: "Person",
              state: "uncovered",
            },
          ],
          chosenByRun: false,
        },
      ],
    });
  });

  it("says who can't answer any more, named by nothing but what names them", async () => {
    const left = await person("user");
    const team = await teamOf();
    const { asks, approve } = await asksWorkflow([
      asking("ask", [`person:${left.userId}`, `team:${team}`, "role:admin"]),
    ]);
    const approval = await approve([
      `person:${left.userId}`,
      `team:${team}`,
      "role:admin",
    ]);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM members WHERE user_id = ?").bind(left.userId),
      env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(team),
    ]);

    await expect(asks()).resolves.toStrictEqual([
      {
        alias: "review",
        asked: [
          { decider: `person:${left.userId}`, name: null, state: "gone" },
          { decider: `team:${team}`, name: null, state: "gone" },
          { decider: "role:admin", name: null, state: "covered" },
        ],
        chosenByRun: false,
        version: 1,
        approval: approval.id,
      },
    ]);
  });

  it("is told to the workflow's builders and the admins alone", async () => {
    const [reader, stranger] = await Promise.all([
      person("user"),
      person("builder"),
    ]);
    const { id, admin, builder, asks } = await asksWorkflow([
      asking("ask", { $expr: "[args.approver]" }),
    ]);
    await shareWorkflowResource(env, builder, id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const told = [
      {
        alias: "review",
        asked: [],
        chosenByRun: true,
        version: 1,
        approval: null,
      },
    ];

    expect({
      admin: await asks(admin),
      builder: await asks(builder),
      reader: await outcome(asks(reader)),
      stranger: await outcome(asks(stranger)),
    }).toStrictEqual({
      admin: told,
      builder: told,
      reader: "role.forbidden",
      stranger: "workflow.resource_unavailable",
    });
  });
});

describe("approving who decides as an admin reviewed it", () => {
  it("refuses to replace another admin's approval that landed since, whether the page showed one before it or none", async () => {
    const { admin, id, approve } = await asksWorkflow([
      asking("ask", ["role:admin"]),
    ]);
    const other = await person("admin");
    const subject = { type: "workflow", id } as const;
    const second = async (
      deciders: string[],
      approval: string | null
    ): Promise<string> =>
      await outcome(
        approveBinding(env, other, subject, {
          alias: "review",
          target: { kind: "decision", deciders },
          reviewed: { version: 1, approval },
        })
      );
    // Both saw it wait, then both saw the first approval.
    const first = await approve(["role:admin"]);
    const whileItWaited = await second(["role:user"], null);
    const changed = await approve(["role:admin", `person:${admin.userId}`]);
    const overTheFirst = await second(["role:user"], first.id);
    const { results: kept } = await servingOf(id);
    // As it is now, it is the admin's to change.
    const reviewed = await second(["role:user"], changed.id);

    expect({ whileItWaited, overTheFirst, kept, reviewed }).toStrictEqual({
      whileItWaited: "binding.conflict",
      overTheFirst: "binding.conflict",
      kept: [
        {
          id: changed.id,
          target: canonicalJson({
            kind: "decision",
            deciders: ["role:admin", `person:${admin.userId}`],
          }),
        },
      ],
      reviewed: "ok",
    });
  });

  it("refuses an approval reviewed for a version no longer live, even one published or approved as it is written, and changes nothing", async () => {
    const { admin, builder, id, contract, approve } = await asksWorkflow([
      asking("ask", ["role:admin"]),
    ]);
    const subject = { type: "workflow", id } as const;
    const first = await approve(["role:admin"]);
    const publishNext = async () => {
      await publishDefinition(
        env,
        builder,
        id,
        definitionOf(contract, [asking("ask", ["role:user"])])
      );
    };
    const reviewing = async (version: number, before?: () => Promise<void>) =>
      await outcome(
        approveBinding(
          before === undefined ? env : beforeApproval(before),
          admin,
          subject,
          {
            alias: "review",
            target: { kind: "decision", deciders: ["role:builder"] },
            reviewed: { version, approval: first.id },
          }
        )
      );
    const asItPublishes = await reviewing(1, publishNext);
    const late = await reviewing(1);
    const { results: kept } = await servingOf(id);
    let changed: string | undefined;
    const asItIsApproved = await reviewing(2, async () => {
      ({ id: changed } = await approve(["role:user"], 2));
    });
    const { results: theirs } = await servingOf(id);

    expect({
      asItPublishes,
      late,
      kept: kept.map((each) => each.id),
      asItIsApproved,
      theirs: theirs.map((each) => each.id),
    }).toStrictEqual({
      asItPublishes: "binding.conflict",
      late: "binding.conflict",
      kept: [first.id],
      asItIsApproved: "binding.conflict",
      theirs: [changed],
    });
  });
});
