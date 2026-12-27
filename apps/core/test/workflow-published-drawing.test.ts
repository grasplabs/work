import { readDefinition } from "@grasp-os/runtime/definition";
import type {
  DiagramApp,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { memberOf } from "../src/auth/identity.ts";
import { revokeBinding } from "../src/bindings/approvals.ts";
import { revokePermission } from "../src/permissions/permissions.ts";
import { publishCatalogContract } from "../src/workflows/catalog.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflows/editor.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { newTeam } from "./admin-teams.ts";
import { testApp } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import {
  connectHubspot,
  connectingAdmin,
  crmWorkflow,
  listsContacts,
} from "./hubspot-workflow.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { appConnection } from "./mail-connection.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { setup as soul } from "./teammate-review.ts";
import { connectDb } from "./test-env.ts";
import { publishAs, publishDefinition } from "./workflow-publishing.ts";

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
    bindings: { model: { contract: model } },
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

/** Each step's app in a drawing, by the step's ID. */
const appsOf = (
  tasks: readonly DiagramTask[] | undefined
): Record<string, DiagramApp | null> =>
  Object.fromEntries((tasks ?? []).map(({ id, app }) => [id, app]));

/** Each step's app, by the step's ID, those in the lists it holds too. */
const nestedAppsOf = (
  tasks: readonly DiagramTask[]
): Record<string, DiagramApp | null> =>
  Object.fromEntries(
    tasks.flatMap(({ id, app, scopes }) => [
      [id, app],
      ...Object.entries(nestedAppsOf(scopes.flatMap((scope) => scope.tasks))),
    ])
  );

/** What each step calls, as far as its drawing says. */
const callsIn = (tasks: readonly DiagramTask[] | undefined) =>
  tasks?.map(({ id, kind, app, builtin }) => [id, kind, app, builtin]);

/** The Notes App, with one query, `titles`, as its code exports it. */
const notes = () =>
  testApp(
    {
      tables: {
        notes: {
          fields: { title: "v.string()" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
    },
    {
      "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(10);
    return notes.map((note) => note.title);
  },
});
`,
    }
  );

/** The ID the latest version of App `app` gives its one function. */
const onlyFunctionOf = async (app: string): Promise<string> => {
  const row = await env.DB.prepare(
    "SELECT definition FROM app_versions WHERE app_id = ? ORDER BY version DESC LIMIT 1"
  )
    .bind(app)
    .first<{ definition: string }>();
  const { functions } = readDefinition(JSON.parse(row?.definition ?? "null"));
  const [only] = functions;
  if (only === undefined) {
    throw new Error("Expected the App to have a function");
  }
  return only.id;
};

// Which app each step acts in (workflows/step-apps.ts), as its card
// shows it, read over the RPC. What could go wrong, and is tried here: a
// connection's account, its ID or who approved it leaving with the
// drawing; an app named for a step no admin approved a connection for, or
// whose approval, permission or connection is gone, in a run's trace too;
// an entry an admin hid, or someone else's personal connection, named to
// a reader; and an App's title told to someone who may not open the App,
// a builder of the workflow included.
/** The catalog app of a connection to a connector, as a step names it. */
const appOf = ({ connector }: { connector: string }) => ({
  kind: "connection",
  source: "connector",
  id: connector,
});

describe("a step's app in a workflow's drawing", () => {
  it("names the catalog app an admin approved a connection of, never the connection, and no longer once the approval, the permission or the connection goes", async () => {
    const by = await connectingAdmin(idp);
    const connected = await connectHubspot(by);
    const hubspot = connected.id;
    const hubspotApp = appOf(connected);
    // The account's name, as the provider would tell it: what must not
    // leave with the drawing.
    const account = `Sales ${unique()}`;
    await connectDb()
      .prepare("UPDATE connections SET account_name = ? WHERE id = ?")
      .bind(account, hubspot)
      .run();
    const [kept, unapproved, unpermitted] = await Promise.all([
      crmWorkflow(by, hubspot),
      crmWorkflow(by, hubspot),
      crmWorkflow(by, hubspot),
    ]);
    const reader = await signedInApi(idp, "user");
    await Promise.all(
      [kept, unapproved, unpermitted].map(
        async ({ id }) =>
          await shareWorkflowResource(env, by.identity, id, {
            type: "person",
            id: reader.userId,
            role: "user",
          })
      )
    );
    const listed = await by.connections.list();
    const read = await reader.api.workflowResources.published(kept.id);
    const draft = await by.workflowResources.draft(kept.id);
    const said = JSON.stringify(read);

    await revokeBinding(
      env,
      by.identity,
      { type: "workflow", id: unapproved.id },
      unapproved.approval
    );
    await revokePermission(env, by.identity, unpermitted.permission);
    const [afterRevoking, afterUnpermitting, stillKept] = await Promise.all([
      reader.api.workflowResources.published(unapproved.id),
      reader.api.workflowResources.published(unpermitted.id),
      reader.api.workflowResources.published(kept.id),
    ]);
    await by.connections.disconnect(hubspot);
    const afterDisconnecting = await reader.api.workflowResources.published(
      kept.id
    );

    expect({
      read: appsOf(read?.diagram.tasks),
      draft: appsOf(draft.diagram?.tasks),
      account: listed.find(({ id }) => id === hubspot)?.accountName,
      leaked: [hubspot, account, by.identity.userId].filter((words) =>
        said.includes(words)
      ),
      afterRevoking: appsOf(afterRevoking?.diagram.tasks),
      afterUnpermitting: appsOf(afterUnpermitting?.diagram.tasks),
      stillKept: appsOf(stillKept?.diagram.tasks),
      afterDisconnecting: appsOf(afterDisconnecting?.diagram.tasks),
    }).toStrictEqual({
      // `mail` waits for an admin: no app is named for it yet.
      read: { crm: hubspotApp, mail: null },
      draft: { crm: hubspotApp, mail: null },
      account,
      leaked: [],
      afterRevoking: { crm: null, mail: null },
      afterUnpermitting: { crm: null, mail: null },
      stillKept: { crm: hubspotApp, mail: null },
      afterDisconnecting: { crm: null, mail: null },
    });
  });

  it("names an app to a reader only as their catalog lists it: not one an admin hid, nor someone else's personal connection", async () => {
    const by = await connectingAdmin(idp);
    const [reader, owner] = await Promise.all([
      signedInApi(idp, "user"),
      connectingAdmin(idp),
    ]);
    // Two shared connections, each to a connector of its own, and one of
    // someone else's own.
    const [offered, hidden, personal] = await Promise.all([
      appConnection([], ["HUBSPOT_LIST_CONTACTS"], { audience: "everyone" }),
      appConnection([], ["HUBSPOT_LIST_CONTACTS"], { audience: "everyone" }),
      appConnection([], ["HUBSPOT_LIST_CONTACTS"], {
        owner: owner.identity.userId,
      }),
    ]);
    const [shared, unoffered, theirs] = await Promise.all([
      crmWorkflow(by, offered.id, { aliases: ["crm"] }),
      crmWorkflow(by, hidden.id, { aliases: ["crm"] }),
      crmWorkflow(owner, personal.id, { aliases: ["crm"] }),
    ]);
    await Promise.all(
      [shared, unoffered].map(
        async ({ id }) =>
          await shareWorkflowResource(env, by.identity, id, {
            type: "person",
            id: reader.userId,
            role: "user",
          })
      )
    );
    // An admin hides its entry, as the catalog's own tests do.
    await env.DB.prepare(
      "INSERT INTO hidden_connectors (source, connector_id, hidden_by, hidden_at) VALUES ('connector', ?, ?, ?)"
    )
      .bind(hidden.connector, by.identity.userId, Date.now())
      .run();
    onTestFinished(async () => {
      await env.DB.prepare(
        "DELETE FROM hidden_connectors WHERE source = 'connector' AND connector_id = ?"
      )
        .bind(hidden.connector)
        .run();
    });

    const [
      sharedToReader,
      hiddenToReader,
      hiddenToAdmin,
      theirsToAdmin,
      theirsToOwner,
    ] = await Promise.all([
      reader.api.workflowResources.published(shared.id),
      reader.api.workflowResources.published(unoffered.id),
      by.workflowResources.published(unoffered.id),
      by.workflowResources.published(theirs.id),
      owner.workflowResources.published(theirs.id),
    ]);

    expect({
      sharedToReader: appsOf(sharedToReader?.diagram.tasks),
      hiddenToReader: appsOf(hiddenToReader?.diagram.tasks),
      hiddenToAdmin: appsOf(hiddenToAdmin?.diagram.tasks),
      theirsToAdmin: appsOf(theirsToAdmin?.diagram.tasks),
      theirsToOwner: appsOf(theirsToOwner?.diagram.tasks),
    }).toStrictEqual({
      sharedToReader: { crm: appOf(offered) },
      hiddenToReader: { crm: null },
      hiddenToAdmin: {
        crm: appOf(hidden),
      },
      theirsToAdmin: { crm: null },
      theirsToOwner: { crm: appOf(personal) },
    });
  });

  it("names the app of a run's version in its trace while its approval holds", async () => {
    const by = await connectingAdmin(idp);
    const connected = await connectHubspot(by);
    const hubspot = connected.id;
    const hubspotApp = appOf(connected);
    // The call sits in a branch no run takes: the run ends at once.
    const workflow = await crmWorkflow(by, hubspot, {
      aliases: ["crm"],
      stepOf: (alias) => ({
        id: "skipped",
        type: "if",
        condition: { $expr: "false" },
        // oxlint-disable-next-line unicorn/no-thenable -- an if step's list is its then
        then: [listsContacts(alias)],
      }),
    });
    const admin = await memberOf(env, by.identity.userId);
    if (admin === undefined) {
      throw new Error("Expected the admin to be a member");
    }
    const { runId } = await startWorkflow(
      workflow.connecting,
      { type: "person", person: admin },
      workflow.id,
      { expected: 1, args: {}, key: unique() }
    );
    if (runId === null) {
      throw new Error("The start made a run");
    }
    await vi.waitFor(
      async () => {
        const run = await resourceRunFor(env, admin, workflow.id, runId);
        expect(run.endedAt).not.toBeNull();
      },
      { timeout: 30_000, interval: 100 }
    );
    // A later version calls nothing: the trace draws the run's own.
    await publishDefinition(
      env,
      admin,
      workflow.id,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({}),
        returns: objectSchema({ status: { kind: "string" } }),
        result: { status: "done" },
        steps: [pause("rest", "Rest")],
      })
    );

    const approved = await by.workflowResources.runTrace(workflow.id, runId);
    await revokeBinding(
      env,
      by.identity,
      { type: "workflow", id: workflow.id },
      workflow.approval
    );
    const revoked = await by.workflowResources.runTrace(workflow.id, runId);

    expect({
      approved: nestedAppsOf(approved.diagram.tasks),
      revoked: nestedAppsOf(revoked.diagram.tasks),
    }).toStrictEqual({
      approved: { skipped: null, crm: hubspotApp },
      revoked: { skipped: null, crm: null },
    });
  });

  it("tells a call to the Brain, the run's files or a Soul, by its name, from one to an app it can't name, in the draft and live", async () => {
    const by = await connectingAdmin(idp);
    const reader = await signedInApi(idp, "user");
    const [files, mail] = [`files-${unique()}`, `mail-${unique()}`];
    const { teammateId } = await reader.api.teammates.create({
      ...soul,
      key: crypto.randomUUID(),
    });
    await publishCatalogContract(env, by.identity, {
      key: files,
      kind: "files",
    });
    // Its action is called as one on files is.
    const nothing = JSON.stringify({
      descriptorVersion: 1,
      kind: "object",
      presence: "required",
      nullable: false,
      fields: {},
    });
    await publishCatalogContract(env, by.identity, {
      key: mail,
      kind: "connector",
      operations: { list: { input: nothing, output: nothing } },
    });
    const { id } = await by.workflowResources.create(`calls-${unique()}`);
    await publishDefinition(
      env,
      by.identity,
      id,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({}),
        returns: objectSchema({}),
        result: {},
        bindings: {
          files: { runFiles: { contract: files } },
          connectors: { mail: { contract: mail } },
          teammates: { ada: { teammate: teammateId } },
        },
        steps: [
          {
            id: "asked",
            type: "call",
            brain: "brain",
            action: "recall",
            args: { question: "Who signs?", budget: { tokens: 800 } },
          },
          {
            id: "kept",
            type: "call",
            files: "runFiles",
            action: "list",
            args: {},
          },
          {
            id: "mailed",
            type: "call",
            connection: "mail",
            action: "list",
            args: {},
          },
          {
            id: "drafted",
            type: "call",
            teammate: "ada",
            action: "draft",
            args: { to: "ben@acme.test", subject: "Hello", task: "Say hello." },
          },
        ],
      })
    );
    await shareWorkflowResource(env, by.identity, id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const [draft, live] = await Promise.all([
      by.workflowResources.draft(id),
      reader.api.workflowResources.published(id),
    ]);
    const calls = [
      ["asked", "call", null, "brain"],
      ["kept", "call", null, "files"],
      ["mailed", "call", null, undefined],
      [
        "drafted",
        "call",
        {
          kind: "teammate",
          teammateId,
          name: soul.name,
          hue: soul.hue,
          shape: soul.shape,
          variant: soul.variant,
        },
        "teammate",
      ],
    ];

    expect({
      draft: callsIn(draft.diagram?.tasks),
      live: callsIn(live?.diagram.tasks),
    }).toStrictEqual({ draft: calls, live: calls });
  });

  it("names an App by its title only to those who may open the App, a builder of the workflow included", async () => {
    const builder = await signedInApi(idp, "builder");
    const [stranger, member, coBuilder] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    const { version } = await commitApp(builder.api, app, notes());
    const admin = await signedInApi(idp, "admin");
    await makeLive(env, await admin.api.whoami(), app, version);
    await builder.api.apps.members.add(app, {
      type: "person",
      id: member.userId,
      role: "user",
    });
    const titles = await onlyFunctionOf(app);
    const { id } = await builder.api.workflowResources.create(
      `notes-${unique()}`
    );
    await publishAs(
      builder,
      id,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({}),
        returns: objectSchema({}),
        result: {},
        bindings: {
          apps: { notes: { app, functions: { [titles]: "notes.titles" } } },
        },
        steps: [{ id: "listed", type: "call", app: "notes", function: titles }],
      })
    );
    for (const [reader, role] of [
      [stranger, "user"],
      [member, "user"],
      [coBuilder, "builder"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one share after the other
      await builder.api.workflowResources.members.add(id, {
        type: "person",
        id: reader.userId,
        role,
      });
    }
    const [byStranger, byMember, byBuilder, coBuilt, coBuilderDraft] =
      await Promise.all([
        stranger.api.workflowResources.published(id),
        member.api.workflowResources.published(id),
        builder.api.workflowResources.published(id),
        coBuilder.api.workflowResources.published(id),
        coBuilder.api.workflowResources.draft(id),
      ]);
    const notesApp = { kind: "app", title: "Notes" };

    expect({
      stranger: appsOf(byStranger?.diagram.tasks),
      member: appsOf(byMember?.diagram.tasks),
      builder: appsOf(byBuilder?.diagram.tasks),
      coBuilder: appsOf(coBuilt?.diagram.tasks),
      // The draft can't call an App they can't open: not drawn at all.
      coBuilderDraft: coBuilderDraft.diagram,
      coBuilderTold: [coBuilt, coBuilderDraft].some((answer) =>
        JSON.stringify(answer).includes("Notes")
      ),
    }).toStrictEqual({
      stranger: { listed: null },
      member: { listed: notesApp },
      builder: { listed: notesApp },
      coBuilder: { listed: null },
      coBuilderDraft: null,
      coBuilderTold: false,
    });
  });
});
