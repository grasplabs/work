import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { auditExportPath } from "@grasp-os/shared/audit-log";
import type {
  AuditEventType,
  AuditExportFormat,
  AuditFilter,
  AuditRecord,
} from "@grasp-os/shared/audit-log";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { chainHash } from "../src/audit-chain.ts";
import { auditLog } from "../src/audit-log.ts";
import { appendStored, exportReader, verifyAll } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import {
  auditedDuring,
  outcome,
  routed,
  signedInApi,
  signedInWithRole,
  unique,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// Reading the audit log (threat model section 13, R16): only admins read
// it, every read is itself recorded, and an export holds exactly what a
// search finds, each event with its place in the chain, so the export can
// be checked against the live chain.

const idp = mockIdp();

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

/** An event as connect would send it; the log appends it. */
const event = (entry: Partial<z.input<typeof auditEventSchema>>): AuditEvent =>
  auditEventSchema.parse({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    source: "connect",
    actor: { type: "system" },
    action: "connection.call",
    ...entry,
  });

/** Appends events to the deployment's log, as draining an outbox does. */
const logged = async (...events: AuditEvent[]): Promise<AuditEvent[]> => {
  await auditLog(env).append(events);
  return events;
};

const idsOf = (records: readonly AuditRecord[]) =>
  records.map((record) => record.event?.id);

/** Every record a search finds, following its pages. */
const searchAll = async (api: Api, filter: AuditFilter) => {
  const records: AuditRecord[] = [];
  let page = await api.audit.search(filter);
  records.push(...page.records);
  while (page.next !== null) {
    // One page after another, as a client reads them.
    // oxlint-disable-next-line no-await-in-loop
    page = await api.audit.search(filter, page.next);
    records.push(...page.records);
  }
  return records;
};

/** The whole export as text, read from its stream. */
const exported = async (
  api: Api,
  filter: AuditFilter,
  format: AuditExportFormat
): Promise<string> =>
  await new Response(await api.audit.export(filter, format)).text();

const exportSchema = z.object({
  exportedAt: z.iso.datetime(),
  filter: z.record(z.string(), z.unknown()),
  chain: z.object({ seq: z.int(), hash: z.string() }),
  records: z.array(
    z.object({
      seq: z.int(),
      receivedAt: z.string(),
      type: z.string().nullable(),
      version: z.int(),
      prevHash: z.string(),
      hash: z.string(),
      verified: z.boolean(),
      eventJson: z.string(),
    })
  ),
  recordCheck: z.object({
    ok: z.boolean(),
    records: z.int(),
    unverified: z.array(z.int()),
  }),
  lastFullVerification: z.looseObject({ ok: z.boolean() }).nullable(),
});

/** The ID of an exported record's event, read from its stored bytes. */
const exportedId = ({ eventJson }: { eventJson: string }) =>
  auditEventSchema.parse(JSON.parse(eventJson)).id;

/** The live chain's hash at each position the log holds. */
const liveHashes = async (): Promise<Map<number, string>> => {
  const hashes = new Map<number, string>();
  let page = await auditLog(env).entries();
  while (page.length > 0) {
    for (const { seq, hash } of page) {
      hashes.set(seq, hash);
    }
    // oxlint-disable-next-line no-await-in-loop
    page = await auditLog(env).entries(page.at(-1)?.seq);
  }
  return hashes;
};

/** An App's calls on connections, and events around them that don't match. */
const appActivity = async () => {
  const app = `app-${unique()}`;
  const connection = `connection-${unique()}`;
  const onConnection = { type: "connection", id: connection };
  const actor = { type: "app", appId: app, part: "server" } as const;
  const [wrote, read] = await logged(
    event({ actor, target: onConnection, detail: { sideEffect: true } }),
    event({ actor, target: onConnection, detail: { sideEffect: false } })
  );
  await logged(
    // Another App on the same connection, the App on another connection,
    // and a person on the connection.
    event({
      actor: { ...actor, appId: `app-${unique()}` },
      target: onConnection,
    }),
    event({ actor, target: { type: "connection", id: `other-${unique()}` } }),
    event({
      actor: { type: "person", userId: `user-${unique()}` },
      target: onConnection,
    })
  );
  return { app, connection, wrote, read };
};

const weekAgo = () =>
  new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

describe("audit log search", () => {
  it("finds every action an App took on a connection last week", async () => {
    const { api } = await signedInApi(idp, "admin");
    const { app, connection, wrote, read } = await appActivity();
    const filter = {
      from: weekAgo(),
      actorId: app,
      targetType: "connection",
      targetId: connection,
    };

    const records = await searchAll(api, filter);
    // Newest first.
    expect(idsOf(records)).toStrictEqual([read?.id, wrote?.id]);
    expect(records.every(({ verified }) => verified)).toBeTruthy();
    // Only what changed something at the provider.
    const actions = await searchAll(api, { ...filter, type: "action" });
    expect(idsOf(actions)).toStrictEqual([wrote?.id]);
  });

  it("narrows by time: from included, to not", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `document-${unique()}`;
    const [before] = await logged(
      event({ target: { type: "doc", id: targetId } })
    );
    // The log's clock moves on with I/O.
    await scheduler.wait(5);
    const [after] = await logged(
      event({ target: { type: "doc", id: targetId } })
    );
    // Newest first: the second event, then the first.
    const [second] = await searchAll(api, { targetId });
    const at = second?.receivedAt;

    const from = await searchAll(api, { targetId, from: at });
    expect(idsOf(from)).toStrictEqual([after?.id]);
    const to = await searchAll(api, { targetId, to: at });
    expect(idsOf(to)).toStrictEqual([before?.id]);
  });

  it("narrows by action prefix, actor type and resource", async () => {
    const { api } = await signedInApi(idp, "admin");
    const resource = `item-${unique()}`;
    const staff = { type: "staff", userId: `staff-${unique()}` } as const;
    const [call, continued, read] = await logged(
      event({ provenance: [resource] }),
      event({ action: "connection.call.provenance", provenance: [resource] }),
      event({
        actor: staff,
        action: "admin.snapshot.read",
        detail: { resource },
      })
    );
    const found = async (filter: AuditFilter) =>
      new Set(idsOf(await searchAll(api, { resource, ...filter })));

    await expect(found({ action: "connection.call" })).resolves.toStrictEqual(
      new Set([call?.id, continued?.id])
    );
    // A prefix is whole segments only.
    await expect(found({ action: "connection.cal" })).resolves.toStrictEqual(
      new Set()
    );
    await expect(found({ actorType: "staff" })).resolves.toStrictEqual(
      new Set([read?.id])
    );
    await expect(found({})).resolves.toHaveProperty("size", 3);
  });

  it("finds a run's decisions, and the changes to what's configured, by type", async () => {
    const { api } = await signedInApi(idp, "admin");
    const resource = `item-${unique()}`;
    const [prepared, approved, offered, param] = await logged(
      event({
        source: "core",
        action: "workflow.decision.prepared",
        provenance: [resource],
      }),
      event({
        source: "core",
        action: "workflow.decision.approved",
        provenance: [resource],
      }),
      event({
        source: "core",
        action: "connection.offer_changed",
        provenance: [resource],
      }),
      event({
        source: "core",
        action: "workflow.params.set",
        provenance: [resource],
      }),
      event({ source: "core", action: "model.call", provenance: [resource] })
    );
    const found = async (type: AuditEventType) =>
      new Set(idsOf(await searchAll(api, { resource, type })));

    await expect(found("decision")).resolves.toStrictEqual(
      new Set([prepared?.id, approved?.id])
    );
    await expect(found("config")).resolves.toStrictEqual(
      new Set([offered?.id, param?.id])
    );
  });

  it("finds a staff member's Brain read among reads, and the actions they asked for among actions", async () => {
    const { api } = await signedInApi(idp, "admin");
    const resource = `item-${unique()}`;
    const actor = { type: "staff", userId: `staff-${unique()}` } as const;
    const [read, asked, answered] = await logged(
      event({
        source: "core",
        actor,
        action: "admin.brain.read",
        provenance: [resource],
      }),
      event({
        source: "core",
        actor,
        action: "admin.brain.action.asked",
        provenance: [resource],
      }),
      event({
        source: "core",
        actor,
        action: "admin.brain.action.answered",
        provenance: [resource],
      })
    );
    const found = async (type: AuditEventType) =>
      new Set(idsOf(await searchAll(api, { resource, type })));

    await expect(found("read")).resolves.toStrictEqual(new Set([read?.id]));
    await expect(found("action")).resolves.toStrictEqual(
      new Set([asked?.id, answered?.id])
    );
  });

  it("pages newest first, each record once", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `many-${unique()}`;
    const events = await logged(
      ...Array.from({ length: 105 }, () =>
        event({ target: { type: "thing", id: targetId } })
      )
    );
    const first = await api.audit.search({ targetId });
    expect(first.records).toHaveLength(100);
    expect(first.next).not.toBeNull();

    const all = await searchAll(api, { targetId });
    expect(idsOf(all)).toStrictEqual(events.map(({ id }) => id).toReversed());
  });

  it("refuses a filter it doesn't know", async () => {
    const { api } = await signedInApi(idp, "admin");
    const refused = await Promise.all(
      [
        { actor: "someone" },
        { from: "last week" },
        { action: "Connection" },
        { targetId: "x".repeat(257) },
      ].map(async (filter) => await outcome(api.audit.search(filter)))
    );
    expect(refused).toStrictEqual(
      Array.from({ length: 4 }, () => "audit.invalid")
    );
    await expect(outcome(api.audit.search({}, -1))).resolves.toBe(
      "audit.invalid"
    );
    await expect(
      // @ts-expect-error -- a format there is none of
      outcome(api.audit.export({}, "xml"))
    ).resolves.toBe("audit.invalid");
  });
});

/** Downloads an export as a browser does, on the session `cookie`. */
const download = async (
  cookie: string | undefined,
  query: string,
  headers: Record<string, string> = {}
): Promise<Response> =>
  await routed(`${auditExportPath}?${query}`, {
    headers: { ...headers, ...(cookie === undefined ? {} : { cookie }) },
  });

/** A response's body as the chunks it arrived in, each as text. */
const chunksOf = async (response: Response): Promise<string[]> => {
  const chunks: string[] = [];
  const text = response.body?.pipeThrough(new TextDecoderStream());
  for await (const chunk of text ?? []) {
    chunks.push(chunk);
  }
  return chunks;
};

/** Most open obligations a JSON export holds (`AuditApi.export`). */
const exportedObligationsMax = 1000;

/**
 * `count` calls of unknown outcome, every one another person's, as connect
 * keeps a call whose answer was lost: what an export lists as open.
 */
const lostCalls = async (count: number): Promise<void> => {
  const now = Date.now() - 60_000;
  const rows = Array.from({ length: count }, (_, index) => ({
    person: `user-${unique()}`,
    key: `lost-${unique()}-${index}`,
    listId: crypto.randomUUID(),
  }));
  await connectDb()
    .prepare(
      `INSERT INTO idempotent_calls (subject_type, subject_id, on_behalf_of, connection_id, action, idempotency_key, input_hash, state, created_at, claimed_at, list_id)
       SELECT 'agent', 'agent-lost', json_extract(value, '$.person'), 'connection-lost', 'mail.send', json_extract(value, '$.key'), 'hash', 'unknown', ?2, ?2, json_extract(value, '$.listId')
       FROM json_each(?1)`
    )
    .bind(JSON.stringify(rows), now)
    .run();
};

/** The open obligations an admin's JSON export ends with, and its reads. */
const exportedObligations = async (api: Api) => {
  let text = "";
  const events = await auditedDuring(async () => {
    text = await exported(
      api,
      { from: new Date(Date.now() - 60_000).toISOString() },
      "json"
    );
  });
  const { openObligations } = z
    .object({
      openObligations: z.object({
        complete: z.boolean(),
        obligations: z.array(z.unknown()),
      }),
    })
    .parse(JSON.parse(text));
  return {
    complete: openObligations.complete,
    count: openObligations.obligations.length,
    listedCount: events.find(
      ({ action }) => action === "connection.call.unknown_listed"
    )?.detail.count,
  };
};

const statusOf = async (...args: Parameters<typeof download>) => {
  const response = await download(...args);
  return response.status;
};

describe("audit log export", () => {
  it("ends with the open obligations, 1,000 at most, saying exactly whether that is all, and records how many it read", async () => {
    const { api } = await signedInApi(idp, "admin");
    const { count: already } = await exportedObligations(api);
    await lostCalls(exportedObligationsMax - already);
    const full = await exportedObligations(api);
    await lostCalls(1);
    const past = await exportedObligations(api);
    expect({ full, past }).toStrictEqual({
      full: {
        complete: true,
        count: exportedObligationsMax,
        listedCount: exportedObligationsMax,
      },
      past: {
        complete: false,
        count: exportedObligationsMax,
        listedCount: exportedObligationsMax,
      },
    });
  });

  it("exports what the search found, and verifies against the live chain", async () => {
    const { api } = await signedInApi(idp, "admin");
    const { app, connection, wrote, read } = await appActivity();
    const filter = { actorId: app, targetId: connection, from: weekAgo() };

    const document = exportSchema.parse(
      JSON.parse(await exported(api, filter, "json"))
    );
    expect(document.records.map(exportedId)).toStrictEqual([
      wrote?.id,
      read?.id,
    ]);
    expect(document.recordCheck).toStrictEqual({
      ok: true,
      records: 2,
      unverified: [],
    });
    // Each record's hash is what its own fields hash to, its event taken
    // byte for byte as exported, and what the live chain holds there.
    const live = await liveHashes();
    for (const { eventJson, ...record } of document.records) {
      // oxlint-disable-next-line no-await-in-loop
      const hash = await chainHash({ ...record, event: eventJson });
      expect(hash).toBe(record.hash);
      expect(live.get(record.seq)).toBe(record.hash);
    }
  });

  it("exports events as they were stored, whatever today's schema adds", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `older-${unique()}`;
    // As a release before `provenance` and `detail` had defaults stored it.
    const {
      provenance: _p,
      detail: _d,
      ...older
    } = event({
      target: { type: "doc", id: targetId },
    });
    const stored = canonicalJson(older);
    await appendStored(auditLog(env), stored, older.id);

    const document = exportSchema.parse(
      JSON.parse(await exported(api, { targetId }, "json"))
    );
    expect(document.records).toMatchObject([
      { eventJson: stored, verified: true },
    ]);
  });

  it("shows an entry stored in a format it no longer takes as it was stored, unread and unverified, its chain still whole", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `screen-${unique()}`;
    const appId = crypto.randomUUID();
    // As a release before an App's pages were file routes stored it.
    const older = {
      ...event({
        action: "app.directory.read",
        target: { type: "directory", id: targetId },
      }),
      actor: { type: "app", appId, part: "screen" },
    };
    const stored = canonicalJson(older);
    const from = new Date().toISOString();
    await appendStored(auditLog(env), stored, older.id);
    const isOlder = ({ eventJson }: { eventJson: string }) =>
      eventJson === stored;

    // Never read as the page it now is: nothing but time matches it.
    await expect(
      Promise.all([
        searchAll(api, { targetId }),
        searchAll(api, { actorType: "app", actorId: appId }),
        searchAll(api, { from, action: "app.directory" }),
      ])
    ).resolves.toStrictEqual([[], [], []]);
    const found = await searchAll(api, { from });
    expect(found.filter(isOlder)).toMatchObject([
      { eventJson: stored, event: null, type: null, verified: false },
    ]);
    // Exported byte for byte, unverified, and the chain through it verifies.
    const document = exportSchema.parse(
      JSON.parse(await exported(api, { from }, "json"))
    );
    expect(document.records.filter(isOlder)).toMatchObject([
      { eventJson: stored, verified: false },
    ]);
    await expect(verifyAll(api)).resolves.toMatchObject({ ok: true });
  });

  it("reports the last full verification with the export", async () => {
    const { api } = await signedInApi(idp, "admin");
    await expect(verifyAll(api)).resolves.toMatchObject({ ok: true });
    const document = exportSchema.parse(
      JSON.parse(await exported(api, { targetId: `none-${unique()}` }, "json"))
    );
    expect(document.lastFullVerification).toMatchObject({ ok: true });
  });

  it("exports an empty result as a document with no records", async () => {
    const { api } = await signedInApi(idp, "admin");
    const document = exportSchema.parse(
      JSON.parse(await exported(api, { targetId: `none-${unique()}` }, "json"))
    );
    expect(document.records).toStrictEqual([]);
    expect(document.recordCheck.ok).toBeTruthy();
  });

  it("stops an export once its reader is no longer an admin", async () => {
    const { session, userId } = await signedInWithRole(idp, "admin");
    const targetId = `demoted-${unique()}`;
    await logged(event({ target: { type: "doc", id: targetId } }));
    const reader = await exportReader(session, { targetId });
    // The header: the export has begun.
    await reader.read();

    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(userId)
      .run();
    await expect(outcome(reader.read())).resolves.toBe("role.forbidden");
  });

  it("finds a teammate by either ID and keeps actor and owner distinct in exports", async () => {
    const { api, userId } = await signedInApi(idp, "admin");
    const teammateId = `tm_${crypto.randomUUID()}`;
    const actor = {
      type: "teammate",
      teammateId,
      ownerId: userId,
      generation: 3,
    } as const;
    const sent = event({
      actor,
      action: "teammate.draft.written",
      target: { type: "teammate", id: teammateId },
    });
    await logged(sent, event({ actor: { type: "person", userId } }));
    const filter = { actorType: "teammate", actorId: userId } as const;
    await expect(searchAll(api, filter)).resolves.toMatchObject([
      { type: "action", event: sent, verified: true },
    ]);
    const csv = await exported(api, { actorId: teammateId }, "csv");
    expect(csv).toContain(
      `,teammate,${teammateId},${userId},,teammate,${teammateId},`
    );
    const document = exportSchema.parse(
      JSON.parse(await exported(api, filter, "json"))
    );
    expect(document.records).toMatchObject([
      { eventJson: canonicalJson(sent), verified: true },
    ]);
  });

  it("exports CSV that a spreadsheet opens as data", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `=HYPERLINK("x",${unique()})`;
    const sent = event({
      // An ID can start with a space, which a spreadsheet skips.
      actor: { type: "person", userId: ` =HYPERLINK("y")` },
      target: { type: "doc", id: targetId },
    });
    await logged(sent);

    const csv = await exported(api, { targetId }, "csv");
    const [header, row, rest] = csv.split("\r\n");
    expect(header).toBe(
      "seq,received_at,at,type,action,actor_type,actor_id,on_behalf_of,via,target_type,target_id,source,request_id,verified,version,prev_hash,hash,event"
    );
    expect(rest).toBe("");
    // A formula becomes text, also after a space, and its comma and quotes
    // stay in one cell.
    expect(row).toContain(
      `,person,"' =HYPERLINK(""y"")",,,doc,"'=HYPERLINK(""x"",`
    );
    expect(row).toContain(",true,1,");
    // The last cell is the event as it was hashed.
    expect(
      row?.endsWith(`"${canonicalJson(sent).replaceAll('"', '""')}"`)
    ).toBeTruthy();
  });

  it("exports in CSV whom an agent acted for and through which chat app, beside who it is", async () => {
    const { api } = await signedInApi(idp, "admin");
    const targetId = `agent-doc-${unique()}`;
    await logged(
      event({
        actor: {
          type: "agent",
          agentId: "agent-csv",
          onBehalfOf: "user-csv",
          via: "teams",
        },
        target: { type: "doc", id: targetId },
      })
    );

    const csv = await exported(api, { targetId }, "csv");
    const [, row] = csv.split("\r\n");
    expect(row).toContain(`,agent,agent-csv,user-csv,teams,doc,${targetId},`);
  });

  it("downloads as a file for admins only, with the filter applied, sent as it's read", async () => {
    const admin = await signedInWithRole(idp, "admin");
    const builder = await signedInWithRole(idp, "builder");
    const targetId = `doc-${unique()}`;
    const found = await logged(
      event({ target: { type: "document", id: targetId } }),
      event({ target: { type: "document", id: targetId } })
    );
    await logged(
      event({ target: { type: "document", id: `doc-${unique()}` } })
    );
    let chunks: string[] = [];
    const events = await auditedDuring(async () => {
      const response = await download(
        admin.session,
        `format=json&targetId=${targetId}`,
        { "sec-fetch-site": "same-origin" }
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("content-disposition")).toMatch(
        /^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.json"$/u
      );
      chunks = await chunksOf(response);
    });
    // The start of the export comes on its own, before any record is
    // read: the export is sent as it's read, never held whole.
    const [first = ""] = chunks;
    expect(first).toMatch(/^\{"exportedAt":/u);
    expect(first).not.toContain('"eventJson"');
    const document = exportSchema.parse(JSON.parse(chunks.join("")));
    expect(document.records.map(exportedId)).toStrictEqual(
      found.map(({ id }) => id)
    );
    expect(events).toMatchObject([
      {
        actor: { type: "person", userId: admin.userId },
        action: "audit.exported",
        detail: { "filter.targetId": targetId, format: "json" },
      },
      // The open obligations it ends with, read as the admin listing's are.
      {
        actor: { type: "person", userId: admin.userId },
        action: "connection.call.unknown_listed",
        detail: { via: "audit.exported" },
      },
    ]);

    expect({
      builder: await statusOf(builder.session, "format=csv"),
      nobody: await statusOf(undefined, "format=csv"),
      otherSite: await statusOf(admin.session, "format=csv", {
        "sec-fetch-site": "cross-site",
      }),
      unknownFilter: await statusOf(admin.session, "format=csv&colour=red"),
      unknownFormat: await statusOf(admin.session, "format=xml"),
    }).toStrictEqual({
      builder: 403,
      nobody: 401,
      otherSite: 403,
      unknownFilter: 400,
      unknownFormat: 400,
    });
  });
});

const refusals = async (role: Role) => {
  const { api } = await signedInApi(idp, role);
  return await Promise.all([
    outcome(api.audit.search()),
    outcome(api.audit.export({}, "json")),
    outcome(api.audit.verify()),
    outcome(api.audit.lastVerification()),
  ]);
};

describe("audit log access", () => {
  it("is for admins only", async () => {
    for (const role of ["builder", "user"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await expect(refusals(role)).resolves.toStrictEqual([
        "role.forbidden",
        "role.forbidden",
        "role.forbidden",
        "role.forbidden",
      ]);
    }
  });

  it("says when the whole chain was last verified, and how far, without recording that it was asked", async () => {
    const { api } = await signedInApi(idp, "admin");
    const pass = await verifyAll(api);
    if (!pass.ok) {
      throw new Error(`The chain breaks at ${pass.brokenAt}`);
    }

    await expect(api.audit.lastVerification()).resolves.toMatchObject({
      ok: true,
      through: pass.through,
      head: pass.head,
    });
    await expect(
      auditedDuring(async () => await api.audit.lastVerification())
    ).resolves.toStrictEqual([]);
  });

  it("keeps the archive and how long things are kept to admins", async () => {
    for (const role of ["builder", "user"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const { api } = await signedInApi(idp, role);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expect(
        Promise.all([
          outcome(api.audit.searchArchive()),
          outcome(api.audit.retention()),
        ])
      ).resolves.toStrictEqual(["role.forbidden", "role.forbidden"]);
    }
  });

  it("says how long Grasp keeps events and run details, without recording that it was asked", async () => {
    const { api } = await signedInApi(idp, "admin");

    await expect(
      auditedDuring(async () => {
        await expect(api.audit.retention()).resolves.toStrictEqual({
          auditDays: 180,
          archiveDays: 7 * 365,
          runDays: 30,
        });
      })
    ).resolves.toStrictEqual([]);
  });

  it("records an export that takes the archive in as such, over RPC and as a download, and refuses an unknown option", async () => {
    const { api, session, userId } = await signedInApi(idp, "admin");
    const targetId = `archive-export-${unique()}`;
    const purgedBefore = await auditLog(env).purgedStretches();

    const events = await auditedDuring(async () => {
      await new Response(
        await api.audit.export({ targetId }, "json", { archive: true })
      ).text();
      const response = await download(
        session,
        `format=csv&archive=1&targetId=${targetId}`,
        { "sec-fetch-site": "same-origin" }
      );
      await response.text();
    });
    expect(
      events
        .filter(({ action }) => action === "audit.exported")
        .map(({ actor, detail }) => [actor, detail])
    ).toStrictEqual([
      [
        { type: "person", userId },
        {
          "filter.targetId": targetId,
          format: "json",
          archive: true,
          purged: purgedBefore,
        },
      ],
      [
        { type: "person", userId },
        {
          "filter.targetId": targetId,
          format: "csv",
          archive: true,
          purged: purgedBefore,
        },
      ],
    ]);
    await expect(
      outcome(
        api.audit.export({ targetId }, "json", {
          // @ts-expect-error -- an option core doesn't know
          everything: true,
        })
      )
    ).resolves.toBe("audit.invalid");
  });

  it("records a search of the archive as a search, marked as of the archive", async () => {
    const { api, userId } = await signedInApi(idp, "admin");
    const targetId = `archived-${unique()}`;

    await expect(
      auditedDuring(async () => await api.audit.searchArchive({ targetId }))
    ).resolves.toMatchObject([
      {
        actor: { type: "person", userId },
        action: "audit.searched",
        detail: { "filter.targetId": targetId, archive: true, records: 0 },
      },
    ]);
    await expect(
      outcome(api.audit.searchArchive({ targetId }, -1))
    ).resolves.toBe("audit.invalid");
  });

  it("records every read in the log itself", async () => {
    const { api, userId } = await signedInApi(idp, "admin");
    const targetId = `watched-${unique()}`;
    const actor = { type: "person", userId };

    await expect(
      auditedDuring(async () => await api.audit.search({ targetId }))
    ).resolves.toMatchObject([
      {
        actor,
        action: "audit.searched",
        detail: { "filter.targetId": targetId, records: 0 },
      },
    ]);
    // A later page that finds nothing isn't recorded again.
    await expect(
      auditedDuring(async () => await api.audit.search({ targetId }, 1))
    ).resolves.toStrictEqual([]);
    await expect(
      auditedDuring(async () => await exported(api, { targetId }, "csv"))
    ).resolves.toMatchObject([
      {
        actor,
        action: "audit.exported",
        detail: { "filter.targetId": targetId, format: "csv" },
      },
    ]);
    await expect(
      auditedDuring(async () => await api.audit.verify())
    ).resolves.toMatchObject([
      { actor, action: "audit.verified", detail: { after: 0, ok: true } },
    ]);
  });
});
