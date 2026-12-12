import { createAuditEvent } from "@grasp-os/shared/audit";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { wakeFor } from "../src/alarms.ts";
import { eraseOwedDrafts } from "../src/draft-erasures.ts";
import type { DraftChange, Writer } from "../src/draft-store.ts";
import { draftWatch } from "../src/durable-objects.ts";
import type { Drafted } from "../src/object-drafts.ts";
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
  workflowKind,
} from "../src/workflow-resources.ts";
import { allEvents, loggedEvents } from "./audit-events.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-run-harness.ts";
import { outcome, unique } from "./sign-in.ts";

// A workflow's draft in its own object (draft-store.ts, in draft-watch.ts),
// from its threat model: it follows what core's database made live, also
// when its object heard nothing of it, refuses a call read at an older
// generation, answers a change sent again under its key as landed and
// refuses its key with another, writes nothing once erased, and is erased
// by the clock when its deletion's erasure failed. Each test makes its own
// people and workflows.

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
  await runInDurableObject(draftWatch(env, id), (_object, state) => {
    const [row] = state.storage.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
      .toArray();
    return row?.n ?? 0;
  });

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
  it("keeps what core's database made live without its object hearing, a roll back of its own too, setting the draft's own change aside to restore, as the system's", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const two = await workflowDraft(env, ada, workflow.id);
    await publish(env, workflowKind, ada, workflow.id, two.revision);
    const mine = greetingOf(undefined, "Mine");
    await saved(ada, workflow.id, mine);
    // Core's database goes back to version 1, saying nothing of who did
    // or of a draft revision.
    await env.DB.prepare(
      "UPDATE workflow_resources SET current_version = 1 WHERE id = ?"
    )
      .bind(workflow.id)
      .run();

    const drafted = await workflowDrafted(env, ada, workflow.id);
    const draft = await draftOfObject(drafted);
    const points = await checkpointsOfObject(drafted);
    const [carried] = points;
    const kept = points.find((point) => point.kept);
    const { source } = await workflowDraft(env, ada, workflow.id);
    const events = await allEvents(drafted.subject);
    // The draft as it was, kept: restored, nothing lost.
    await restoreInObject(
      await workflowDrafted(env, ada, workflow.id),
      ada,
      { checkpoint: kept?.number ?? 0 },
      draft.revision
    );
    const restored = await workflowDraft(env, ada, workflow.id);

    expect({
      draft: { base: draft.base, changed: draft.changed },
      carried: {
        base: carried?.base,
        personId: carried?.personId,
        setAside: carried?.setAside,
      },
      source,
      saved: events
        .filter(
          ({ action, target, detail }) =>
            action === "draft.saved" &&
            target?.id === workflow.id &&
            detail.base === 1
        )
        .map(({ actor, detail }) => [actor.type, detail.setAside]),
      restored: restored.source,
    }).toStrictEqual({
      // Its definition went back as the draft changed it: what is live
      // stays, the draft's own set aside.
      draft: { base: 1, changed: [] },
      carried: { base: 1, personId: null, setAside: ["definition"] },
      source: greetingOf(undefined, "v1"),
      saved: [["system", "definition"]],
      restored: mine,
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
    const object = draftWatch(env, subject.id);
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
          changes: {},
          definition: greetingOf(undefined, "Late"),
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
      restored: { base: 2, touched: ["definition"] },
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
    const object = draftWatch(env, subject.id);
    const writer: Writer = { ...whoOf(ada), chat: null, detail: {} };
    const change: DraftChange = {
      over: 0,
      key: crypto.randomUUID(),
      changes: {},
      definition: greetingOf(undefined, "Once"),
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
          changes: {},
          definition: greetingOf(undefined, "Late"),
        })
      )
    ).resolves.toBe("draft.conflict");
  });

  it("answers a change sent again under its key as landed, once, and refuses its key with another change", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { subject, live } = await workflowDrafted(env, ada, workflow.id);
    const object = draftWatch(env, subject.id);
    const writer: Writer = { ...whoOf(ada), chat: null, detail: {} };
    const change: DraftChange = {
      over: 0,
      key: crypto.randomUUID(),
      changes: {},
      definition: greetingOf(undefined, "Once"),
    };
    await object.write(live, writer, change);
    const again = await object.write(live, writer, change);
    const other = await outcome(
      object.write(live, writer, {
        ...change,
        changes: {},
        definition: greetingOf(undefined, "Other"),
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
      discarded: { changes: 0, touched: ["definition"] },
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
      changes: {},
      definition: greetingOf(undefined, "First"),
      chat,
    });
    await runInDurableObject(
      draftWatch(env, drafted.subject.id),
      (_object, state) => {
        state.abort("Restarted by the test");
      }
    ).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await writeToObject(drafted, ada, {
      revision: first.revision,
      changes: {},
      definition: greetingOf(undefined, "Second"),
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
        changes: {},
        definition: greetingOf(undefined, "Late"),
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
    const object = draftWatch(env, workflow.id);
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

  it("refuses a change once its audit outbox holds as much as it may, nothing landed, and still answers a read", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { revision } = await workflowDraft(env, ada, workflow.id);
    const object = draftWatch(env, workflow.id);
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
    const read = await outcome(workflowDraft(env, ada, workflow.id));
    const landed = await rowsOf(workflow.id, "checkpoints");
    await runInDurableObject(object, (_object, state) => {
      state.storage.sql.exec("DELETE FROM audit_outbox");
    });

    expect({ refused, read, landed }).toStrictEqual({
      refused: "audit.outbox_full",
      read: "ok",
      landed: 0,
    });
  });

  it("sets its alarm with a change it audits, which delivers it after the object went away, and clears it once nothing is held", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const subject = { kind: "workflow", id: workflow.id } as const;
    const object = draftWatch(env, subject.id);
    const before = await runInDurableObject(
      object,
      async (_object, state) => await state.storage.getAlarm()
    );
    // The log out of reach as the change commits: nothing delivers it but
    // the alarm the change set.
    const reach = env.AUDIT_LOG;
    Reflect.set(
      env,
      "AUDIT_LOG",
      new Proxy(reach, {
        get: (): never => {
          throw new Error("The audit log is out of reach.");
        },
      })
    );
    try {
      await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
    } finally {
      Reflect.set(env, "AUDIT_LOG", reach);
    }
    const armed = await runInDurableObject(
      object,
      async (_object, state) => await state.storage.getAlarm()
    );
    await runInDurableObject(object, (_object, state) => {
      state.abort("Gone before its delivery");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const fired = await runDurableObjectAlarm(draftWatch(env, subject.id));
    const logged = await loggedEvents();
    const after = await runInDurableObject(
      draftWatch(env, subject.id),
      async (_object, state) => ({
        alarm: await state.storage.getAlarm(),
        held: state.storage.sql.exec("SELECT id FROM audit_outbox").toArray()
          .length,
      })
    );

    expect({
      before,
      armed: armed !== null,
      fired,
      delivered: logged.some(
        ({ action, target }) =>
          action === "draft.saved" && target?.id === workflow.id
      ),
      after,
    }).toStrictEqual({
      before: null,
      armed: true,
      fired: true,
      delivered: true,
      after: { alarm: null, held: 0 },
    });
  });

  it("keeps its alarm set from the moment it reopens with events held, the log still out of reach", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const subject = { kind: "workflow", id: workflow.id } as const;
    const reach = env.AUDIT_LOG;
    Reflect.set(
      env,
      "AUDIT_LOG",
      new Proxy(reach, {
        get: (): never => {
          throw new Error("The audit log is out of reach.");
        },
      })
    );
    try {
      await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
      await runInDurableObject(
        draftWatch(env, subject.id),
        (_object, state) => {
          state.abort("Gone before its delivery");
        }
      ).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      const reopened = await runInDurableObject(
        draftWatch(env, subject.id),
        async (object, state) => {
          const cleared = vi.spyOn(state.storage, "deleteAlarm");
          await object.alarm();
          return {
            cleared: cleared.mock.calls.length,
            armed: (await state.storage.getAlarm()) !== null,
          };
        }
      );

      expect(reopened).toStrictEqual({ cleared: 0, armed: true });
    } finally {
      Reflect.set(env, "AUDIT_LOG", reach);
      await runDurableObjectAlarm(draftWatch(env, subject.id));
    }
  });

  it("sets an object's one alarm for the soonest of its duties, and the next once that one is done", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const object = draftWatch(env, workflow.id);
    const soon = Date.now() + 60_000;
    const later = soon + 60_000;
    const alarms = await runInDurableObject(object, async (_object, state) => {
      wakeFor(state, [() => later, () => soon, () => null]);
      const first = await state.storage.getAlarm();
      // The first duty done: the other's time stays.
      wakeFor(state, [() => later, () => null]);
      const second = await state.storage.getAlarm();
      wakeFor(state, [() => null]);
      return { first, second, none: await state.storage.getAlarm() };
    });

    expect(alarms).toStrictEqual({ first: soon, second: later, none: null });
  });

  it("moves a draft discarded as a publish went live onto the new version, empty, and carries a restore made then", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    /** Publishes the draft at `revision`, `meanwhile` landing after its batch and before any follow. */
    const racing = async (
      meanwhile: (before: Drafted) => Promise<unknown>,
      revision: number
    ) => {
      const before = await workflowDrafted(env, ada, workflow.id);
      const lossy = objectsFailing(
        "activated",
        () => new Error("Network connection lost.")
      );
      await publish(
        {
          ...lossy,
          DB: new Proxy(env.DB, {
            get: (target, name): unknown => {
              if (name !== "batch") {
                const value: unknown = Reflect.get(target, name);
                return typeof value === "function" ? value.bind(target) : value;
              }
              return async (statements: D1PreparedStatement[]) => {
                const result = await target.batch(statements);
                if (activates(statements)) {
                  await meanwhile(before);
                }
                return result;
              };
            },
          }),
        },
        workflowKind,
        ada,
        workflow.id,
        revision
      );
    };
    // A discard, read before the publish, lands after its batch.
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const second = await workflowDraft(env, ada, workflow.id);
    await racing(async (before) => {
      await discardInObject(before, ada, second.revision);
    }, second.revision);
    const discarded = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );
    // A restore of the first version, read before the next publish, lands
    // after its batch.
    await saved(ada, workflow.id, greetingOf(undefined, "v3"));
    const third = await workflowDraft(env, ada, workflow.id);
    await racing(
      async (before) =>
        await restoreInObject(before, ada, { version: 1 }, third.revision),
      third.revision
    );
    const { source } = await workflowDraft(env, ada, workflow.id);
    const draft = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );

    expect({
      discarded: { base: discarded.base, changed: discarded.changed },
      restored: { base: draft.base, source },
    }).toStrictEqual({
      discarded: { base: 2, changed: [] },
      restored: { base: 3, source: greetingOf(undefined, "v1") },
    });
  });

  it("keeps its draft over the same version when two changes of what is live went by unheard, and follows a first call that only follows", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const two = await workflowDraft(env, ada, workflow.id);
    await publish(env, workflowKind, ada, workflow.id, two.revision);
    const mine = greetingOf(undefined, "Mine");
    await saved(ada, workflow.id, mine);
    const before = await checkpointsOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );
    // Back and forth by a release before, the object hearing nothing.
    for (const version of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await env.DB.prepare(
        "UPDATE workflow_resources SET current_version = ? WHERE id = ?"
      )
        .bind(version, workflow.id)
        .run();
    }
    const { source } = await workflowDraft(env, ada, workflow.id);
    const after = await checkpointsOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );
    // A workflow whose object first hears of it by being told to follow.
    const fresh = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const { subject, live } = await workflowDrafted(env, ada, fresh.id);
    await env.DB.prepare(
      "UPDATE workflow_resources SET draft_generation = draft_generation + 1 WHERE id = ?"
    )
      .bind(fresh.id)
      .run();
    const now = await workflowDrafted(env, ada, fresh.id);
    await draftWatch(env, subject.id).activated(now.live);
    const late = await outcome(
      draftWatch(env, subject.id).write(
        live,
        { ...whoOf(ada), chat: null, detail: {} },
        {
          over: 0,
          key: crypto.randomUUID(),
          changes: {},
          definition: greetingOf(undefined, "Late"),
        }
      )
    );

    expect({
      source,
      checkpoints: after.length - before.length,
      late,
    }).toStrictEqual({ source: mine, checkpoints: 0, late: "draft.conflict" });
  });

  it("is erased when its workflow is deleted during a restore from a version, nothing of the restore left", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "Secret default"));
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const { revision } = await draftOfObject(drafted);
    await Promise.all([
      outcome(restoreInObject(drafted, ada, { version: 1 }, revision)),
      deleteWorkflowResource(env, ada, workflow.id),
    ]);

    await expect(
      Promise.all([
        rowsOf(workflow.id, "draft"),
        rowsOf(workflow.id, "checkpoints"),
        rowsOf(workflow.id, "blobs"),
      ])
    ).resolves.toStrictEqual([0, 0, 0]);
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
    await eraseOwedDrafts(env);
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

  it("answers a publish whose batch landed and whose answer was lost after the outbox drained as made, with its label", async () => {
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
              // Delivered to the log before the publish asks: its event
              // no longer in the outbox.
              await target.prepare("DELETE FROM audit_outbox").run();
              throw new Error("Network connection lost.");
            }
            return result;
          };
        },
      }),
    };

    const live = await publish(lossy, workflowKind, ada, workflow.id, revision);
    const row = await env.DB.prepare(
      "SELECT label FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 2"
    )
      .bind(workflow.id)
      .first<{ label: string }>();

    expect({
      lost,
      live: { version: live.version, label: live.label },
      label: typeof row?.label,
    }).toStrictEqual({
      lost: true,
      live: { version: 2, label: row?.label },
      label: "string",
    });
  });

  it("reads a draft whose checkpoint holds a workflow.json from before as its definition alone, unchanged", async () => {
    const ada = await person("builder");
    const first = greetingOf(undefined, "v1");
    const workflow = await publishedWorkflow(ada, first);
    // Its object follows the publish: its draft empty over version 1.
    await workflowDraft(env, ada, workflow.id);
    // As a release before kept a draft: its definition as a file.
    await runInDurableObject(draftWatch(env, workflow.id), (_object, state) => {
      const { sql } = state.storage;
      const [head] = sql
        .exec<{ head: number }>("SELECT head FROM draft")
        .toArray();
      const content = greetingOf(undefined, "Old");
      sql.exec(
        "INSERT OR IGNORE INTO blobs (sha256, content) VALUES (?, ?)",
        "old",
        content
      );
      sql.exec(
        "UPDATE checkpoints SET files = ? WHERE number = ?",
        JSON.stringify({ "workflow.json": "old" }),
        head?.head ?? 0
      );
    });

    const drafted = await workflowDrafted(env, ada, workflow.id);
    const draft = await draftOfObject(drafted);
    const [newest] = await checkpointsOfObject(drafted);
    const { revision, source } = await workflowDraft(env, ada, workflow.id);

    expect({
      draft: {
        changed: draft.changed,
        definition: draft.definitionChanged,
      },
      newest: { touched: newest?.touched, changes: newest?.changes },
      source,
      published: await outcome(
        publish(env, workflowKind, ada, workflow.id, revision)
      ),
    }).toStrictEqual({
      draft: { changed: [], definition: false },
      newest: { touched: [], changes: 0 },
      source: first,
      published: "draft.empty",
    });
  });

  it("refuses a file change, holding its definition alone, which it writes and reads as an App's", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const definition = greetingOf(undefined, "Mine");
    const asFile = await outcome(
      writeToObject(drafted, ada, {
        revision: 0,
        changes: { "workflow.json": definition },
      })
    );
    const written = await writeToObject(drafted, ada, {
      revision: 0,
      changes: {},
      definition,
    });
    const { source } = await workflowDraft(env, ada, workflow.id);

    expect({
      asFile,
      written: {
        revision: written.revision,
        changed: written.changed,
        definition: written.definitionChanged,
      },
      source,
    }).toStrictEqual({
      asFile: "draft.invalid",
      written: { revision: 1, changed: [], definition: true },
      source: definition,
    });
  });
});
