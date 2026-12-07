import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { memberOf } from "../src/auth/identity.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
import { newTeam } from "./admin-teams.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { publishAs } from "./workflow-publishing.ts";

// A workflow's live version drawn, for its Steps on the canvas, read over
// the RPC as each person reaches it (`workflowResources.published`). What
// could go wrong, and is tried here: someone it isn't shared with reads
// it; someone it is shared with reads the draft, a change not yet live;
// the drawing carries what the definition holds and only its builders
// may read (a model step's prompt, a condition's expression, a
// parameter's value and label, a sensitive parameter, an error's
// message); and a deleted workflow is still drawn. Anyone it is shared
// with, as a person or through a team, reads what runs: its steps, by ID
// and title, and what each acts on.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** Words that must never leave in the drawing. */
const secrets = {
  prompt: "Ask whether the supplier is on the blocklist",
  expression: "params.threshold > args.amount",
  value: "4711-secret-threshold",
  label: "Approval threshold",
  sensitive: "Supplier portal key",
  message: "The supplier is blocked for a reason only builders know",
  change: "A change not yet live",
} as const;

const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/** A step that waits a second, `id`, titled `title`. */
const pause = (id: string, title: string) => ({
  id,
  title,
  type: "wait",
  for: "1 second",
});

/**
 * The live definition: a model step with its prompt, a decision guarded
 * by a parameter, a stop, and a sensitive parameter; `model`, a model
 * contract, is what the model step may call.
 */
const liveDefinition = (model: string, more: unknown[] = []): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    params: {
      threshold: {
        label: secrets.label,
        type: { kind: "string", default: secrets.value },
        sensitive: false,
      },
      portalKey: { label: secrets.sensitive, type: { kind: "string" } },
    },
    permissions: { ai: { contract: model } },
    args: objectSchema({ amount: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status: "done" },
    steps: [
      pause("fetch", "Fetch the invoice"),
      {
        id: "assess",
        type: "generate",
        instructions: secrets.prompt,
        input: { amount: { $expr: "args.amount" } },
        returns: objectSchema({ line: { kind: "string" } }),
      },
      {
        id: "check",
        type: "if",
        condition: { $expr: secrets.expression },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [
          {
            id: "stop",
            type: "raise",
            error: { code: "invoice.blocked", message: secrets.message },
          },
        ],
        else: [pause("pause", "Wait a moment")],
      },
      ...more,
    ],
  });

/** A model contract `admin` publishes, which a workflow's model step names. */
const modelContract = async (admin: Person): Promise<string> => {
  const key = `judge-${unique()}`;
  await admin.api.workflowResources.publishContract({ key, kind: "model" });
  return key;
};

/** A workflow of `builder`'s, its first version live, then a change in its draft only. */
const liveWorkflow = async (
  builder: Person,
  model: string
): Promise<string> => {
  const { id } = await builder.api.workflowResources.create(
    `drawn-${unique()}`
  );
  await publishAs(builder, id, liveDefinition(model));
  const by = await memberOf(env, builder.userId);
  if (by === undefined) {
    throw new Error("Expected the builder to be a member");
  }
  const draft = await workflowDraft(env, by, id);
  await editWorkflowDraft(env, by, id, {
    revision: draft.revision,
    source: liveDefinition(model, [pause("later", secrets.change)]),
  });
  return id;
};

/** Every step's ID in a drawing, nested ones too. */
const idsOf = (tasks: readonly DiagramTask[]): string[] =>
  tasks.flatMap((task) => [
    task.id,
    ...task.scopes.flatMap((scope) => idsOf(scope.tasks)),
  ]);

describe("a workflow's live version drawn", () => {
  it("is drawn for anyone it is shared with, as a person or through a team, never with the draft's change or what only its builders may read, and for nobody else", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const [user, teammate, stranger] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const team = await newTeam(admin, [teammate]);
    const workflow = await liveWorkflow(builder, await modelContract(admin));
    await builder.api.workflowResources.members.add(workflow, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await builder.api.workflowResources.members.add(workflow, {
      type: "team",
      id: team,
      role: "user",
    });

    const shown = await user.api.workflowResources.published(workflow);
    const throughTeam =
      await teammate.api.workflowResources.published(workflow);
    const said = JSON.stringify(shown);

    expect({
      version: shown?.version,
      steps: idsOf(shown?.diagram.tasks ?? []),
      sameForTeam: JSON.stringify(throughTeam) === said,
      leaked: Object.entries(secrets)
        .filter(([, words]) => said.includes(words))
        .map(([name]) => name),
      stranger: await outcome(
        stranger.api.workflowResources.published(workflow)
      ),
    }).toStrictEqual({
      version: 1,
      steps: ["fetch", "assess", "check", "stop", "pause"],
      sameForTeam: true,
      leaked: [],
      stranger: "workflow.resource_unavailable",
    });
  });

  it("draws nothing before its first version, and is refused once the workflow is deleted", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const user = await signedInApi(idp, "user");
    const { id } = await builder.api.workflowResources.create(
      `drawn-${unique()}`
    );
    await builder.api.workflowResources.members.add(id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const before = await user.api.workflowResources.published(id);
    const live = await liveWorkflow(builder, await modelContract(admin));
    await builder.api.workflowResources.members.add(live, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await builder.api.workflowResources.delete(live);

    expect({
      before,
      deleted: await outcome(user.api.workflowResources.published(live)),
    }).toStrictEqual({
      before: null,
      deleted: "workflow.resource_unavailable",
    });
  });
});
