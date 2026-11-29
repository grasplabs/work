import { createAuditEvent } from "@grasp-os/shared/audit";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DraftChange, Writer } from "../src/draft-store.ts";
import { draftWatch } from "../src/durable-objects.ts";
import {
  chatsOfObject,
  checkpointsOfObject,
  discardInObject,
  draftOfObject,
  restoreInObject,
  whoOf,
  writeToObject,
} from "../src/object-drafts.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { publish } from "../src/publish.ts";
import {
  editWorkflowDraft,
  workflowDraft,
  workflowDrafted,
} from "../src/workflow-editor.ts";
import {
  createWorkflowResource,
  deleteWorkflowResource,
  eraseDeletedDrafts,
  workflowKind,
} from "../src/workflow-resources.ts";
import { allEvents, loggedEvents } from "./audit-events.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-run-harness.ts";
import { outcome, unique } from "./sign-in.ts";

// A workflow's draft in its own object (draft-store.ts, in draft-watch.ts),
// from its threat model: it follows what core's database made live, also
// when a Worker of the release before made it (the 15 minutes after a
// deploy), refuses a call read at an older generation, answers a change
// sent again under its key as landed and refuses its key with another,
// writes nothing once erased, and is erased by the clock when its
// deletion's erasure failed. Each test makes its own people and workflows.

/** Writes `text` into workflow `id`'s draft over the revision it is at. */
const saved = async (by: Identity, id: string, text: string) => {
  const { revision } = await workflowDraft(env, by, id);
  return await editWorkflowDraft(env, by, id, { revision, source: text });
};

/** A workflow of `by`'s, its draft written `text` and published. */
const publishedWorkflow = async (by: Identity, text: string) => {
  const workflow = await createWorkflowResource(env, by, `flow-${unique()}`);
  await saved(by, workflow.id, text);
  const { revision } = await workflowDraft(env, by, workflow.id);
  await publish(env, workflowKind, by, workflow.id, revision);
  return workflow;
};

/** How many rows `table` of workflow `id`'s draft object holds. */
const rowsOf = async (
  id: string,
  table: "draft" | "checkpoints" | "blobs"
): Promise<number> =>
  await runInDurableObject(
    draftWatch(env, { kind: "workflow", id }),
    (_object, state) => {
      const [row] = state.storage.sql
        .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
        .toArray();
      return row?.n ?? 0;
    }
  );

/**
 * Whether `statements` are the batch that makes a version live: the one
 * that records which draft revision it was made from.
 */
const activates = (statements: readonly D1PreparedStatement[]): boolean =>
  statements.some((statement) =>
    /^update "workflow_resources" set "draft_from_revision"/iu.test(
      String(Reflect.get(statement, "statement"))
    )
  );

/** `env` with workflow drafts' objects whose `method` fails as `failure` says. */
const objectsFailing = (method: string, failure: () => Error): Env => ({
  ...env,
  DRAFT_WATCHES: new Proxy(env.DRAFT_WATCHES, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "getByName" && typeof value === "function") {
        return (key: string): unknown =>
          new Proxy(Reflect.apply(value, target, [key]), {
            get: (stub, called): unknown =>
              called === method
                ? async () => {
                    await Promise.resolve();
                    throw failure();
                  }
                : Reflect.get(stub, called),
          });
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  }),
});

describe("a workflow's draft in its own object", () => {
  it("starts from the version live, whatever the central draft tables still hold for it", async () => {
    const ada = await person("builder");
    const first = greetingOf(undefined, "v1");
    const workflow = await publishedWorkflow(ada, first);
    // As a Worker of the release before writes it, in the minutes after
    // a deploy: never read by this one.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO drafts (subject_kind, subject_id, base, revision, definition, updated_at, updated_by) VALUES ('workflow', ?, 1, 7, NULL, ?, ?)"
      ).bind(workflow.id, Date.now(), ada.userId),
      env.DB.prepare(
        "INSERT INTO draft_files (subject_kind, subject_id, path, content) VALUES ('workflow', ?, 'workflow.json', ?)"
      ).bind(workflow.id, greetingOf(undefined, "Old")),
    ]);
    const draft = await workflowDraft(env, ada, workflow.id);

    expect({ source: draft.source, revision: draft.revision }).toStrictEqual({
      source: first,
      revision: 2,
    });
  });

  it("carries the draft onto a version a Worker of the release before made live, a roll back of its own too, as the system's, nothing lost", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const two = await workflowDraft(env, ada, workflow.id);
    await publish(env, workflowKind, ada, workflow.id, two.revision);
    const mine = greetingOf(undefined, "Mine");
    await saved(ada, workflow.id, mine);
    // That release goes back to version 1, saying nothing of who did or
    // of a draft revision.
    await env.DB.prepare(
      "UPDATE workflow_resources SET current_version = 1 WHERE id = ?"
    )
      .bind(workflow.id)
      .run();

    const drafted = await workflowDrafted(env, ada, workflow.id);
    const draft = await draftOfObject(drafted);
    const [carried] = await checkpointsOfObject(drafted);
    const { source } = await workflowDraft(env, ada, workflow.id);
    const events = await allEvents(drafted.subject);

    expect({
      draft: { base: draft.base, changed: draft.changed },
      carried: { base: carried?.base, personId: carried?.personId },
      source,
      saved: events
        .filter(
          ({ action, target, detail }) =>
            action === "draft.saved" &&
            target?.id === workflow.id &&
            detail.base === 1
        )
        .map(({ actor }) => actor.type),
    }).toStrictEqual({
      draft: { base: 1, changed: ["workflow.json"] },
      carried: { base: 1, personId: null },
      source: mine,
      saved: ["system"],
    });
  });

  it("follows a publish whose object heard nothing as made by who published it, never by who reads next", async () => {
    const ada = await person("builder");
    const bo = await person("admin");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const { revision } = await workflowDraft(env, ada, workflow.id);
    const mine = greetingOf(undefined, "Mine");
    // Bo publishes what Ada wrote; Ada writes again as it goes live, and
    // the object's fast path to follow the publish is lost.
    const lossy = objectsFailing(
      "activated",
      () => new Error("Network connection lost.")
    );
    const racing: Env = {
      ...lossy,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            if (activates(statements)) {
              await saved(ada, workflow.id, mine);
            }
            return await target.batch(statements);
          };
        },
      }),
    };
    await publish(racing, workflowKind, bo, workflow.id, revision);
    // Ada only opens the editor.
    const { source } = await workflowDraft(env, ada, workflow.id);
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const [carried] = await checkpointsOfObject(drafted);
    const events = await allEvents(drafted.subject);

    expect({
      source,
      carried: carried?.personId,
      saved: events
        .filter(
          ({ action, target, detail }) =>
            action === "draft.saved" &&
            target?.id === workflow.id &&
            detail.base === 2
        )
        .map(({ actor }) =>
          actor.type === "person" ? actor.userId : actor.type
        ),
    }).toStrictEqual({ source: mine, carried: bo.userId, saved: [bo.userId] });
  });

  it("keeps who published the version live, when a publish whose answer was lost is tried again after another", async () => {
    const ada = await person("builder");
    const bo = await person("admin");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const { revision } = await workflowDraft(env, ada, workflow.id);
    // Ada's publish lands and its answer is lost; Bo publishes another
    // before her batch is tried again.
    let lost = false;
    const lossy: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (!lost && activates(statements)) {
              lost = true;
              const { revision: bos } = await saved(
                bo,
                workflow.id,
                greetingOf(undefined, "v3")
              );
              // The log out of reach meanwhile: Ada's event stays in the
              // outbox, as her retry finds it.
              await publish(
                {
                  ...env,
                  AUDIT_LOG: new Proxy(env.AUDIT_LOG, {
                    get: (): never => {
                      throw new Error("The audit log is out of reach.");
                    },
                  }),
                },
                workflowKind,
                bo,
                workflow.id,
                bos
              );
              throw new Error("Network connection lost.");
            }
            return result;
          };
        },
      }),
    };
    await outcome(publish(lossy, workflowKind, ada, workflow.id, revision));
    const row = await env.DB.prepare(
      "SELECT current_version AS version, draft_made_live_by AS madeBy FROM workflow_resources WHERE id = ?"
    )
      .bind(workflow.id)
      .first<{ version: number; madeBy: string }>();
    const madeBy: unknown = JSON.parse(row?.madeBy ?? "null");

    expect({
      lost,
      version: row?.version,
      madeBy:
        typeof madeBy === "object" && madeBy !== null && "personId" in madeBy
          ? madeBy.personId
          : null,
    }).toStrictEqual({ lost: true, version: 3, madeBy: bo.userId });
  });

  it("keeps what is live as it first met it, refusing a call read before a publish since", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { subject, live: before } = await workflowDrafted(
      env,
      ada,
      workflow.id
    );
    const object = draftWatch(env, subject);
    // A publish the object never heard of moves the generation on, and a
    // read made after it is the object's first call.
    await env.DB.prepare(
      "UPDATE workflow_resources SET draft_generation = draft_generation + 1 WHERE id = ?"
    )
      .bind(workflow.id)
      .run();
    const { live: after } = await workflowDrafted(env, ada, workflow.id);
    await object.draft(after);
    const late = await outcome(
      object.write(
        before,
        { ...whoOf(ada), chat: null, detail: {} },
        {
          over: 0,
          key: crypto.randomUUID(),
          changes: { "workflow.json": greetingOf(undefined, "Late") },
        }
      )
    );

    expect({
      late,
      rows: await rowsOf(workflow.id, "checkpoints"),
    }).toStrictEqual({ late: "draft.conflict", rows: 0 });
  });

  it("restores a version from before the one live as the draft, live untouched, and publishes it as a new version", async () => {
    const ada = await person("builder");
    const first = greetingOf(undefined, "v1");
    const workflow = await publishedWorkflow(ada, first);
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const two = await workflowDraft(env, ada, workflow.id);
    await publish(env, workflowKind, ada, workflow.id, two.revision);
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const { revision } = await draftOfObject(drafted);
    const restored = await restoreInObject(
      drafted,
      ada,
      { version: 1 },
      revision
    );
    const live = await env.DB.prepare(
      "SELECT current_version AS version FROM workflow_resources WHERE id = ?"
    )
      .bind(workflow.id)
      .first<{ version: number }>();
    const again = await publish(
      env,
      workflowKind,
      ada,
      workflow.id,
      restored.revision
    );
    const events = await allEvents(drafted.subject);
    const { source } = await workflowDraft(env, ada, workflow.id);

    expect({
      restored: { base: restored.base, touched: restored.touched },
      live: live?.version,
      again: again.version,
      source,
      audited: events
        .filter(
          ({ action, target }) =>
            action === "draft.restored" && target?.id === workflow.id
        )
        .map(({ detail }) => detail.version),
    }).toStrictEqual({
      restored: { base: 2, touched: ["workflow.json"] },
      live: 2,
      again: 3,
      source: first,
      audited: [1],
    });
  });

  it("refuses the second of two publishes of one revision once the first went live", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const { revision } = await workflowDraft(env, ada, workflow.id);
    // The second reads the draft, then the first publishes it whole
    // before the second goes on.
    let first: Promise<unknown> | undefined;
    const racing: Env = {
      ...env,
      DRAFT_WATCHES: new Proxy(env.DRAFT_WATCHES, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (name === "getByName" && typeof value === "function") {
            return (key: string): unknown =>
              new Proxy(Reflect.apply(value, target, [key]), {
                get: (stub, called): unknown => {
                  const method: unknown = Reflect.get(stub, called);
                  return called === "files" && typeof method === "function"
                    ? async (...args: unknown[]) => {
                        const read: unknown = await Reflect.apply(
                          method,
                          stub,
                          args
                        );
                        first ??= publish(
                          env,
                          workflowKind,
                          ada,
                          workflow.id,
                          revision
                        );
                        await first;
                        return read;
                      }
                    : method;
                },
              });
          }
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };

    const second = await outcome(
      publish(racing, workflowKind, ada, workflow.id, revision)
    );
    const live = await env.DB.prepare(
      "SELECT current_version AS version FROM workflow_resources WHERE id = ?"
    )
      .bind(workflow.id)
      .first<{ version: number }>();

    expect({ second, live: live?.version }).toStrictEqual({
      second: "draft.conflict",
      live: 2,
    });
  });

  it("answers a write sent again as landed after Build it kept a checkpoint, and Build it's own again as the one it kept", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { subject, live } = await workflowDrafted(env, ada, workflow.id);
    const object = draftWatch(env, subject);
    const writer: Writer = { ...whoOf(ada), chat: null, detail: {} };
    const change: DraftChange = {
      over: 0,
      key: crypto.randomUUID(),
      changes: { "workflow.json": greetingOf(undefined, "Once") },
    };
    const made: Writer = {
      ...writer,
      chat: {
        workspaceId: personalWorkspaceId(ada.userId),
        chatId: chatIdSchema.parse(crypto.randomUUID()),
        turnId: null,
        callId: "plan",
      },
    };
    const madeKey = crypto.randomUUID();
    const written = await object.write(live, writer, change);
    await object.keepMade(live, made, madeKey);
    const again = await outcome(object.write(live, writer, change));
    const keptAgain = await outcome(object.keepMade(live, made, madeKey));
    const draft = await object.draft(live);

    expect({
      again,
      keptAgain,
      revision: draft.revision,
      checkpoints: await rowsOf(workflow.id, "checkpoints"),
    }).toStrictEqual({
      again: "ok",
      keptAgain: "ok",
      revision: written.revision,
      checkpoints: 2,
    });
  });

  it("refuses a call read at an older generation than one it followed", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const before = await workflowDrafted(env, ada, workflow.id);
    const { revision } = await draftOfObject(before);
    await publish(env, workflowKind, ada, workflow.id, revision);
    const after = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );

    await expect(
      outcome(
        writeToObject(before, ada, {
          revision: after.revision,
          changes: { "workflow.json": greetingOf(undefined, "Late") },
        })
      )
    ).resolves.toBe("draft.conflict");
  });

  it("answers a change sent again under its key as landed, once, and refuses its key with another change", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { subject, live } = await workflowDrafted(env, ada, workflow.id);
    const object = draftWatch(env, subject);
    const writer: Writer = { ...whoOf(ada), chat: null, detail: {} };
    const change: DraftChange = {
      over: 0,
      key: crypto.randomUUID(),
      changes: { "workflow.json": greetingOf(undefined, "Once") },
    };
    await object.write(live, writer, change);
    const again = await object.write(live, writer, change);
    const other = await outcome(
      object.write(live, writer, {
        ...change,
        changes: { "workflow.json": greetingOf(undefined, "Other") },
      })
    );
    const events = await allEvents(subject);

    expect({
      revision: again.revision,
      other,
      checkpoints: await rowsOf(workflow.id, "checkpoints"),
      saved: events.filter(
        ({ action, target }) =>
          action === "draft.saved" && target?.id === workflow.id
      ).length,
    }).toStrictEqual({
      revision: 1,
      other: "draft.invalid",
      checkpoints: 1,
      saved: 1,
    });
  });

  it("keeps a discard as an empty checkpoint, audited, refusing a write over the revision before it and restoring what it discarded", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const kept = greetingOf(undefined, "Kept");
    const { revision } = await saved(ada, workflow.id, kept);
    const drafted = await workflowDrafted(env, ada, workflow.id);
    await discardInObject(drafted, ada, revision);
    const stale = await outcome(
      editWorkflowDraft(env, ada, workflow.id, { revision, source: kept })
    );
    const [discarded, written] = await checkpointsOfObject(drafted);
    await restoreInObject(
      drafted,
      ada,
      { checkpoint: written?.number ?? 0 },
      revision + 1
    );
    const restored = await workflowDraft(env, ada, workflow.id);
    const events = await allEvents(drafted.subject);

    expect({
      stale,
      discarded: { changes: discarded?.changes, touched: discarded?.touched },
      restored: restored.source,
      audited: events
        .filter(({ target }) => target?.id === workflow.id)
        .map(({ action }) => action)
        .filter((action) => action.startsWith("draft.")),
    }).toStrictEqual({
      stale: "draft.conflict",
      discarded: { changes: 0, touched: ["workflow.json"] },
      restored: kept,
      audited: ["draft.saved", "draft.discarded", "draft.restored"],
    });
  });

  it("keeps one checkpoint for an agent's turn, amended after a restart of its object, among the chats that worked on it", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const workspaceId = personalWorkspaceId(ada.userId);
    const chat = {
      workspaceId,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      turnId: `turn-${unique()}`,
      callId: "call-1",
    };
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const first = await writeToObject(drafted, ada, {
      revision: 0,
      changes: { "workflow.json": greetingOf(undefined, "First") },
      chat,
    });
    await runInDurableObject(drafted.object(), (_object, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await writeToObject(drafted, ada, {
      revision: first.revision,
      changes: { "workflow.json": greetingOf(undefined, "Second") },
      chat: { ...chat, callId: "call-2" },
    });

    const checkpoints = await checkpointsOfObject(drafted);

    expect({
      checkpoints: checkpoints.map(({ number, callId, chatId }) => ({
        number,
        callId,
        chatId,
      })),
      chats: await chatsOfObject(drafted, workspaceId),
    }).toStrictEqual({
      checkpoints: [{ number: 1, callId: "call-2", chatId: chat.chatId }],
      chats: [chat.chatId],
    });
  });

  it("is erased once its workflow is deleted: a write read before lands nothing", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    await saved(ada, workflow.id, greetingOf(undefined, "Secret default"));
    const before = await workflowDrafted(env, ada, workflow.id);
    await deleteWorkflowResource(env, ada, workflow.id);
    const late = await outcome(
      writeToObject(before, ada, {
        revision: 1,
        changes: { "workflow.json": greetingOf(undefined, "Late") },
      })
    );

    expect({
      late,
      read: await outcome(workflowDraft(env, ada, workflow.id)),
      rows: await Promise.all([
        rowsOf(workflow.id, "draft"),
        rowsOf(workflow.id, "checkpoints"),
        rowsOf(workflow.id, "blobs"),
      ]),
    }).toStrictEqual({
      late: "draft.conflict",
      read: "workflow.resource_unavailable",
      rows: [0, 0, 0],
    });
  });

  it("keeps what it audited through its erase, until the log has it", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
    const object = draftWatch(env, { kind: "workflow", id: workflow.id });
    // An event its outbox still holds as the erase begins.
    const held = createAuditEvent(
      {
        actor: { type: "system" },
        action: "draft.saved",
        target: { type: "workflow_resource", id: workflow.id },
        detail: {},
      },
      "core"
    );
    await runInDurableObject(object, (_object, state) => {
      state.storage.sql.exec(
        "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)",
        held.id,
        JSON.stringify(held),
        Date.now()
      );
    });
    await object.erase();
    const logged = await loggedEvents();

    expect(logged.some(({ id }) => id === held.id)).toBeTruthy();
  });

  it("refuses a change once its audit outbox holds as much as it may, nothing landed", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { revision } = await workflowDraft(env, ada, workflow.id);
    const object = draftWatch(env, { kind: "workflow", id: workflow.id });
    // The log out of reach for long: the outbox at its bound.
    await runInDurableObject(object, (_object, state) => {
      for (let at = 0; at < 10_000; at += 1) {
        state.storage.sql.exec(
          "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, '{}', 0)",
          `held-${String(at)}`
        );
      }
    });
    const refused = await outcome(
      editWorkflowDraft(env, ada, workflow.id, {
        revision,
        source: greetingOf(undefined, "Unaudited"),
      })
    );
    const landed = await rowsOf(workflow.id, "checkpoints");
    await runInDurableObject(object, (_object, state) => {
      state.storage.sql.exec("DELETE FROM audit_outbox");
    });

    expect({ refused: refused === "ok", landed }).toStrictEqual({
      refused: false,
      landed: 0,
    });
  });

  it("arms its alarm with a change it audits, and delivers what it holds at that alarm after a restart, or as it opens", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
    const subject = { kind: "workflow", id: workflow.id } as const;
    const armed = await runInDurableObject(
      draftWatch(env, subject),
      async (_object, state) => await state.storage.getAlarm()
    );
    /** An event committed with its change, its delivery cut short. */
    const held = async () => {
      const event = createAuditEvent(
        {
          actor: { type: "system" },
          action: "draft.saved",
          target: { type: "workflow_resource", id: workflow.id },
          detail: {},
        },
        "core"
      );
      await runInDurableObject(draftWatch(env, subject), (_object, state) => {
        state.storage.sql.exec(
          "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)",
          event.id,
          JSON.stringify(event),
          Date.now()
        );
      });
      await runInDurableObject(draftWatch(env, subject), (_object, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      return event.id;
    };
    const atAlarm = await held();
    await runDurableObjectAlarm(draftWatch(env, subject));
    const afterAlarm = await loggedEvents();
    const atOpen = await held();
    const { live } = await workflowDrafted(env, ada, workflow.id);
    await draftWatch(env, subject).draft(live);
    await vi.waitFor(async () => {
      const logged = await loggedEvents();
      expect(logged.some(({ id }) => id === atOpen)).toBeTruthy();
    });

    expect({
      armed: armed !== null,
      atAlarm: afterAlarm.some(({ id }) => id === atAlarm),
    }).toStrictEqual({ armed: true, atAlarm: true });
  });

  it("is erased by the clock when its erasure at the deletion failed", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    await saved(ada, workflow.id, greetingOf(undefined, "Secret default"));
    await deleteWorkflowResource(
      objectsFailing("erase", () => new Error("Network connection lost.")),
      ada,
      workflow.id
    );
    const owed = await rowsOf(workflow.id, "checkpoints");
    await eraseDeletedDrafts(env);
    const erased = await env.DB.prepare(
      "SELECT draft_erased_at IS NOT NULL AS erased FROM workflow_resources WHERE id = ?"
    )
      .bind(workflow.id)
      .first<{ erased: number }>();

    expect({
      owed,
      left: await rowsOf(workflow.id, "checkpoints"),
      erased: erased?.erased,
    }).toStrictEqual({ owed: 1, left: 0, erased: 1 });
  });

  it("is unavailable, to try again, from an object still on the release before", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const lacking = objectsFailing(
      "files",
      () =>
        new TypeError('The RPC receiver does not implement the method "files".')
    );

    await expect(
      outcome(workflowDraft(lacking, ada, workflow.id))
    ).resolves.toBe("draft.unavailable");
  });

  it("leaves its revision where it is when a Worker of the release before tells it of one", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { revision } = await saved(
      ada,
      workflow.id,
      greetingOf(undefined, "Mine")
    );
    await draftWatch(env, { kind: "workflow", id: workflow.id }).revised(40);
    const draft = await workflowDraft(env, ada, workflow.id);

    expect({ revision: draft.revision, source: draft.source }).toStrictEqual({
      revision,
      source: greetingOf(undefined, "Mine"),
    });
  });

  it("answers a publish whose batch landed but whose answer was lost as made, the draft emptied over it once", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const { revision } = await workflowDraft(env, ada, workflow.id);
    let lost = false;
    const lossy: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (!lost && activates(statements)) {
              lost = true;
              throw new Error("Network connection lost.");
            }
            return result;
          };
        },
      }),
    };

    const live = await publish(lossy, workflowKind, ada, workflow.id, revision);
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const draft = await draftOfObject(drafted);
    const [emptied] = await checkpointsOfObject(drafted);
    const events = await allEvents(drafted.subject);

    expect({
      lost,
      live: live.version,
      draft: { base: draft.base, changed: draft.changed },
      emptied: { base: emptied?.base, changes: emptied?.changes },
      published: events.filter(
        ({ action, target }) =>
          action === "version.published" && target?.id === workflow.id
      ).length,
    }).toStrictEqual({
      lost: true,
      live: 2,
      draft: { base: 2, changed: [] },
      emptied: { base: 2, changes: 0 },
      published: 2,
    });
  });
});
