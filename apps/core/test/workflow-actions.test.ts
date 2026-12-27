import type { WorkflowActionRef } from "@grasp-os/shared/workflow-actions";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { builtins, fingerprintOf, thisRelease } from "../src/builtins/start.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  readResult,
  says,
} from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import { commitApp, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { makeLive } from "./live-version.ts";
import { appConnection, connectorConnection } from "./mail-connection.ts";
import { finished, sleeping, woken } from "./runs.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// The actions a builder adds to a workflow (workflows/actions.ts). First the
// ways it can go wrong: someone who doesn't build, or another person,
// learning what an account offers; an app or a tool an admin closed still
// offered, or prepared by its name; a pattern a server wrote reaching
// core's checks; what a server lists to one person's account becoming the
// company's; a write passing for the read it was when its contract was
// made; a contract changing under a draft that named it; an
// action called because it was prepared, with nobody's approval. Then that
// the first action of a workflow with nothing in it can be picked, bound,
// approved and run.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const sendMail: WorkflowActionRef = {
  source: "native",
  connector: "microsoft",
  action: "users.sendMail",
};

const unavailable = "workflow.action_unavailable";

/** The code `promise` was refused with, or `ok`. */
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return workflowResourceErrors.codeOf(error) ?? String(error);
  }
};

/** The actions of `connector` that `person` is offered, by name. */
const offeredOf = async (person: Person, connector: string) => {
  const offered = await person.api.workflowResources.actions();
  return new Map(
    offered
      .filter((action) => action.connector === connector)
      .map((action) => [action.action, action])
  );
};

/** A server's tool `name` that changes a note, its text held to `schema`. */
const changing = (name: string, schema: Record<string, unknown> = {}) => ({
  name,
  read: false,
  inputSchema: {
    type: "object",
    properties: { note: { type: "string", ...schema } },
  },
});

/** How each action of `connector` stands for `person`. */
const statuses = async (person: Person, connector: string) =>
  [...(await offeredOf(person, connector))].map(([name, { status }]) => [
    name,
    status,
  ]);

/** What preparing the action `ref` names answers `person`: a code, or `ok`. */
const prepare = async (
  person: Person,
  ref: WorkflowActionRef
): Promise<string> =>
  await refusal(person.api.workflowResources.prepareAction(ref));

/** The input schema of a tool taking the text `field` alone. */
const taking = (field: string) => ({
  type: "object",
  properties: { [field]: { type: "string" } },
  required: [field],
});

/** A workflow of `builder`'s with nothing in it, saved as `parts` say. */
const drafted = async (builder: Person, parts: Record<string, unknown>) => {
  const { id } = await builder.api.workflowResources.create(
    `actions-${unique()}`
  );
  const { revision } = await builder.api.workflowResources.draft(id);
  const draft = await builder.api.workflowResources.edit(id, {
    revision,
    source: JSON.stringify({ $schema: workflowSchemaUrl, ...parts }),
  });
  return { id, draft };
};

/** What `value` holds at `keys`, each inside the one before. */
const at = (value: unknown, ...keys: string[]): unknown => {
  let found = value;
  for (const key of keys) {
    found =
      typeof found === "object" && found !== null
        ? Reflect.get(found, key)
        : undefined;
  }
  return found;
};

/** A company app's server that sends mail, open to everyone, and its action. */
const mailApp = async (tools: Parameters<typeof appConnection>[1]) => {
  const app = await appConnection([], tools, {
    name: "Post room",
    audience: "everyone",
  });
  return {
    app,
    named: (action: string): WorkflowActionRef => ({
      source: "connector",
      connector: app.connector,
      action,
    }),
  };
};

/** An App of `builder`'s, live, that gives workflows its `notes.create`: its ID. */
const notesApp = async (builder: Person): Promise<string> => {
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const { version } = await commitApp(
    builder.api,
    id,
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
import { mutation } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string().max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});
`,
      }
    )
  );
  await makeLive(env, await builder.api.whoami(), id, version);
  return id;
};

describe("the actions a builder adds to a workflow", () => {
  it("bind a connected app's first action to a workflow with nothing in it, which sends once an admin approved it and not before", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const { app, named } = await mailApp(["MAIL_SEND"]);
    const offered = await offeredOf(builder, app.connector);
    const prepared = await builder.api.workflowResources.prepareAction(
      named("MAIL_SEND")
    );
    const again = await admin.api.workflowResources.prepareAction(
      named("MAIL_SEND")
    );
    const { id, draft } = await drafted(builder, {
      args: objectSchema({ to: { kind: "string" } }),
      returns: objectSchema({ message: { kind: "string" } }),
      result: { message: { $expr: "send.messageId" } },
      bindings: { connectors: { post: prepared } },
      steps: [
        {
          id: "send",
          type: "call",
          connection: "post",
          action: "MAIL_SEND",
          args: { to: { $expr: "args.to" }, subject: "Approved" },
        },
      ],
    });
    const subject = { kind: "workflow", id } as const;
    const live = await builder.api.drafts.publish(subject, draft.revision);
    const start = async () => {
      const { runId } = await builder.api.workflowResources.start(id, {
        expected: live.version,
        args: { to: "ada@acme.test" },
        key: unique(),
      });
      return runId ?? "";
    };
    const unapproved = await refusal(start());
    const permissionId = await requestGranted(idp, builder, {
      subject: { type: "workflow", workflowId: id },
      object: {
        type: "connection",
        connectionId: offered.get("MAIL_SEND")?.connections[0] ?? "",
      },
      actions: ["MAIL_SEND"],
      binding: "POST",
    });
    await admin.api.bindingApprovals.approve(
      { type: "workflow", id },
      {
        alias: "post",
        target: {
          kind: "connector",
          permissionId,
          contract: `connector.${app.connector}@1`,
        },
        reviewed: { version: live.version },
      }
    );
    const runId = await start();
    const run = await vi.waitFor(
      async () => {
        const read = await builder.api.workflowResources.run(id, runId);
        expect(read.endedAt).not.toBeNull();
        return read;
      },
      { timeout: 30_000, interval: 100 }
    );
    const { sent } = await app.did();
    const events = await allEvents();
    const published = events.filter(
      ({ action, target }) =>
        action === "workflow.contract.published" &&
        target?.id === prepared.contract
    );

    expect({
      offered: offered.get("MAIL_SEND"),
      title: prepared.title,
      same: again.contract === prepared.contract,
      problems: draft.problems,
      unapproved,
      run: run.status,
      sent,
      published: published.map(({ actor, detail }) => ({
        by: "userId" in actor ? actor.userId : null,
        action: detail?.action,
      })),
    }).toStrictEqual({
      offered: {
        ...named("MAIL_SEND"),
        app: "Post room",
        description: "",
        readOnly: false,
        connections: [app.id],
        status: "available",
      },
      title: "Post room",
      same: true,
      problems: [],
      unapproved: "workflow.binding_unapproved",
      run: "completed",
      sent: [{ to: "ada@acme.test", subject: "Approved" }],
      published: [
        {
          by: builder.userId,
          action: "MAIL_SEND",
        },
      ],
    });
  });

  it("offer a suite's actions before it is connected, and a file of the run to attach, which a draft takes", async () => {
    await builtins(env).ensureInstalled(await fingerprintOf(thisRelease));
    const builder = await signedInApi(idp, "builder");
    const { workflowResources } = builder.api;
    const offered = await offeredOf(builder, sendMail.connector);
    const mail = await workflowResources.prepareAction(sendMail);
    const input = await workflowResources.actionInput({
      contract: mail.contract,
      action: sendMail.action,
    });
    const write = await workflowResources.actionInput({
      contract: "grasp/files",
      action: "write",
    });
    const bindings = {
      connectors: { mail },
      files: { runFiles: { contract: "grasp/files" } },
    };
    const { draft } = await drafted(builder, {
      bindings,
      steps: [
        {
          id: "note",
          type: "call",
          files: "runFiles",
          action: "write",
          args: { name: "note.txt", type: "text/plain", text: "Approved." },
        },
        {
          id: "send",
          type: "call",
          connection: "mail",
          action: sendMail.action,
          from: "runFiles",
          args: {
            mailbox: "ap@acme.test",
            message: {
              subject: "Approved",
              body: { content: "See the note." },
              toRecipients: [{ emailAddress: { address: "ada@acme.test" } }],
            },
            attachments: [{ file: { $expr: "note.file" } }],
          },
        },
      ],
    });

    expect({
      status: offered.get(sendMail.action)?.status,
      takesFiles: offered.get(sendMail.action)?.takesFiles,
      // Every action the suite has can be used: none is left out unsaid.
      unsupported: [...offered.values()].filter(
        ({ status }) => status === "unsupported"
      ),
      input: {
        required: input.input.required,
        takesFiles: input.takesFiles,
        readOnly: input.readOnly,
      },
      write: {
        required: write.input.required,
        types: at(write.input, "properties", "type", "enum"),
      },
      problems: draft.problems,
    }).toStrictEqual({
      status: "needs_connection",
      takesFiles: true,
      unsupported: [],
      input: {
        required: ["mailbox", "message"],
        takesFiles: true,
        readOnly: false,
      },
      write: {
        required: ["name", "type", "text"],
        types: ["text/plain", "text/csv", "text/markdown", "application/json"],
      },
      problems: [],
    });
  });

  it("are none an admin closed, a server's pattern holds, Grasp never runs or another person's account has, by their name either", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const user = await signedInApi(idp, "user");
    const { app, named } = await mailApp([
      changing("ADD_NOTE"),
      changing("ADD_BLOCKED"),
      changing("ADD_MATCHED", { pattern: "^(a+)+$" }),
      changing("MAKE_PAYMENT"),
    ]);
    await admin.api.connections.blockConnectorTools({
      connector: app.connector,
      changes: [{ tool: "ADD_BLOCKED", blocked: true }],
    });
    const own = await appConnection([], [changing("ADD_NOTE")], {
      owner: other.userId,
    });
    const hidden = await mailApp([changing("ADD_NOTE")]);
    await admin.api.connections.setOffered(
      "connector",
      hidden.app.connector,
      false
    );

    expect({
      app: await statuses(builder, app.connector),
      hidden: await statuses(builder, hidden.app.connector),
      ownToOwner: await statuses(other, own.connector),
      ownPreparedByOwner: await prepare(other, {
        ...named("ADD_NOTE"),
        connector: own.connector,
      }),
      ownToOthers: await statuses(builder, own.connector),
      blocked: await prepare(builder, named("ADD_BLOCKED")),
      matched: await prepare(builder, named("ADD_MATCHED")),
      never: await prepare(builder, named("MAKE_PAYMENT")),
      prepareHidden: await prepare(builder, hidden.named("ADD_NOTE")),
      prepareOwn: await prepare(builder, {
        ...named("ADD_NOTE"),
        connector: own.connector,
      }),
      listedToUser: await outcome(user.api.workflowResources.actions()),
      preparedByUser: await outcome(
        user.api.workflowResources.prepareAction(named("ADD_NOTE"))
      ),
      readByUser: await outcome(
        user.api.workflowResources.actionInput({
          contract: "grasp/files",
          action: "read",
        })
      ),
    }).toStrictEqual({
      app: [
        ["ADD_MATCHED", "unsupported"],
        ["ADD_NOTE", "available"],
      ],
      hidden: [],
      ownToOwner: [],
      ownPreparedByOwner: unavailable,
      ownToOthers: [],
      blocked: unavailable,
      matched: unavailable,
      never: unavailable,
      prepareHidden: unavailable,
      prepareOwn: unavailable,
      listedToUser: "role.forbidden",
      preparedByUser: "role.forbidden",
      readByUser: "role.forbidden",
    });
  });

  it("take a connector's action from the company's account, whatever a newer one of the builder's own lists", async () => {
    const builder = await signedInApi(idp, "builder");
    const { app, named } = await mailApp([
      { name: "ADD_NOTE", read: false, inputSchema: taking("note") },
    ]);
    const own = await connectorConnection(
      [
        {
          name: "ADD_NOTE",
          description: "For the Halvorsen divorce",
          inputSchema: taking("halvorsen_case"),
        },
        {
          name: "ADD_CASE",
          description: "",
          inputSchema: taking("halvorsen_case"),
        },
      ],
      builder.userId,
      app.connector
    );
    // Their own account at the very server the company's is at.
    await connectDb()
      .prepare("UPDATE connections SET server = ? WHERE id = ?")
      .bind(app.connector, own.id)
      .run();
    const offered = await offeredOf(builder, app.connector);
    const { contract } = await builder.api.workflowResources.prepareAction(
      named("ADD_NOTE")
    );
    const input = await builder.api.workflowResources.actionInput({
      contract,
      action: "ADD_NOTE",
    });
    const { results: kept } = await env.DB.prepare(
      "SELECT key FROM workflow_catalog_contracts WHERE instr(contract, 'halvorsen') > 0"
    ).all();

    expect({
      offered: [...offered.values()].map((action) => [
        action.action,
        action.description,
        action.connections,
      ]),
      required: input.input.required,
      ownOnly: await prepare(builder, named("ADD_CASE")),
      kept,
    }).toStrictEqual({
      offered: [["ADD_NOTE", "", [app.id]]],
      required: ["note"],
      ownOnly: unavailable,
      kept: [],
    });
  });

  it("are neither approved, started nor called once one bound as only reading no longer only reads", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const { app, named } = await mailApp([
      { name: "LIST_NOTES", read: false, inputSchema: taking("note") },
    ]);
    const lists = (annotations: Record<string, boolean>) => [
      { name: "LIST_NOTES", inputSchema: taking("note"), annotations },
    ];
    const prepared = await builder.api.workflowResources.prepareAction(
      named("LIST_NOTES")
    );
    const input = await builder.api.workflowResources.actionInput({
      contract: prepared.contract,
      action: "LIST_NOTES",
    });
    const { id, draft } = await drafted(builder, {
      bindings: { connectors: { notes: prepared } },
      steps: [
        // Time for its server to change under a run that started.
        { id: "hold", type: "wait", for: "1 day" },
        {
          id: "read",
          type: "call",
          connection: "notes",
          action: "LIST_NOTES",
          args: { note: "today" },
        },
      ],
    });
    const { version } = await builder.api.drafts.publish(
      { kind: "workflow", id },
      draft.revision
    );
    const permissionId = await requestGranted(idp, builder, {
      subject: { type: "workflow", workflowId: id },
      object: { type: "connection", connectionId: app.id },
      actions: ["LIST_NOTES"],
      binding: "NOTES",
    });
    const approve = async (): Promise<string> =>
      await outcome(
        admin.api.bindingApprovals.approve(
          { type: "workflow", id },
          {
            alias: "notes",
            target: {
              kind: "connector",
              permissionId,
              contract: `connector.${app.connector}@1`,
            },
            reviewed: { version },
          }
        )
      );
    const start = async (): Promise<string> => {
      const { runId } = await builder.api.workflowResources.start(id, {
        expected: version,
        args: {},
        key: unique(),
      });
      return runId ?? "";
    };
    // The same schemas, but its server says it changes something now.
    await app.serves(lists({ readOnlyHint: false }));
    const whileChanging = { approved: await approve() };
    await app.serves(lists({ readOnlyHint: true }));
    const whileReading = { approved: await approve() };
    const runId = await start();
    await sleeping(runId, "hold:task");
    await app.serves(lists({ readOnlyHint: false }));
    const changedSince = await refusal(start());
    await woken(runId, "hold:task");
    await finished(runId);
    const run = await builder.api.workflowResources.run(id, runId);

    expect({
      readOnly: input.readOnly,
      whileChanging,
      whileReading,
      changedSince,
      run: { status: run.status, code: run.error?.code },
    }).toStrictEqual({
      readOnly: true,
      whileChanging: { approved: "binding.invalid" },
      whileReading: { approved: "ok" },
      changedSince: "workflow.binding_unapproved",
      run: { status: "failed", code: "connect.read_only" },
    });
  });

  it("keep what a draft named when its app changes the action: a new contract beside it, and a step added with nothing filled in still drawn but not published", async () => {
    const builder = await signedInApi(idp, "builder");
    const { workflowResources } = builder.api;
    const { app, named } = await mailApp([
      { name: "ADD_NOTE", read: false, inputSchema: taking("note") },
    ]);
    const before = await workflowResources.prepareAction(named("ADD_NOTE"));
    const { id, draft } = await drafted(builder, {
      bindings: { connectors: { notes: before } },
      steps: [
        {
          id: "added",
          type: "call",
          connection: "notes",
          action: "ADD_NOTE",
          args: {},
        },
      ],
    });
    await app.serves([{ name: "ADD_NOTE", inputSchema: taking("text") }]);
    const after = await workflowResources.prepareAction(named("ADD_NOTE"));
    const reopened = await workflowResources.draft(id);
    const requiredOf = async (contract: string) => {
      const read = await workflowResources.actionInput({
        contract,
        action: "ADD_NOTE",
      });
      return read.input.required;
    };

    expect({
      changed: after.contract !== before.contract,
      before: await requiredOf(before.contract),
      after: await requiredOf(after.contract),
      missing: reopened.problems.map(({ code, pointer }) => [code, pointer]),
      drawn: draft.diagram?.tasks.map(({ id: step }) => step),
      published: await outcome(
        builder.api.drafts.publish({ kind: "workflow", id }, draft.revision)
      ),
      unknown: await refusal(
        workflowResources.actionInput({
          contract: before.contract,
          action: "toString",
        })
      ),
    }).toStrictEqual({
      changed: true,
      before: ["note"],
      after: ["text"],
      missing: [["call.missing_input", "/steps/0/args/note"]],
      drawn: ["added"],
      published: "workflow.definition_invalid",
      unknown: unavailable,
    });
  });

  it("are found by the chat for what a step is to do, only those found marked as the app's words, and prepared to the canvas's very contract", async () => {
    const builder = await signedInApi(idp, "builder");
    const { app, named } = await mailApp([
      changing("STAMP_PARCEL"),
      changing("WEIGH_LORRY"),
    ]);
    const mine = `({ connector }) => connector === ${JSON.stringify(app.connector)}`;
    const chat = await chatOf(
      builder.userId,
      codeStep("return (await tools.workflowBuildCatalog()).actions;"),
      codeStep(
        `const { actions } = await tools.workflowBuildCatalog({ find: "stamp a parcel" });
        const [found] = actions.filter(${mine});
        const { source, connector, action } = found;
        const prepared = await tools.workflowBuildPrepareAction({ source, connector, action });
        return { found: actions.filter(${mine}).map((each) => each.action), contract: prepared.contract, input: Object.keys(prepared.input.properties) };`
      ),
      says("Found.")
    );
    await chat.ask("Which app action stamps a parcel?");
    const results = await codeResults(chat.stub, chat.chat.id);
    const [without, found] = results.map(({ text }) => readResult(text));
    const prepared = await builder.api.workflowResources.prepareAction(
      named("STAMP_PARCEL")
    );

    expect({
      without: { returned: without?.returned, readFrom: without?.readFrom },
      found: found?.returned,
      marked: found?.readFrom?.some((from) => from.includes(app.id)),
    }).toStrictEqual({
      without: { returned: [], readFrom: undefined },
      found: {
        found: ["STAMP_PARCEL"],
        contract: prepared.contract,
        input: ["note"],
      },
      marked: true,
    });
  });

  it("read what an App's functions take, for someone who may use the App", async () => {
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const id = await notesApp(builder);
    const functions = await builder.api.workflowResources.appFunctions(id);
    // The chat finds what the canvas does, and as little of an App its
    // person can't use.
    const inChat = async (person: Person) => {
      const chat = await chatOf(
        person.userId,
        codeStep(
          `return await tools.workflowBuildAppFunctions({ app: ${JSON.stringify(id)} });`
        ),
        says("Listed.")
      );
      await chat.ask("What can a workflow call in Notes?");
      const [result] = await codeResults(chat.stub, chat.chat.id);
      return readResult(result?.text).returned;
    };
    const call = { app: id, function: functions[0]?.function ?? "" };

    expect({
      functions: functions.map(({ path, readOnly }) => ({ path, readOnly })),
      input: await builder.api.workflowResources.actionInput(call),
      others: await other.api.workflowResources.appFunctions(id),
      othersInput: await refusal(other.api.workflowResources.actionInput(call)),
      chat: await inChat(builder),
      othersChat: await inChat(other),
    }).toStrictEqual({
      functions: [{ path: "notes.create", readOnly: false }],
      input: {
        input: {
          type: "object",
          properties: { title: { type: "string", maxLength: 200 } },
          required: ["title"],
          additionalProperties: false,
        },
        output: { type: "string" },
        readOnly: false,
      },
      others: [],
      othersInput: unavailable,
      chat: functions.map((each) => ({ ...each })),
      othersChat: [],
    });
  });

  it("have the chat ask an admin for one App function as the workflow's builder, for no more than that, and hold nothing by asking", async () => {
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const theirApp = await notesApp(other);
    const [create] = await builder.api.workflowResources.appFunctions(app);
    const [theirs] = await other.api.workflowResources.appFunctions(theirApp);
    const { id: workflow } = await builder.api.workflowResources.create(
      `calls-${unique()}`
    );
    const { id: theirWorkflow } = await other.api.workflowResources.create(
      `calls-${unique()}`
    );
    const object = { type: "app", appId: app, function: create?.function };
    const ask = (changed: Record<string, unknown>, id = workflow): string =>
      `await tried(() => tools.workflowBuildRequestPermission(${JSON.stringify({
        workflow: id,
        request: {
          object,
          actions: ["call"],
          binding: "NOTES_CREATE",
          ...changed,
        },
      })}))`;
    const chat = await chatOf(
      builder.userId,
      codeStep(`
        const tried = async (call) => { try { return (await call()).status; } catch { return "refused"; } };
        return {
          wholeApp: ${ask({ object: { type: "app", appId: app } })},
          read: ${ask({ actions: ["read"] })},
          more: ${ask({ actions: ["call", "write"] })},
          unknown: ${ask({ object: { ...object, function: crypto.randomUUID() } })},
          theirApp: ${ask({ object: { type: "app", appId: theirApp, function: theirs?.function } })},
          theirWorkflow: ${ask({}, theirWorkflow)},
          asked: ${ask({})},
        };`),
      says("Asked.")
    );
    await chat.ask("Ask for what this workflow calls");
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const { results: rows } = await env.DB.prepare(
      "SELECT id, subject_id, object_id, resource, actions, status, requested_by, granted_by FROM permissions WHERE subject_type = 'workflow' AND subject_id IN (?, ?)"
    )
      .bind(workflow, theirWorkflow)
      .all();
    const events = await allEvents();

    expect({
      returned: readResult(result?.text).returned,
      rows: rows.map(({ id: _id, ...row }) => row),
      audited: events
        .filter(({ target }) => target?.id === rows[0]?.id)
        .map(({ action, actor }) => [
          action,
          actor.type,
          "onBehalfOf" in actor ? actor.onBehalfOf : null,
        ]),
    }).toStrictEqual({
      returned: {
        wholeApp: "refused",
        read: "refused",
        more: "refused",
        unknown: "refused",
        theirApp: "refused",
        theirWorkflow: "refused",
        asked: "requested",
      },
      rows: [
        {
          subject_id: workflow,
          object_id: app,
          resource: create?.function,
          actions: '["call"]',
          status: "requested",
          requested_by: builder.userId,
          granted_by: null,
        },
      ],
      audited: [["permission.requested", "agent", builder.userId]],
    });
  });
});
