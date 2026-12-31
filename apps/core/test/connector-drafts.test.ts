import { auditEventTypeOf } from "@grasp-os/shared/audit-log";
import { clientConnectorLimits } from "@grasp-os/shared/client-connectors";
import type { DraftTold } from "@grasp-os/shared/drafts";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { Subject } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { eraseOwedDrafts } from "../src/apps/drafts/erasures.ts";
import { writeToObject } from "../src/apps/drafts/object-drafts.ts";
import {
  connectorDrafted,
  createClientConnector,
  deleteClientConnector,
} from "../src/connections/client-connectors.ts";
import { connectorDraft } from "../src/platform/durable-objects.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// A client connector's draft, kept in its own object
// (connections/connector-draft.ts) and read and written through `drafts` as an
// App's is, from its threat model: only the company's admins and builders read
// or write it; it grows only within its limits; an App's or a workflow's draft
// is never reached as a connector's, nor a connector's as theirs; a deleted
// connector's draft is erased, by the clock when that fails as it is
// deleted, and a write read before its deletion lands nothing. Each test
// makes its own people and connectors.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** `person` as core's own functions take who acts. */
const identityOf = ({ userId }: Person, role: Role): Identity => ({
  userId,
  email: `${userId}@acme.test`,
  name: "Person",
  role,
  teams: [],
  staff: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

/** A builder, signed in, with their API and who they are to core. */
const builder = async () => {
  const signed = await signedInApi(idp, "builder");
  return { ...signed, by: identityOf(signed, "builder") };
};

/** A connector of `by`'s, titled after the test. */
const connectorOf = async (by: Identity): Promise<Subject> => {
  const { id } = await createClientConnector(env, by, `Warehouse ${unique()}`);
  return { kind: "connector", id };
};

/** How many rows `table` of connector `id`'s draft object holds. */
const rowsOf = async (
  id: string,
  table: "draft" | "checkpoints" | "blobs"
): Promise<number> =>
  await runInDurableObject(connectorDraft(env, id), (_object, state) => {
    const [row] = state.storage.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
      .toArray();
    return row?.n ?? 0;
  });

/** Whether connector `id`'s draft is recorded erased: 1, or 0 while owed. */
const erasedOf = async (id: string): Promise<number | undefined> => {
  const row = await env.DB.prepare(
    "SELECT draft_erased_at IS NOT NULL AS erased FROM client_connectors WHERE id = ?"
  )
    .bind(id)
    .first<{ erased: number }>();
  return row?.erased;
};

/**
 * The log's events on connector `subject`, their actions, target types and
 * the type the log files each under (`auditEventTypeOf`), by action: its database's and its draft object's outboxes reach the log
 * in either order.
 */
const eventsOn = async (subject: Subject) => {
  const events = await allEvents(subject);
  return events
    .filter(({ target }) => target?.id === subject.id)
    .map((event) => ({
      action: event.action,
      type: event.target?.type,
      filed: auditEventTypeOf(event),
    }))
    .toSorted((one, other) => one.action.localeCompare(other.action));
};

/** Core's env with every connector draft object refusing `erase`, as one out of reach. */
const eraseFailing = (): Env => ({
  ...env,
  CONNECTOR_DRAFTS: new Proxy(env.CONNECTOR_DRAFTS, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "getByName" && typeof value === "function") {
        return (key: string): unknown =>
          new Proxy(Reflect.apply(value, target, [key]), {
            get: (stub, called): unknown =>
              called === "erase"
                ? async () => {
                    await Promise.resolve();
                    throw new Error("Network connection lost.");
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

/** A connector's source as an agent writes it. */
const source = (tool: string): string =>
  `import { defineConnector } from "@grasp-os/sdk/connector";\n\nexport default defineConnector({ tools: { ${JSON.stringify(tool)}: {} } });\n`;

/**
 * An OpenAPI document of `bytes` bytes, all ASCII: the same operation
 * listed again under ever new paths, as a large vendor's spec lists
 * hundreds.
 */
const openApiOf = (bytes: number): string => {
  const head =
    "openapi: 3.1.0\ninfo:\n  title: Warehouse\n  version: 1.0.0\npaths:\n";
  const lines = [head];
  let { length } = head;
  for (let path = 0; length < bytes; path += 1) {
    const operation = `  /v1/stock/${path}:\n    get:\n      operationId: getStock${path}\n      responses:\n        "200":\n          description: The stock level of one product.\n`;
    lines.push(operation);
    length += operation.length;
  }
  return lines.join("").slice(0, bytes);
};

describe("a client connector's draft", () => {
  it("is written and read back by a builder through drafts, as an App's is", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    const { drafts } = ada.api;

    const empty = await drafts.files(subject);
    const written = await drafts.write(subject, 0, {
      "src/connector.ts": source("stock.get"),
    });
    const second = await drafts.write(subject, written.revision, {
      "src/connector.ts": source("stock.list"),
      "README.txt": "Stock levels.\n",
    });
    const stale = await outcome(
      drafts.write(subject, written.revision, { "README.txt": "Lost.\n" })
    );

    expect({
      id: /^cc_[\da-f]{32}$/u.test(subject.id),
      empty,
      written: { base: written.base, changed: written.changed },
      second: { revision: second.revision, changed: second.changed },
      stale,
      files: await drafts.files(subject),
      draft: await drafts.get(subject),
      events: await eventsOn(subject),
      titled: JSON.stringify(await allEvents(subject)).includes("Warehouse"),
    }).toMatchObject({
      id: true,
      // Its title is what someone typed: never in the log.
      titled: false,
      empty: {},
      written: { base: null, changed: ["src/connector.ts"] },
      second: { revision: 2, changed: ["README.txt", "src/connector.ts"] },
      stale: "draft.conflict",
      files: {
        "src/connector.ts": source("stock.list"),
        "README.txt": "Stock levels.\n",
      },
      draft: { subject, base: null, revision: 2 },
      events: [
        {
          action: "client_connector.created",
          type: "client_connector",
          filed: "config",
        },
        { action: "draft.saved", type: "client_connector", filed: "config" },
        { action: "draft.saved", type: "client_connector", filed: "config" },
      ],
    });
  });

  it("takes a vendor's 1.06 MB OpenAPI document as one file, read back whole", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    // 1.06 MiB, more than 1.06 MB: an App's draft takes 200,000
    // characters a file.
    const spec = openApiOf(Math.ceil(1.06 * 1024 * 1024));

    await ada.api.drafts.write(subject, 0, { "openapi.yaml": spec });
    const files = await ada.api.drafts.files(subject);

    expect({
      bytes: new TextEncoder().encode(files["openapi.yaml"]).byteLength,
      same: files["openapi.yaml"] === spec,
    }).toStrictEqual({ bytes: 1_111_491, same: true });
  });

  it("grows only within its limits, read whole at them, and a write past them changes nothing", async () => {
    const ada = await builder();
    const full = await connectorOf(ada.by);
    const many = await connectorOf(ada.by);
    const { drafts } = ada.api;
    // At the limit, in the character JSON escapes longest (six code
    // units): the most one read of the whole draft carries.
    const widest = "\u0001".repeat(clientConnectorLimits.totalLength);
    await drafts.write(full, 0, { "openapi.yaml": widest });
    const read = await drafts.files(full);
    const past = await outcome(drafts.write(full, 1, { "README.txt": "x" }));
    const after = {
      files: await drafts.files(full),
      draft: await drafts.get(full),
    };
    const shrunk = await drafts.write(full, 1, {
      "openapi.yaml": "openapi: 3.1.0\n",
      "README.txt": "x",
    });
    // As many files as it may hold, then one more.
    const files = Object.fromEntries(
      Array.from({ length: clientConnectorLimits.files }, (_, at) => [
        `src/tool-${at}.ts`,
        "export {};\n",
      ])
    );
    await drafts.write(many, 0, files);
    const oneMore = await outcome(
      drafts.write(many, 1, { "src/extra.ts": "export {};\n" })
    );
    const oneFile = await outcome(
      drafts.write(full, shrunk.revision, {
        "big.txt": "x".repeat(clientConnectorLimits.totalLength + 1),
      })
    );

    expect({
      read: read["openapi.yaml"] === widest,
      past,
      unchanged: {
        same: after.files["openapi.yaml"] === widest,
        paths: Object.keys(after.files),
        revision: after.draft.revision,
      },
      shrunk: shrunk.revision,
      oneMore,
      oneFile,
      manyLeft: Object.keys(await drafts.files(many)).length,
    }).toStrictEqual({
      read: true,
      past: "connector.too_large",
      unchanged: { same: true, paths: ["openapi.yaml"], revision: 1 },
      shrunk: 2,
      oneMore: "connector.too_large",
      oneFile: "connector.invalid",
      manyLeft: clientConnectorLimits.files,
    });
  });

  it("is refused to someone who doesn't build, from making one to reading and writing it", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    await ada.api.drafts.write(subject, 0, { "src/connector.ts": source("a") });
    const user = await signedInApi(idp, "user");

    expect({
      create: await outcome(
        createClientConnector(env, identityOf(user, "user"), "Mine")
      ),
      files: await outcome(user.api.drafts.files(subject)),
      get: await outcome(user.api.drafts.get(subject)),
      write: await outcome(
        user.api.drafts.write(subject, 1, { "src/connector.ts": source("b") })
      ),
      // Refused for who they are before what they sent is read.
      emptyWrite: await outcome(user.api.drafts.write(subject, 1, {})),
      unchanged: await ada.api.drafts.files(subject),
    }).toStrictEqual({
      create: "role.forbidden",
      files: "role.forbidden",
      get: "role.forbidden",
      write: "role.forbidden",
      emptyWrite: "role.forbidden",
      unchanged: { "src/connector.ts": source("a") },
    });
  });

  it("refuses a path a case-insensitive disk can't tell from another, or a file where another path makes a folder", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    await ada.api.drafts.write(subject, 0, {
      "src/connector.ts": source("a"),
    });

    expect({
      cased: await outcome(
        ada.api.drafts.write(subject, 1, { "src/Connector.ts": source("b") })
      ),
      folder: await outcome(
        ada.api.drafts.write(subject, 1, { src: "A file named as a folder." })
      ),
      files: await ada.api.drafts.files(subject),
    }).toStrictEqual({
      cased: "connector.invalid",
      folder: "connector.invalid",
      files: { "src/connector.ts": source("a") },
    });
  });

  it("keeps checkpoints its builders restore and discard, and has no publish or versions yet", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    const { drafts, versions } = ada.api;
    await drafts.write(subject, 0, { "src/connector.ts": source("first") });
    await drafts.write(subject, 1, { "src/connector.ts": source("second") });

    const listed = await drafts.checkpoints(subject);
    const restored = await drafts.restore(subject, 1, 2);
    const afterRestore = await drafts.files(subject);
    await drafts.discard(subject, restored.revision);
    const { revision } = await drafts.get(subject);

    expect({
      checkpoints: listed.map(({ number, revision: at }) => ({
        number,
        revision: at,
      })),
      restored: afterRestore,
      discarded: await drafts.files(subject),
      publish: await outcome(drafts.publish(subject, revision)),
      versions: await versions.list(subject),
      version: await outcome(versions.get(subject, 1)),
    }).toStrictEqual({
      checkpoints: [
        { number: 2, revision: 2 },
        { number: 1, revision: 1 },
      ],
      restored: { "src/connector.ts": source("first") },
      discarded: {},
      publish: "draft.invalid",
      versions: [],
      version: "connector.version_not_found",
    });
  });

  it("lets go of a follower who no longer builds, and of every follower once the connector is deleted", async () => {
    const admin = await signedInApi(idp, "admin");
    const ada = await builder();
    const bob = await builder();
    const subject = await connectorOf(ada.by);
    /** `person` following the draft: the revisions they heard, and whether core let go. */
    const follow = async (person: Person) => {
      const heard: number[] = [];
      const page = { heard, ended: false };
      await person.api.drafts.watch(
        subject,
        Object.assign(
          ({ revision }: DraftTold) => {
            page.heard.push(revision);
          },
          {
            [Symbol.dispose]: () => {
              page.ended = true;
            },
          }
        )
      );
      return page;
    };
    const adas = await follow(ada);
    const bobs = await follow(bob);

    await admin.api.members.setRole(bob.userId, "user");
    await ada.api.drafts.write(subject, 0, { "src/connector.ts": source("a") });
    await vi.waitFor(() => {
      expect({ ada: adas.heard.at(-1), bob: bobs.ended }).toStrictEqual({
        ada: 1,
        bob: true,
      });
    });
    const followed = adas.ended;
    await deleteClientConnector(env, ada.by, subject.id);
    await vi.waitFor(() => {
      expect(adas.ended).toBeTruthy();
    });

    expect(followed).toBeFalsy();
  });

  it("is never an App's or a workflow's draft, nor theirs a connector's", async () => {
    const ada = await builder();
    const connector = await connectorOf(ada.by);
    await ada.api.drafts.write(connector, 0, {
      "src/connector.ts": source("a"),
    });
    const app = await ada.api.apps.create({ name: `Desk ${unique()}` });
    const workflow = await createWorkflowResource(
      env,
      ada.by,
      `flow-${unique()}`
    );
    const { drafts } = ada.api;

    expect({
      appAsConnector: await outcome(
        drafts.files({ kind: "connector", id: app.id })
      ),
      workflowAsConnector: await outcome(
        drafts.write({ kind: "connector", id: workflow.id }, 0, {
          "src/connector.ts": source("b"),
        })
      ),
      connectorAsApp: await outcome(
        drafts.files({ kind: "app", id: connector.id })
      ),
      connectorAsWorkflow: await outcome(
        drafts.files({ kind: "workflow", id: connector.id })
      ),
      connector: await drafts.files(connector),
    }).toStrictEqual({
      appAsConnector: "connector.not_found",
      workflowAsConnector: "connector.not_found",
      connectorAsApp: "app.not_found",
      connectorAsWorkflow: "workflow.resource_unavailable",
      connector: { "src/connector.ts": source("a") },
    });
  });

  it("is erased once its connector is deleted: a write read before lands nothing", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    await ada.api.drafts.write(subject, 0, {
      "src/connector.ts": source("internal.example"),
    });
    const before = await connectorDrafted(env, ada.by, subject.id);

    await deleteClientConnector(env, ada.by, subject.id);
    const late = await outcome(
      writeToObject(before, ada.by, {
        revision: 1,
        changes: { "src/connector.ts": source("late") },
      })
    );

    const events = await eventsOn(subject);
    expect({
      late,
      read: await outcome(ada.api.drafts.files(subject)),
      again: await outcome(deleteClientConnector(env, ada.by, subject.id)),
      rows: await Promise.all([
        rowsOf(subject.id, "draft"),
        rowsOf(subject.id, "checkpoints"),
        rowsOf(subject.id, "blobs"),
      ]),
      erased: await erasedOf(subject.id),
      deleted: events.filter(({ action }) =>
        action.startsWith("client_connector.")
      ),
    }).toStrictEqual({
      late: "draft.conflict",
      read: "connector.not_found",
      again: "connector.not_found",
      rows: [0, 0, 0],
      erased: 1,
      deleted: [
        {
          action: "client_connector.created",
          type: "client_connector",
          filed: "config",
        },
        {
          action: "client_connector.deleted",
          type: "client_connector",
          filed: "config",
        },
      ],
    });
  });

  it("is erased by the clock when its object couldn't erase it as the connector was deleted", async () => {
    const ada = await builder();
    const subject = await connectorOf(ada.by);
    await ada.api.drafts.write(subject, 0, {
      "src/connector.ts": source("internal.example"),
    });

    await deleteClientConnector(eraseFailing(), ada.by, subject.id);
    const owed = {
      checkpoints: await rowsOf(subject.id, "checkpoints"),
      erased: await erasedOf(subject.id),
    };
    await eraseOwedDrafts(env);

    expect({
      owed,
      after: {
        checkpoints: await rowsOf(subject.id, "checkpoints"),
        erased: await erasedOf(subject.id),
      },
    }).toStrictEqual({
      owed: { checkpoints: 1, erased: 0 },
      after: { checkpoints: 0, erased: 1 },
    });
  });
});
