import { stillDeletingAtMostMs } from "@grasp-os/brain/contract";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import { interviewProgressSchema } from "@grasp-os/shared/interview-links";
import type { ErasureArea } from "@grasp-os/shared/members";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { formSubmissionOf, queueFormSent } from "../src/app-webhook-queue.ts";
import { organizationId } from "../src/auth/auth.ts";
import { memberFromDirectory } from "../src/auth/directory-members.ts";
import { addSource } from "../src/brain/index.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import erasureKeyMigration from "../src/db/core/migrations/0323_erasure_key.sql";
import onboardingErasureKeyMigration from "../src/db/onboarding/migrations/0055_erasure_key.sql";
import {
  chatSession,
  inJurisdiction,
  workspace,
} from "../src/durable-objects.ts";
import { emailHashOf, emailKeyVersion } from "../src/erased-people.ts";
import { brainVersionRead } from "../src/history-access.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";
import {
  erasureAreas,
  erasureInventory,
} from "../src/person-erasure-inventory.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { readWorkflowState, readableStateOf } from "../src/workflow-state.ts";
import { model, restartedAsTurnBegan, says } from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import { allEvents, eventsAfter, logHead } from "./audit-events.ts";
import { finishedByTheClock } from "./brain-own-store.ts";
import { consentCode } from "./connect-providers.ts";
import { landingAt } from "./d1-landing.ts";
import { mockIdp } from "./idp.ts";
import {
  aloneInTheStore,
  answering,
  answeringWith,
  holdAlarm,
  runHeldAlarm,
} from "./interview-link.ts";
import { makeLive } from "./live-version.ts";
import { objectIn } from "./loaded-object.ts";
import { runClockTask, runMinuteTasks } from "./maintenance.ts";
import { fakeProvider } from "./model-provider.ts";
import { onboardingLog } from "./onboarding-log.ts";
import {
  agree,
  fact,
  mapped,
  team as onboardingTeam,
} from "./onboarding-team.ts";
import { appWith, seal } from "./sealed-apps.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  apiBeforeRotation,
  auditedDuring,
  entraPerson,
  googlePerson,
  openRpc,
  outcome,
  routed,
  signIn,
  signedInApi,
  unique,
  uniqueLetters,
} from "./sign-in.ts";
import { sayForAdmin, stillKept } from "./spoken.ts";
import { startedChat } from "./started-chats.ts";
import { connectDb } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Erasing a person (GRA-903, GRA-1180), from its threat model first. An
// admin erases someone they removed: their email, sign-ins and personal
// content go; their name and ID stay on the company's records, so what
// they did stays traceable (Nick: "user can be deleted but it should
// still show the name of the person, so its still traceable"). The ways
// it can go wrong:
// - erasing the wrong person: a stale ID, a mix-up of two people, or
//   someone still a member;
// - someone other than one of the client's admins asking: the person
//   themselves, a builder, Grasp staff, an agent;
// - an erasure that stops halfway, and is never finished;
// - the erased person coming back: signing in again, or being invited,
//   under the email that was theirs, or signing in as who they were under
//   another address;
// - their name lost from the company's records, so nobody can tell who
//   did what;
// - a record of it with more than IDs, or recorded twice.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** The row core keeps of `userId`. */
const userRow = async (userId: string) =>
  await env.DB.prepare(
    "SELECT name, email, email_verified AS verified, image, backdrop FROM users WHERE id = ?"
  )
    .bind(userId)
    .first<{
      name: string;
      email: string;
      verified: number;
      image: string | null;
      backdrop: string | null;
    }>();

/** The email core keeps of `userId`. */
const emailOf = async (userId: string): Promise<string | undefined> => {
  const row = await userRow(userId);
  return row?.email;
};

/** WebVTT captions saying `text`: a file the extractor reads. */
const captions = (text: string): Uint8Array =>
  new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${text}\n`
  );

/** How many of `table`'s rows hold `userId` in `column`. */
const rowsOf = async (table: string, column: string, userId: string) => {
  const row = await env.DB.prepare(
    `SELECT count(*) AS count FROM ${table} WHERE ${column} = ?`
  )
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/**
 * What core holds of someone signing in as `claims`: users under their
 * email, and accounts under their IdP's subject.
 */
const storedOf = async (claims: Record<string, unknown>) => {
  const users = await env.DB.prepare(
    "SELECT count(*) AS count FROM users WHERE lower(email) = lower(?)"
  )
    .bind(String(claims.email))
    .first<{ count: number }>();
  const held = await env.DB.prepare(
    "SELECT count(*) AS count FROM accounts WHERE account_id = ?"
  )
    .bind(String(claims.sub))
    .first<{ count: number }>();
  return { users: users?.count ?? 0, accounts: held?.count ?? 0 };
};

/** Whether run `runId` of an independent workflow was asked to stop. */
const stopAsked = async (runId: string): Promise<boolean> => {
  const row = await env.DB.prepare(
    "SELECT stop_requested_at AS asked FROM workflow_resource_runs WHERE id = ?"
  )
    .bind(runId)
    .first<{ asked: number | null }>();
  return row?.asked !== null && row?.asked !== undefined;
};

/**
 * A workflow of `adminId`'s that waits an hour, and a way to start a run
 * of it for someone, still waiting, with a decision of theirs open and a
 * confirmation to answer it: the run's ID.
 */
const waitingRuns = async (adminId: string) => {
  const workflow = await createWorkflowResource(
    env,
    { userId: adminId, role: "admin", teams: [], staff: false },
    `waits-${crypto.randomUUID().slice(0, 8)}`
  );
  await publishDefinition(
    env,
    { userId: adminId, role: "admin", teams: [], staff: false },
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      steps: [{ id: "hold", type: "wait", for: "1 hour" }],
    })
  );
  // A run for each, started while they were members, still waiting.
  const now = Date.now();
  const version = await env.DB.prepare(
    "SELECT manifest_hash AS hash FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
  )
    .bind(workflow.id)
    .first<{ hash: string }>();
  const manifest = version?.hash ?? "";
  const runFor = async (userId: string): Promise<string> => {
    const runId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workflow_start_receipts (id, invoker_type, invoker_id, idempotency_key, workflow_resource_id, workflow_resource_version, manifest_hash, principal_id, authority_generation, input_hash, created_at) VALUES (?, 'person', ?, ?, ?, 1, ?, ?, 1, 'h', ?)"
      ).bind(runId, userId, `key-${runId}`, workflow.id, manifest, userId, now),
      env.DB.prepare(
        "INSERT INTO workflow_resource_runs (id, workflow_resource_id, version, manifest_hash, build_hash, principal_id, status, created_at) VALUES (?, ?, 1, ?, 'b', ?, 'running', ?)"
      ).bind(runId, workflow.id, manifest, userId, now),
      env.DB.prepare(
        "INSERT INTO workflow_decisions (id, resource_run_id, step, deciders, description, status, opened_at, expires_at, input) VALUES (?, ?, 'task:ask', ?, 'Approve?', 'open', ?, ?, '{}')"
      ).bind(runId, runId, `person:${userId}`, now, now + 60_000),
      env.DB.prepare(
        "INSERT INTO workflow_decision_confirmations (token_hash, decision_id, user_id, context_fingerprint, response_fingerprint, created_at, expires_at) VALUES (?, ?, ?, 'c', 'r', ?, ?)"
      ).bind(crypto.randomUUID(), runId, userId, now, now + 60_000),
    ]);
    return runId;
  };
  return runFor;
};

/** Where area `name` of an erasure, as admins read it, stands. */
const areaOf = (
  read: { erasure: { areas: readonly ErasureArea[] } | null },
  name: string
): ErasureArea["state"] | undefined =>
  read.erasure?.areas.find(({ area }) => area === name)?.state;

/** Runs `sql` in the deployment's onboarding store: its rows. */
const onList = async (sql: string, ...values: unknown[]) =>
  await runInDurableObject(onboardingStore(env), (_instance, state) =>
    state.storage.sql.exec(sql, ...values).toArray()
  );

/**
 * The events someone's action wrote, leaving out the background work the
 * system does meanwhile on the one shared log (an earlier test's onboarding
 * drawing, say): what a refusal must not have recorded.
 */
const byPeople = (events: readonly AuditEvent[]): AuditEvent[] =>
  events.filter(({ actor }) => actor.type !== "system");

/**
 * The account that signs in as `address`, as the store is told of it: the
 * user core has with that address, as their sign-in would be, or one of
 * its own for an address no user has.
 */
const accountFor = async (address: string): Promise<string> =>
  (await env.DB.prepare("SELECT id FROM users WHERE lower(email) = lower(?)")
    .bind(address)
    .first<string>("id")) ?? `account-${address.toLowerCase()}`;

/**
 * What the interviews' page gets opening, signed in as the account of
 * `address`, the one an interview was sent to: open, or the refusal. Asked
 * of the store, as core's connection asks it (onboarding/interview-rpc.ts).
 */
const sessionWith = async (address: string): Promise<string> => {
  const answer = await onboardingStore(env).openInterview({
    account: await accountFor(address),
    address,
  });
  return answer.ok ? "open" : answer.code;
};

/**
 * Someone with `email` and someone else on the onboarding's list, both
 * sent their links: their IDs, and the list.
 */
const onTheList = async (email: string) => {
  const ids = { team: `ops-${crypto.randomUUID().slice(0, 8)}` };
  const theirs = `person-${crypto.randomUUID().slice(0, 8)}`;
  const others = `person-${crypto.randomUUID().slice(0, 8)}`;
  const store = onboardingStore(env);
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  const roster = {
    teams: [{ id: ids.team, name: "Ops", lead: null, does: "", off: false }],
    people: [
      {
        id: theirs,
        name: "Them",
        team: ids.team,
        // Their list address, in other letters.
        email: email.toUpperCase(),
        title: "",
        away: false,
      },
      {
        id: others,
        name: "Someone else",
        team: ids.team,
        email: `other-${crypto.randomUUID().slice(0, 8)}@acme.test`,
        title: "",
        away: false,
      },
    ],
  };
  await store.saveRoster(roster, by);
  await store.savePlan(
    {
      start: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      days: 14,
    },
    by
  );
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  return { theirs, others, roster };
};

/** A save of an interview as the page sends one. */
const progress = {
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What did you do this morning?" },
    { from: "person", text: "Saved after my erasure", typed: true },
  ],
  facts: [],
  phase: "story",
  wants: "answer",
  startedAt: Date.now(),
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

/** Most saves a test's page tries while their interview is erased. */
const savesWhileErasing = 200;

/** A link's path in `rows`, as the admin lists them, for `id`. */
const pathOf = (
  rows: readonly { person: string; path: string | null }[],
  id: string
): string | null => rows.find((row) => row.person === id)?.path ?? null;

/** How many invitations went to `address`, in any case. */
const invitedOf = async (address: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS count FROM invitations WHERE lower(email) = lower(?)"
  )
    .bind(address)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/** Core's database moved to the erasure key (migration 0323), in one batch. */
const toTheErasureKey = async () =>
  await env.DB.batch(
    erasureKeyMigration
      .split("--> statement-breakpoint")
      .map((statement) => env.DB.prepare(statement))
  );

/** Connects `person`'s own Microsoft account as a personal connection. */
const connectOwnAccount = async (person: Person): Promise<string> => {
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, String(person.person.oid)),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const [connection] = await person.api.connections.list();
  if (connection === undefined) {
    throw new Error("Not connected");
  }
  return connection.id;
};

/** What connect keeps of connection `id`, and its tokens and calls. */
const keptInConnect = async (id: string) => {
  const db = connectDb();
  const row = await db
    .prepare(
      "SELECT status, account_id AS accountId, account_name AS accountName, account_email AS accountEmail, account_addresses AS addresses, account_senders AS senders FROM connections WHERE id = ?"
    )
    .bind(id)
    .first<Record<string, string | null>>();
  const count = async (table: string) => {
    const counted = await db
      .prepare(`SELECT count(*) AS count FROM ${table} WHERE connection_id = ?`)
      .bind(id)
      .first<{ count: number }>();
    return counted?.count ?? 0;
  };
  return {
    status: row?.status,
    named: [
      row?.accountId,
      row?.accountName,
      row?.accountEmail,
      row?.addresses,
      row?.senders,
    ].some((value) => value !== null && value !== undefined),
    tokens: await count("connection_tokens"),
    calls: await count("idempotent_calls"),
  };
};

/** A call through connection `id` for `userId`, as connect keeps it. */
const madeCall = async (id: string, userId: string): Promise<void> => {
  await connectDb()
    .prepare(
      "INSERT INTO idempotent_calls (subject_type, subject_id, on_behalf_of, connection_id, action, idempotency_key, input_hash, state, output, created_at) VALUES ('app', 'app', ?, ?, 'mail.list', ?, 'h', 'done', '{\"subject\":\"Their mail\"}', ?)"
    )
    .bind(userId, id, crypto.randomUUID(), Date.now())
    .run();
};

/** How many rows of `table` `userId`'s own workspace holds. */
const inWorkspace = async (userId: string, table: string): Promise<number> =>
  await runInDurableObject(
    workspace(env, personalWorkspaceId(userId)),
    (_instance, state) =>
      state.storage.sql
        .exec<{ count: number }>(`SELECT count(*) AS count FROM ${table}`)
        .one().count
  );

/** The env a Durable Object instance runs with. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The object has no env");
  }
  return objectEnv;
};

/** An App with a store, sealed, current, and its store's ID. */
const appWithStore = async () => {
  const fixture = await appWith(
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
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
function Desk() {
  return <main>Desk</main>;
}

export const Route = createFileRoute("/")({ component: Desk });
`,
      }
    ),
    "Desk"
  );
  const release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  return {
    app: fixture.app,
    storeId: storeIdSchema.parse(release.store?.storeId),
  };
};

/** Runs `run` on store `storeId`'s own SQL. */
const inStore = async <T>(
  storeId: string,
  run: (sql: SqlStorage) => T
): Promise<T> =>
  await runInDurableObject(
    inJurisdiction(env, env.DATA_STORES).getByName(
      storeIdSchema.parse(storeId)
    ),
    (_instance, state) => run(state.storage.sql)
  );

/** An admin, and someone else they removed. */
const removedPerson = async (): Promise<{ admin: Person; person: Person }> => {
  const admin = await signedInApi(idp, "admin");
  const person = await signedInApi(idp, "builder");
  await admin.api.members.remove(person.userId);
  return { admin, person };
};

/**
 * A referral Max makes, naming Pim, while the person `erased` was on the
 * list (Max or Pim, by the address that was theirs) is erased as the model
 * reads it: the erasure runs from inside the faked provider's answer.
 * What the referral then saved: who Max named, and whether Max moved.
 */
const referralWhileErased = async (
  erased: "max" | "pim",
  /**
   * Listed under another address of theirs (the directory's), their
   * erasure's step for the list failing once: found only by the account
   * their link belongs to.
   */
  underAnother = false
) => {
  // The test draws the referral itself, inside its faked provider (aloneInTheStore).
  await aloneInTheStore();
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const { admin, person } = await removedPerson();
  const store = onboardingStore(env);
  const ids = await onboardingTeam(["lea", "max", "mia", "mo", "pim"]);
  await mapped(ids);
  await onList(
    "UPDATE people SET email = ? WHERE id = ?",
    underAnother
      ? `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`
      : String(person.person.email),
    ids[erased]
  );
  if (underAnother) {
    vi.spyOn(Onboarding.prototype, "eraseEntries").mockImplementationOnce(
      () => {
        throw new Error("The store is out of reach");
      }
    );
  }
  const works = await store.teamWorks(ids.team);
  const rota = works.find(({ name }) => name === "planning the rota");
  if (rota === undefined) {
    throw new Error("Expected the team's map");
  }
  await agree(ids.max, [
    fact("x1", "who", "Pim handles the new tickets, not Max."),
    fact("x2", "work", "Max plans the rota with Lea."),
  ]);
  // Their link is held by their account, as their sign-in opened it.
  await onList(
    "UPDATE links SET user_id = ? WHERE person = ?",
    person.userId,
    ids[erased]
  );
  let asked = 0;
  await answeringWith(
    async () => {
      asked += 1;
      if (asked === 1) {
        await admin.api.members.erase(
          person.userId,
          String(person.person.name)
        );
      }
      // The model's answer, once: it names Pim.
      return asked === 1
        ? {
            text: JSON.stringify({ does: rota.id, person: ids.pim }),
            inputTokens: 100,
            outputTokens: 20,
          }
        : undefined;
    },
    async () => await store.drawNext()
  );
  const after = await store.teamWorks(ids.team);
  const entries = await onboardingLog("interview.referred", store);
  return {
    asked,
    maxOnRota: after.find(({ id }) => id === rota.id)?.doers.includes(ids.max),
    // This team's referrals: the log holds earlier tests' too, whose people
    // the list no longer has.
    logged: entries
      .filter(({ about }) => about === ids.max)
      .map(({ about, named }) => [about, named]),
  };
};

/**
 * A key of workflow `workflowId`'s state set by a new run, and that run's
 * evidence kept past its details, as a key keeps it, unless the run is
 * `recent` (within its 30 days): with the pin of a real chat of
 * `personId`'s when given, as a start from that chat pins what it read
 * (workflow-starts.ts). The run's ID.
 */
const keptKey = async (
  workflowId: string,
  key: string,
  personId?: string,
  recent = false
): Promise<string> => {
  const runId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO workflow_state (workflow_resource_id, key, value, run_id, updated_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(workflowId, key, JSON.stringify(`${key} value`), runId, Date.now()),
    ...(recent
      ? []
      : [
          env.DB.prepare(
            "INSERT INTO kept_run_evidence (run_id, kept_at) VALUES (?, ?)"
          ).bind(runId, Date.now()),
        ]),
  ]);
  if (personId !== undefined) {
    const workspaceId = personalWorkspaceId(personId);
    const agentId = `agent-${crypto.randomUUID()}`;
    const chat = await workspace(env, workspaceId).createChat(
      "Questions",
      personId
    );
    await env.DB.prepare(
      "INSERT INTO run_chat_sources (run_id, source_id, workspace_id, chat_id, agent_id, person_id) VALUES (?, ?, ?, ?, ?, ?)"
    )
      .bind(
        runId,
        brainVersionRead(
          {
            source: { producer: "upload", id: crypto.randomUUID() },
            version: 1,
          },
          "person"
        ),
        workspaceId,
        chat.id,
        agentId,
        personId
      )
      .run();
  }
  return runId;
};

/** A staff-list person to add to `roster`'s first team. */
const newEntry = (
  roster: { teams: readonly { id: string }[] },
  email: string,
  name = "New"
) => ({
  id: `person-${crypto.randomUUID().slice(0, 8)}`,
  name,
  team: roster.teams[0]?.id ?? "",
  email,
  title: "",
  away: false,
});

/** The address entry `id` has on the list now; undefined off it. */
const listedAs = async (id: string): Promise<unknown> => {
  const [row] = await onList("SELECT email FROM people WHERE id = ?", id);
  return row?.email;
};

/**
 * Someone removed, erased while the list had them under the directory's
 * address (`listed`), not the one they signed in with, and their link
 * opened under it: an address only the store keeps out (GRA-2165).
 */
const erasedUnderAnother = async () => {
  const { admin, person } = await removedPerson();
  const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
  const { theirs, roster } = await onTheList(listed);
  await onboardingStore(env).openInterview({
    account: person.userId,
    address: listed,
  });
  await admin.api.members.erase(person.userId, String(person.person.name));
  const without = {
    ...roster,
    people: roster.people.filter(({ id }) => id !== theirs),
  };
  return { admin, person, listed, theirs, roster, without };
};

/**
 * Someone removed, on the list under the directory's address (`listed`),
 * not the one they signed in with, who opened their link under `account`
 * (their own by default) and whose entry an admin then took off the list,
 * a mail to that address sent before: all before any erasure (GRA-2194).
 */
const leftBeforeErasure = async (account?: string) => {
  const { admin, person } = await removedPerson();
  const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
  const { theirs, roster } = await onTheList(listed);
  const store = onboardingStore(env);
  await store.openInterview({
    account: account ?? person.userId,
    address: listed,
  });
  await onList(
    "INSERT INTO mail_outbox (key, about, to_address, mail, state, next_at, queued_at, settled_at) VALUES (?, ?, ?, '{}', 'sent', 0, ?, ?)",
    `link/${theirs}/${crypto.randomUUID()}`,
    theirs,
    listed,
    new Date().toISOString(),
    new Date().toISOString()
  );
  const without = {
    ...roster,
    people: roster.people.filter(({ id }) => id !== theirs),
  };
  await store.saveRoster(without, { type: "system" });
  return { admin, person, listed, roster, without };
};

const queuedFor = async (id: string) => {
  const rows = await onList(
    "SELECT key FROM mail_outbox WHERE about = ? AND state = 'queued'",
    id
  );
  return rows.length;
};

const referralsBy = async (id: string) => {
  const rows = await onList(
    "SELECT person FROM referrals WHERE person = ?",
    id
  );
  return rows.length;
};

const leadIs = async (id: string) => {
  await onList(
    "UPDATE teams SET lead = ? WHERE id = (SELECT team FROM people WHERE id = ?)",
    id,
    id
  );
};

// A reminder to them, still to go, as the onboarding queues one.
const queue = async (id: string): Promise<void> => {
  await onList(
    "INSERT INTO mail_outbox (key, about, to_address, mail, state, next_at, queued_at) VALUES (?, ?, 'them@acme.test', '{}', 'queued', ?, ?)",
    `reminder:${id}`,
    id,
    Date.now() + 86_400_000,
    new Date().toISOString()
  );
};

const listedCount = async (id: string) => {
  const rows = await onList("SELECT id FROM people WHERE id = ?", id);
  return rows.length;
};

describe("erasing a person", () => {
  it("deletes every kept value a run of their chats set and every pin of theirs, whatever the run's age, leaving other people's: withheld once they are removed, gone once erased", async () => {
    const { admin, person } = await removedPerson();
    const other = await signedInApi(idp, "builder");
    const by = {
      userId: admin.userId,
      role: "admin" as const,
      teams: [],
      staff: false,
    };
    const workflow = await createWorkflowResource(
      env,
      by,
      `keeps-${crypto.randomUUID().slice(0, 8)}`
    );
    await keptKey(workflow.id, "theirs", person.userId);
    await keptKey(workflow.id, "recent", person.userId, true);
    const others = await keptKey(workflow.id, "others", other.userId);
    await keptKey(workflow.id, "plain");
    const removed = await readWorkflowState(env, by, workflow.id);

    await admin.api.members.erase(person.userId, String(person.person.name));

    const keys = await env.DB.prepare(
      "SELECT key FROM workflow_state WHERE workflow_resource_id = ? ORDER BY key"
    )
      .bind(workflow.id)
      .all<{ key: string }>();
    const theirPins = await env.DB.prepare(
      "SELECT count(*) AS n FROM run_chat_sources WHERE person_id = ?"
    )
      .bind(person.userId)
      .first<number>("n");
    const otherPins = await env.DB.prepare(
      "SELECT count(*) AS n FROM run_chat_sources WHERE run_id = ? AND person_id = ?"
    )
      .bind(others, other.userId)
      .first<number>("n");
    const shown = await readWorkflowState(env, by, workflow.id);
    const next = await readableStateOf(env, workflow.id, admin.userId);

    expect({
      removed: removed.entries
        .filter(({ key }) => key === "theirs" || key === "recent")
        .map(({ withheld }) => withheld),
      keys: keys.results.map(({ key }) => key),
      theirPins,
      otherPins,
      shown: shown.entries.map(({ key }) => key),
      next: Object.keys(next.values),
    }).toStrictEqual({
      removed: ["revoked", "revoked"],
      keys: ["others", "plain"],
      theirPins: 0,
      otherPins: 1,
      shown: ["others", "plain"],
      next: ["plain"],
    });
  });

  it("erases their email and every sign-in, keeping only their name and ID", async () => {
    const { admin, person } = await removedPerson();
    // Two spaces, as a directory may have it: a page shows one to type.
    const name = "Anouk  Bakker";
    await env.DB.prepare("UPDATE users SET backdrop = ?, name = ? WHERE id = ?")
      .bind("dusk:grid:lime", name, person.userId)
      .run();
    const email = String(person.person.email);
    const preview = await admin.api.members.erasure(person.userId);

    const erased = await admin.api.members.erase(person.userId, "Anouk Bakker");

    const row = await userRow(person.userId);
    expect({
      preview,
      erased: {
        ...erased,
        requestedAt: typeof erased.requestedAt,
        completedAt: typeof erased.completedAt,
      },
      name: row?.name,
      emailKept: row?.email.toLowerCase() === email.toLowerCase(),
      emailLooksLikeOne: row?.email.includes(email.split("@")[0] ?? email),
      verified: row?.verified,
      image: row?.image,
      backdrop: row?.backdrop,
      accounts: await rowsOf("accounts", "user_id", person.userId),
      sessions: await rowsOf("sessions", "user_id", person.userId),
      after: await admin.api.members.erasure(person.userId),
    }).toMatchObject({
      preview: {
        userId: person.userId,
        name,
        email,
        removed: true,
        erasure: null,
        // Exactly what this erasure runs: nothing more is promised.
        areas: [
          "brain_shared",
          "identity",
          "channels",
          "connect",
          "teammates",
          "workspace",
          "apps",
          "interview",
          "runs",
          "brain",
          "brain_sources",
        ],
      },
      erased: {
        requestedAt: "string",
        completedAt: "string",
        areas: [
          { area: "brain_shared", state: "complete" },
          { area: "identity", state: "complete" },
          { area: "channels", state: "complete" },
          { area: "connect", state: "complete" },
          { area: "teammates", state: "complete" },
          { area: "workspace", state: "complete" },
          { area: "apps", state: "complete" },
          { area: "interview", state: "complete" },
          { area: "runs", state: "complete" },
          { area: "brain", state: "complete" },
          { area: "brain_sources", state: "complete" },
        ],
      },
      name,
      emailKept: false,
      emailLooksLikeOne: false,
      verified: 0,
      image: null,
      backdrop: null,
      accounts: 0,
      sessions: 0,
      after: { name, email: null, removed: true },
    });
  });

  it("runs the inventory's list of areas, and no other, so every table it files under an area is erased", async () => {
    const { admin, person } = await removedPerson();

    const { areas } = await admin.api.members.erasure(person.userId);

    // Removal is not an area of the erasure: it comes before it. Connect's
    // area files no table here: what it erases is in connect's database.
    const filed = new Set(
      Object.values(erasureInventory).flatMap((kind) =>
        "erased" in kind && kind.erased !== "removal" ? [kind.erased] : []
      )
    );
    expect({
      listed: areas.toSorted(),
      filedButNotRun: [...filed].filter((area) => !areas.includes(area)),
    }).toStrictEqual({
      listed: erasureAreas.filter((area) => area !== "removal").toSorted(),
      filedButNotRun: [],
    });
  });

  it("keeps their name on the company's records, so what they did stays traceable", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const name = String(person.person.name);
    // A record of theirs the company keeps: an app they asked Grasp for.
    const asked = await person.api.connections.requestApp({
      name: `Wanted ${crypto.randomUUID().slice(0, 8)}`,
    });
    // And one someone else asked for first, which they asked for too.
    const joined = await admin.api.connections.requestApp({
      name: `Wanted ${crypto.randomUUID().slice(0, 8)}`,
    });
    await person.api.connections.requestApp({ name: joined.name });
    await admin.api.members.remove(person.userId);

    await admin.api.members.erase(person.userId, name);

    const requests = await admin.api.connections.appRequests();
    expect(
      requests.find(({ id }) => id === asked.id)?.requestedBy
    ).toStrictEqual({ userId: person.userId, name });
    expect(
      requests
        .find(({ id }) => id === joined.id)
        ?.askers.map(({ userId }) => userId)
    ).toStrictEqual([admin.userId, person.userId]);
  });

  it("is for admins only: not the person or a builder, and a refusal changes and records nothing", async () => {
    const { person } = await removedPerson();
    const name = String(person.person.name);
    const builder = await signedInApi(idp, "builder");
    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          outcome(builder.api.members.erasure(person.userId)),
          outcome(builder.api.members.erase(person.userId, name)),
        ])
      ).resolves.toStrictEqual(["role.forbidden", "role.forbidden"]);
    });
    expect(byPeople(audited)).toStrictEqual([]);
    await expect(emailOf(person.userId)).resolves.toBe(
      String(person.person.email)
    );
  });

  it("refuses someone still a member, the admin themselves, and a name that isn't theirs now", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { person } = await removedPerson();
    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          outcome(
            admin.api.members.erase(member.userId, String(member.person.name))
          ),
          outcome(
            admin.api.members.erase(admin.userId, String(admin.person.name))
          ),
          // Another person's name, or theirs in other letters: a mix-up.
          outcome(
            admin.api.members.erase(person.userId, String(member.person.name))
          ),
          outcome(
            admin.api.members.erase(
              person.userId,
              String(person.person.name).toUpperCase()
            )
          ),
        ])
      ).resolves.toStrictEqual([
        "member.erase_not_removed",
        "member.self",
        "member.erase_name_mismatch",
        "member.erase_name_mismatch",
      ]);
    });
    expect(byPeople(audited)).toStrictEqual([]);
    await expect(emailOf(person.userId)).resolves.toBe(
      String(person.person.email)
    );
    await expect(emailOf(member.userId)).resolves.toBe(
      String(member.person.email)
    );
  });

  it("keeps them out: signing in again under their old email gives no session, and they can't be invited back", async () => {
    const { admin, person } = await removedPerson();
    await admin.api.members.erase(person.userId, String(person.person.name));

    const again = await signIn(idp, "microsoft", person.person);
    expect(again.session).toBeUndefined();
    // Refused before Better Auth wrote anything of theirs again.
    await expect(storedOf(person.person)).resolves.toStrictEqual({
      users: 0,
      accounts: 0,
    });
    await expect(
      outcome(admin.api.members.invite(String(person.person.email), "user"))
    ).resolves.toBe("member.invite_removed");
    const listed = await admin.api.members.list();
    expect(listed.map(({ email }) => email)).not.toContain(
      String(person.person.email)
    );
  });

  it("keeps them out under another address too: the identity their IdP verified was theirs", async () => {
    const { admin, person } = await removedPerson();
    await admin.api.members.erase(person.userId, String(person.person.name));
    const [, domain] = String(person.person.email).split("@");

    const renamed = {
      ...person.person,
      email: `renamed-${crypto.randomUUID().slice(0, 8)}@${domain}`,
    };

    const again = await signIn(idp, "microsoft", renamed);

    expect({
      session: again.session,
      stored: await storedOf(renamed),
    }).toStrictEqual({
      session: undefined,
      stored: { users: 0, accounts: 0 },
    });
  });

  it("keeps them out once staff rotated the deployment's secrets: at sign-in under their address or identity, from an invitation and from the staff list, and an admin still releases their address", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs, roster } = await onTheList(email);
    const erasing = await apiBeforeRotation(idp, admin.person);
    await erasing.api.members.erase(person.userId, String(person.person.name));

    // From here on, core runs under the rotated secrets.
    const again = await signIn(idp, "microsoft", person.person);
    const renamed = {
      ...person.person,
      email: `renamed-${unique()}@acme.test`,
    };
    const underAnother = await signIn(idp, "microsoft", renamed);
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const without = {
      ...roster,
      people: roster.people.filter(({ id }) => id !== theirs),
    };
    await store.saveRoster(without, by);
    const back = newEntry(roster, email);
    await store.saveRoster(
      { ...without, people: [...without.people, back] },
      by
    );

    expect({
      session: again.session,
      underAnother: underAnother.session,
      stored: [await storedOf(person.person), await storedOf(renamed)],
      invited: await outcome(admin.api.members.invite(email, "user")),
      listed: await listedAs(back.id),
      released: await admin.api.members.releaseAddress(email),
    }).toStrictEqual({
      session: undefined,
      underAnother: undefined,
      stored: [
        { users: 0, accounts: 0 },
        { users: 0, accounts: 0 },
      ],
      invited: "member.invite_removed",
      listed: "",
      released: { released: true },
    });
  });

  it("says so when an erasure under an older key is finished under the new one: the step that finds their invitations by address skipped, and their address not kept out", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    await env.DB.prepare(
      "INSERT INTO invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES (?, 'organization', ?, 'user', 'canceled', ?, ?, ?)"
    )
      .bind(
        crypto.randomUUID(),
        email,
        Date.now() + 60_000,
        Date.now() - 1000,
        admin.userId
      )
      .run();
    // Its invitations held as the erasure runs, so `channels` waits.
    const held = `hold_invitations_${uniqueLetters()}`;
    await env.DB.prepare(
      `CREATE TRIGGER ${held} BEFORE DELETE ON invitations
       WHEN lower(OLD.email) = lower('${email}')
       BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
    ).run();
    await admin.api.members.erase(person.userId, String(person.person.name));
    await env.DB.prepare(`DROP TRIGGER ${held}`).run();
    // Its hash made under the key before the erasure key, as a version
    // before it made one after the migration ran.
    await env.DB.prepare(
      "UPDATE person_erasures SET email_key_version = 1 WHERE user_id = ?"
    )
      .bind(person.userId)
      .run();

    await runMinuteTasks();

    const { erasure, addressKeptOut } = await admin.api.members.erasure(
      person.userId
    );
    const { people } = await admin.api.members.removed();
    expect({
      completed: typeof erasure?.completedAt,
      channels: erasure?.areas.find(({ area }) => area === "channels")?.state,
      addressKeptOut,
      listed: people.find(({ userId }) => userId === person.userId)
        ?.addressKeptOut,
      // Still there, as "skipped" says.
      invited: await invitedOf(email),
    }).toStrictEqual({
      completed: "string",
      channels: "skipped",
      addressKeptOut: false,
      listed: false,
      invited: 1,
    });
  });

  it("lets nobody in while core has no erasure key, or one too short: no session, no user or account, and no member from the directory", async () => {
    const outcomes = [];
    for (const key of ["", "k".repeat(31)]) {
      const coreEnv: Env = { ...env, ERASURE_KEY: key };
      const claims = entraPerson(acmeTenant);
      // oxlint-disable-next-line no-await-in-loop -- one key at a time
      const signedInNow = await signIn(idp, "microsoft", claims, { coreEnv });
      const oid = String(claims.oid);
      // oxlint-disable-next-line no-await-in-loop -- one key at a time
      const fromDirectory = await outcome(
        memberFromDirectory(coreEnv, oid, {
          id: oid,
          name: String(claims.name),
          email: String(claims.email),
          department: "",
          title: "",
          manager: null,
        })
      );
      outcomes.push({
        session: signedInNow.session,
        // oxlint-disable-next-line no-await-in-loop -- one key at a time
        stored: await storedOf(claims),
        // oxlint-disable-next-line no-await-in-loop -- one key at a time
        madeFromDirectory: await rowsOf("accounts", "account_id", oid),
        fromDirectory,
      });
    }

    const refused = {
      session: undefined,
      stored: { users: 0, accounts: 0 },
      madeFromDirectory: 0,
      fromDirectory: "TypeError: ERASURE_KEY must be at least 32 characters",
    };
    expect(outcomes).toStrictEqual([refused, refused]);
  });

  it("shows an erasure whose hashes were keyed from the auth secret as no longer keeping their address out once migrated, its record kept, leaves one keyed from the erasure key, and drops the onboarding store's old hashes", async () => {
    const before = await removedPerson();
    const now = await removedPerson();
    for (const { admin, person } of [before, now]) {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await admin.api.members.erase(person.userId, String(person.person.name));
    }
    // Made before the erasure key: under the key of version 1.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE person_erasures SET email_key_version = 1 WHERE user_id = ?"
      ).bind(before.person.userId),
      env.DB.prepare(
        "UPDATE erased_subjects SET key_version = 1 WHERE user_id = ?"
      ).bind(before.person.userId),
    ]);

    // And the onboarding store's hashes of an address an erasure keeps off
    // the list, and of one an entry that left had: all made under it too.
    await onList(
      "INSERT INTO erased_addresses (hash, user_id, released) VALUES (?, ?, 0)",
      `old-${unique()}`,
      before.person.userId
    );
    await onList(
      "INSERT INTO left_addresses (user_id, hash) VALUES (?, ?)",
      before.person.userId,
      `old-${unique()}`
    );

    await toTheErasureKey();
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      for (const statement of onboardingErasureKeyMigration.split(
        "--> statement-breakpoint"
      )) {
        state.storage.sql.exec(statement);
      }
    });

    const seen = async ({ admin, person }: typeof before) => {
      const { erasure, addressKeptOut } = await admin.api.members.erasure(
        person.userId
      );
      return {
        done: typeof erasure?.completedAt,
        addressKeptOut,
        subjects:
          (await rowsOf("erased_subjects", "user_id", person.userId)) > 0,
      };
    };
    expect({
      before: await seen(before),
      now: await seen(now),
      onTheList: [
        ...(await onList("SELECT hash FROM erased_addresses")),
        ...(await onList("SELECT hash FROM left_addresses")),
      ],
    }).toStrictEqual({
      before: { done: "string", addressKeptOut: false, subjects: false },
      now: { done: "string", addressKeptOut: true, subjects: true },
      onTheList: [],
    });
  });

  it("keeps their address out of an invitation even when the erasure finishes as it is made", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    // Core's database as the invitation reaches it: just before its insert
    // runs, after every check before it, the erasure runs to its end.
    const inserts = new WeakSet<D1PreparedStatement>();
    let erasing: Promise<unknown> | undefined;
    const real = env.DB;
    // The statement, and every binding of it, known as the insert.
    const tagged = (statement: D1PreparedStatement): D1PreparedStatement => {
      inserts.add(statement);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values) => tagged(bind(...values));
      return statement;
    };
    const interleaved: D1Database = {
      prepare: (query) => {
        const statement = real.prepare(query);
        return /^insert into "invitations"/iu.test(query)
          ? tagged(statement)
          : statement;
      },
      batch: async <T>(statements: D1PreparedStatement[]) => {
        if (statements.some((statement) => inserts.has(statement))) {
          erasing ??= admin.api.members.erase(
            person.userId,
            String(person.person.name)
          );
          await erasing;
        }
        return await real.batch<T>(statements);
      },
      exec: async (query) => await real.exec(query),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const { core } = await openRpc(admin.session, {
      coreEnv: { ...env, DB: interleaved },
    });

    const invited = await outcome(
      core.authenticate().members.invite(email, "user")
    );

    const after = await admin.api.members.erasure(person.userId);
    const invitations = await env.DB.prepare(
      "SELECT count(*) AS count FROM invitations WHERE lower(email) = lower(?)"
    )
      .bind(email)
      .first<{ count: number }>();
    expect({
      erased: typeof after.erasure?.completedAt,
      invited,
      invitations: invitations?.count,
    }).toStrictEqual({
      erased: "string",
      invited: "member.invite_removed",
      invitations: 0,
    });
  });

  it("answers where it stands when asked again, and is recorded once, by IDs only", async () => {
    const { admin, person } = await removedPerson();
    const name = String(person.person.name);
    const audited = await auditedDuring(async () => {
      const first = await admin.api.members.erase(person.userId, name);
      // Once erased, the name they had still asks for them.
      const again = await admin.api.members.erase(person.userId, name);
      expect(again).toStrictEqual(first);
    });
    const requested = audited.filter(
      ({ action }) => action === "member.erasure.requested"
    );
    const completed = audited.filter(
      ({ action }) => action === "member.erased"
    );
    expect({
      requested: requested.length,
      completed: completed.length,
      record: requested[0],
    }).toMatchObject({
      requested: 1,
      completed: 1,
      record: {
        source: "core",
        actor: { type: "person", userId: admin.userId },
        target: { type: "member" },
        detail: { userId: person.userId },
      },
    });
    const text = JSON.stringify(audited);
    expect(text).not.toContain(String(person.person.email));
    expect(text).not.toContain(name);
  });

  it("waits for the Brain to finish deleting their own store without counting a failure or logging one, and is finished by the clock", async () => {
    const { admin, person } = await removedPerson();
    const name = String(person.person.name);
    // Something of theirs alone in their own store: its erasure waits out
    // the time an add under way has to write a file.
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: "A note of theirs alone",
      readers: { kind: "owner", personId: person.userId },
    });
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(JSON.stringify(args));
    });
    let pending: Awaited<ReturnType<typeof admin.api.members.erase>>;
    try {
      pending = await admin.api.members.erase(person.userId, name);
      // A minute on: their own store is still deleting, as expected.
      await runMinuteTasks();
    } finally {
      spy.mockRestore();
    }
    const attempts = await env.DB.prepare(
      "SELECT attempts FROM person_erasure_areas WHERE user_id = ? AND area = 'brain_sources'"
    )
      .bind(person.userId)
      .first<{ attempts: number }>();
    await finishedByTheClock(person.userId);
    const done = await admin.api.members.erasure(person.userId);

    expect({
      pending: pending.areas.find(({ area }) => area === "brain_sources"),
      attempts: attempts?.attempts,
      failedLogged: logged.some((line) =>
        line.includes("member.erasure_failed")
      ),
      done: typeof done.erasure?.completedAt,
    }).toStrictEqual({
      pending: { area: "brain_sources", state: "pending" },
      attempts: 0,
      failedLogged: false,
      done: "string",
    });
  });

  it("counts and logs a person's own store still deleting past the Brain's bound for it, once, whatever failed before, and fails the clock's run each time", async () => {
    const { admin, person } = await removedPerson();
    const name = String(person.person.name);
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: "A note of theirs alone",
      readers: { kind: "owner", personId: person.userId },
    });
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(JSON.stringify(args));
    });
    try {
      await admin.api.members.erase(person.userId, name);
      // Asked for longer ago than the Brain lets a store be still deleting,
      // and failed twice before it grew stuck, for another reason.
      const askedAt = Date.now() - stillDeletingAtMostMs - 60_000;
      await env.DB.prepare(
        "UPDATE person_erasures SET requested_at = ? WHERE user_id = ?"
      )
        .bind(askedAt, person.userId)
        .run();
      await env.DB.prepare(
        "UPDATE person_erasure_areas SET attempts = 2, updated_at = ? WHERE user_id = ? AND area = 'brain_sources'"
      )
        .bind(askedAt + 60_000, person.userId)
        .run();
      for (const _run of [1, 2]) {
        // Its record counts failures in a row, so none may pass between.
        // oxlint-disable-next-line no-await-in-loop -- one run after the other
        await expect(runClockTask("members.erasures")).rejects.toThrow(
          "of what it owed failed"
        );
      }
    } finally {
      spy.mockRestore();
    }
    const area = await env.DB.prepare(
      "SELECT attempts, state FROM person_erasure_areas WHERE user_id = ? AND area = 'brain_sources'"
    )
      .bind(person.userId)
      .first<{ attempts: number; state: string }>();
    // Not left stuck: it would fail the clock's run for the tests after it.
    await finishedByTheClock(person.userId);
    expect({
      area,
      failedLogged: logged.filter((line) =>
        line.includes("member.erasure_failed")
      ).length,
    }).toStrictEqual({
      area: { attempts: 3, state: "pending" },
      failedLogged: 1,
    });
  });

  it("counts and logs a teammate that still holds what it knows of them past that bound, once, and nothing before, and fails the clock's run until it is done", async () => {
    const { admin, person } = await removedPerson();
    const teammate = `stuck-${crypto.randomUUID()}`;
    // A hand-over no pass takes up again: its next try is years away.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teammates (id, create_key, create_hash, state, generation, created_at, updated_at) VALUES (?1, ?1, ?1, 'erased', 1, 1, 1)"
      ).bind(teammate),
      env.DB.prepare(
        "INSERT INTO teammate_erasures (teammate_id, kind, lookup, phase, operation_id, next_at) VALUES (?, 'person', ?, 'pending', 'stuck', ?)"
      ).bind(teammate, person.userId, Date.UTC(2100, 0)),
    ]);
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(JSON.stringify(args));
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const now = async () => ({
      area: await env.DB.prepare(
        "SELECT attempts, state FROM person_erasure_areas WHERE user_id = ? AND area = 'teammates'"
      )
        .bind(person.userId)
        .first(),
      failedLogged: logged.filter((line) =>
        line.includes("member.erasure_failed")
      ).length,
    });

    await admin.api.members.erase(person.userId, String(person.person.name));
    await runMinuteTasks();
    const waiting = await now();
    const askedAt = Date.now() - stillDeletingAtMostMs - 60_000;
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE person_erasures SET requested_at = ? WHERE user_id = ?"
      ).bind(askedAt, person.userId),
      env.DB.prepare(
        "UPDATE person_erasure_areas SET updated_at = ? WHERE user_id = ? AND area = 'teammates'"
      ).bind(askedAt, person.userId),
    ]);
    for (const _run of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- one run after the other
      await expect(runClockTask("members.erasures")).rejects.toThrow(
        "of what it owed failed"
      );
    }
    const stuck = await now();
    await env.DB.prepare(
      "UPDATE teammate_erasures SET phase = 'done', next_at = NULL, completed_at = 1 WHERE teammate_id = ?"
    )
      .bind(teammate)
      .run();
    // Done late is done: this run fails nothing.
    await runClockTask("members.erasures");

    expect({ waiting, stuck, done: await now() }).toStrictEqual({
      waiting: { area: { attempts: 0, state: "pending" }, failedLogged: 0 },
      stuck: { area: { attempts: 1, state: "pending" }, failedLogged: 1 },
      done: { area: { attempts: 1, state: "complete" }, failedLogged: 1 },
    });
  });

  it("is finished by the clock once an area failed, however it stopped", async () => {
    const { admin, person } = await removedPerson();
    const name = String(person.person.name);
    // The area fails as the request runs it: its sign-ins can't go yet.
    await env.DB.prepare(
      `CREATE TRIGGER IF NOT EXISTS keep_accounts_${person.userId.replaceAll("-", "_")}
       BEFORE DELETE ON accounts WHEN OLD.user_id = '${person.userId}'
       BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
    ).run();
    const pending = await admin.api.members.erase(person.userId, name);
    // The clock's run fails with it, so its record says the job fails.
    await expect(runClockTask("members.erasures")).rejects.toThrow(
      "of what it owed failed"
    );
    await env.DB.prepare(
      `DROP TRIGGER keep_accounts_${person.userId.replaceAll("-", "_")}`
    ).run();
    const meanwhile = {
      email: await emailOf(person.userId),
      accounts: await rowsOf("accounts", "user_id", person.userId),
    };

    await runMinuteTasks();

    const done = await admin.api.members.erasure(person.userId);
    expect({
      pending,
      meanwhile,
      done: {
        email: done.email,
        completed: typeof done.erasure?.completedAt,
        areas: done.erasure?.areas,
      },
      accounts: await rowsOf("accounts", "user_id", person.userId),
    }).toMatchObject({
      pending: {
        completedAt: null,
        areas: [
          { area: "brain_shared", state: "complete" },
          { area: "identity", state: "pending" },
          { area: "channels", state: "complete" },
          // It keeps the connections' accounts `identity` forgets.
          { area: "connect", state: "pending" },
          { area: "teammates", state: "complete" },
          { area: "workspace", state: "complete" },
          { area: "apps", state: "complete" },
          { area: "interview", state: "complete" },
          { area: "runs", state: "complete" },
          { area: "brain", state: "complete" },
          { area: "brain_sources", state: "complete" },
        ],
      },
      // Nothing of the area went: one statement, or none of it.
      meanwhile: { email: String(person.person.email), accounts: 1 },
      done: {
        email: null,
        completed: "string",
        areas: [
          { area: "brain_shared", state: "complete" },
          { area: "identity", state: "complete" },
          { area: "channels", state: "complete" },
          { area: "connect", state: "complete" },
          { area: "teammates", state: "complete" },
          { area: "workspace", state: "complete" },
          { area: "apps", state: "complete" },
          { area: "interview", state: "complete" },
          { area: "runs", state: "complete" },
          { area: "brain", state: "complete" },
          { area: "brain_sources", state: "complete" },
        ],
      },
      accounts: 0,
    });
  });

  it("links no account to them once their erasure deleted theirs, though a sign-in had found them before", async () => {
    const { admin, person } = await removedPerson();
    const late = googlePerson();
    await admin.api.members.erase(person.userId, String(person.person.name));
    // A sign-in under way, which found them by their address before the
    // erasure, links its account to them after the erasure deleted theirs:
    // Better Auth's own write, refused in its statement (migration 0272).
    const linked = await outcome(
      env.DB.prepare(
        "INSERT INTO accounts (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (?, ?, 'google', ?, 0, 0)"
      )
        .bind(crypto.randomUUID(), String(late.sub), person.userId)
        .run()
    );
    await runMinuteTasks();

    const done = await admin.api.members.erasure(person.userId);
    expect({
      linked: linked === "ok",
      done: done.erasure?.areas.filter(({ area }) => area === "identity"),
      accounts: await rowsOf("accounts", "user_id", person.userId),
    }).toStrictEqual({
      linked: false,
      done: [{ area: "identity", state: "complete" }],
      accounts: 0,
    });
  });

  it("keeps their old address out until an admin releases it, audited by ID only, and only for admins", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const builder = await signedInApi(idp, "builder");
    const before = await admin.api.members.erasure(person.userId);

    const audited = await auditedDuring(async () => {
      await expect(
        outcome(builder.api.members.releaseAddress(email))
      ).resolves.toBe("role.forbidden");
      await expect(
        admin.api.members.releaseAddress(email.toUpperCase())
      ).resolves.toStrictEqual({ released: true });
      // Released already, or never an erased person's: nothing to release.
      await expect(
        admin.api.members.releaseAddress(email)
      ).resolves.toStrictEqual({ released: false });
    });

    const invited = await admin.api.members.invite(email, "user");
    const after = await admin.api.members.erasure(person.userId);
    const released = audited.filter(
      ({ action }) => action === "member.address.released"
    );
    expect({
      before: before.addressKeptOut,
      after: after.addressKeptOut,
      invited: invited.email,
      released: released.map(({ actor, detail }) => ({ actor, detail })),
      text: JSON.stringify(released).includes(email.split("@")[0] ?? email),
    }).toStrictEqual({
      before: true,
      after: false,
      invited: email.toLowerCase(),
      released: [
        {
          actor: { type: "person", userId: admin.userId },
          detail: { userId: person.userId },
        },
      ],
      text: false,
    });
  });

  it("erases what core keeps of them for the Brain before it answers: who answered a gap", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const marker = `planted${unique().replaceAll("-", "")}`;
    // A gap they answered: the answer is the company's, who gave it theirs.
    const gap = `gap-${marker}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: `src-${marker}`,
        kind: "interview",
        title: "Finance interview",
        date: "2026-10-20",
      },
      {
        type: "gap",
        id: gap,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: `src-${marker}`,
      },
    ]);
    await person.api.brain.answerGap(gap, "About two hundred.");
    await admin.api.members.remove(person.userId);

    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    // Gone when the erasure answers, without the clock.
    const answered = await env.DB.prepare(
      "SELECT answer, answered_by AS answeredBy FROM brain_gap_states WHERE gap_id = ?"
    )
      .bind(gap)
      .first<{ answer: string | null; answeredBy: string | null }>();
    expect({
      done: typeof erased.completedAt,
      brain: erased.areas.find(({ area }) => area === "brain")?.state,
      answered,
    }).toStrictEqual({
      done: "string",
      brain: "complete",
      answered: { answer: "About two hundred.", answeredBy: null },
    });
  });

  it("forgets their uploads into the Brain for themselves alone once the Brain erased them, and keeps what they uploaded for a team", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const mate = await signedInApi(idp, "user");
    const teamId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(teamId, `Team ${teamId}`, organizationId, Date.now()),
      ...[person, mate].map(({ userId }) =>
        env.DB.prepare(
          "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
        ).bind(crypto.randomUUID(), teamId, userId, Date.now())
      ),
    ]);
    const word = `w${crypto
      .randomUUID()
      .replaceAll(/[^a-f]/gu, "")
      .slice(0, 10)}`;
    await person.api.brainSources.upload(
      { name: "Mine.vtt", bytes: captions("Only mine") },
      { kind: "me" },
      crypto.randomUUID()
    );
    const { source: shared } = await person.api.brainSources.upload(
      { name: "Team.vtt", bytes: captions(`For the team ${word}`) },
      { kind: "team", teamId },
      crypto.randomUUID()
    );
    const uploads = async (readers: string) => {
      const row = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_uploads WHERE uploaded_by = ? AND readers = ?"
      )
        .bind(person.userId, readers)
        .first<{ count: number }>();
      return row?.count ?? 0;
    };
    const before = { own: await uploads("me"), team: await uploads("team") };
    await admin.api.members.remove(person.userId);

    await admin.api.members.erase(person.userId, String(person.person.name));
    // Their own store is deleted whole, which takes the clock's next pass.
    await finishedByTheClock(person.userId);
    const { items } = await mate.api.brainSources.search(word);

    expect({
      before,
      after: { own: await uploads("me"), team: await uploads("team") },
      // By its words: recall also adds passages by meaning alone.
      teamFinds: items.flatMap(({ source, found }) =>
        found === "meaning" ? [] : [source.id]
      ),
    }).toStrictEqual({
      before: { own: 1, team: 1 },
      after: { own: 0, team: 1 },
      teamFinds: [shared.id],
    });
  });

  it("stops what still runs for them, and takes their decision confirmations, and leaves everyone else's", async () => {
    const { admin, person } = await removedPerson();
    const other = await signedInApi(idp, "builder");
    const runFor = await waitingRuns(admin.userId);
    const theirs = await runFor(person.userId);
    const others = await runFor(other.userId);

    await admin.api.members.erase(person.userId, String(person.person.name));

    expect({
      theirRun: await stopAsked(theirs),
      otherRun: await stopAsked(others),
      theirConfirmations: await rowsOf(
        "workflow_decision_confirmations",
        "user_id",
        person.userId
      ),
      otherConfirmations: await rowsOf(
        "workflow_decision_confirmations",
        "user_id",
        other.userId
      ),
      // Their run stays, a company record naming them.
      theirRunKept: await rowsOf(
        "workflow_resource_runs",
        "principal_id",
        person.userId
      ),
    }).toStrictEqual({
      theirRun: true,
      otherRun: false,
      theirConfirmations: 0,
      otherConfirmations: 1,
      theirRunKept: 1,
    });
  });

  it("stops a run of theirs whose stop a pass claimed and died before sending, once the claim is old enough to be tried again", async () => {
    const { admin, person } = await removedPerson();
    const runFor = await waitingRuns(admin.userId);
    const theirs = await runFor(person.userId);
    // A pass of their erasure claimed the run's stop and died before
    // sending it.
    const claim = async (at: number): Promise<void> => {
      await env.DB.prepare(
        "UPDATE workflow_resource_runs SET stop_requested_at = ? WHERE id = ?"
      )
        .bind(at, theirs)
        .run();
    };
    await claim(Date.now());
    const stopsOf = (events: readonly AuditEvent[]) =>
      events.filter(
        ({ action, target }) =>
          action.startsWith("workflow.run.") && target?.id === theirs
      ).length;

    const first = await auditedDuring(async () => {
      await admin.api.members.erase(person.userId, String(person.person.name));
    });
    const pending = await admin.api.members.erasure(person.userId);
    // Past the time a claim is held, the next pass tries it again.
    await claim(Date.now() - 6 * 60_000);
    const later = await auditedDuring(async () => {
      await runMinuteTasks();
    });
    const done = await admin.api.members.erasure(person.userId);

    expect({
      firstStops: stopsOf(first),
      firstRuns: areaOf(pending, "runs"),
      laterStops: stopsOf(later),
      laterRuns: areaOf(done, "runs"),
    }).toStrictEqual({
      firstStops: 0,
      // Never complete while a run's stop wasn't taken.
      firstRuns: "pending",
      laterStops: 1,
      laterRuns: "complete",
    });
  });

  it("takes what the voice said for them as an admin out of its cache, and leaves another admin's", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "admin");
    const theirs = `Hello ${uniqueLetters()}, I'm Stephen.`;
    const other = `Hello ${uniqueLetters()}, welcome back.`;
    const said = [
      await sayForAdmin(person.session, theirs),
      await sayForAdmin(admin.session, other),
    ];
    // An admin's lines are kept in the admin's own voice (ElevenLabs).
    const before = [await stillKept(theirs), await stillKept(other)];
    await admin.api.members.remove(person.userId);

    await admin.api.members.erase(person.userId, String(person.person.name));

    const noted = await runInDurableObject(
      onboardingStore(env),
      (_instance, state) =>
        state.storage.sql
          .exec(
            "SELECT key FROM spoken_keys WHERE who = ?",
            `admin:${person.userId}`
          )
          .toArray().length
    );
    expect({
      said,
      before,
      theirs: await stillKept(theirs),
      other: await stillKept(other),
      noted,
    }).toStrictEqual({
      said: [200, 200],
      before: [true, true],
      theirs: false,
      other: true,
      noted: 0,
    });
  });

  it("keeps the interview area going while the voice's cache can't take what was said for them, and finishes it once the store's alarm took it out", async () => {
    // Only the test runs the store's alarm.
    await holdAlarm();
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "admin");
    const theirs = `Hello ${uniqueLetters()}, I'm Stephen.`;
    const said = await sayForAdmin(person.session, theirs);
    await admin.api.members.remove(person.userId);
    // The cache refuses to take any line out while the erasure runs.
    const deleting = env.FILES.delete.bind(env.FILES);
    const down = vi
      .spyOn(env.FILES, "delete")
      .mockImplementation(async (keys) => {
        const each = Array.isArray(keys) ? keys : [keys];
        if (each.some((key) => key.startsWith("spoken-lines/"))) {
          throw new Error("The cache can't be reached.");
        }
        await deleting(keys);
      });
    let pending: Awaited<ReturnType<typeof admin.api.members.erase>>;
    try {
      pending = await admin.api.members.erase(
        person.userId,
        String(person.person.name)
      );
    } finally {
      down.mockRestore();
    }
    const meanwhile = await stillKept(theirs);
    // The store's alarm takes the line out, then the clock finishes the erasure.
    await runHeldAlarm();
    await runMinuteTasks();
    const done = await admin.api.members.erasure(person.userId);

    expect({
      said,
      pending: pending.areas.find(({ area }) => area === "interview")?.state,
      meanwhile,
      done: areaOf(done, "interview"),
      theirs: await stillKept(theirs),
    }).toStrictEqual({
      said: 200,
      pending: "pending",
      meanwhile: true,
      done: "complete",
      theirs: false,
    });
  });

  it("waits on the voice's lines without a failure until the Brain's bound for its own erasure, then counts and logs the interview area as failed, once", async () => {
    await holdAlarm();
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "admin");
    const said = await sayForAdmin(
      person.session,
      `Hello ${uniqueLetters()}, I'm Stephen.`
    );
    await admin.api.members.remove(person.userId);
    // The cache refuses to take any line out, all along.
    const deleting = env.FILES.delete.bind(env.FILES);
    const down = vi
      .spyOn(env.FILES, "delete")
      .mockImplementation(async (keys) => {
        const each = Array.isArray(keys) ? keys : [keys];
        if (each.some((key) => key.startsWith("spoken-lines/"))) {
          throw new Error("The cache can't be reached.");
        }
        await deleting(keys);
      });
    const failed: string[] = [];
    const logged = vi.spyOn(console, "error").mockImplementation((...args) => {
      failed.push(JSON.stringify(args));
    });
    const attempts = async (): Promise<unknown> => {
      const row = await env.DB.prepare(
        "SELECT attempts FROM person_erasure_areas WHERE user_id = ? AND area = 'interview'"
      )
        .bind(person.userId)
        .first<{ attempts: number }>();
      return row?.attempts;
    };
    let within: unknown;
    let past: unknown;
    let after: unknown;
    try {
      await admin.api.members.erase(person.userId, String(person.person.name));
      await runMinuteTasks();
      within = await attempts();
      // Asked for longer ago than the Brain lets its own erasure take, and
      // not counted as failed since.
      const askedAt = Date.now() - stillDeletingAtMostMs - 60_000;
      await env.DB.prepare(
        "UPDATE person_erasures SET requested_at = ? WHERE user_id = ?"
      )
        .bind(askedAt, person.userId)
        .run();
      await env.DB.prepare(
        "UPDATE person_erasure_areas SET updated_at = ? WHERE user_id = ? AND area = 'interview'"
      )
        .bind(askedAt, person.userId)
        .run();
      await runMinuteTasks();
      past = await attempts();
      await runMinuteTasks();
      after = await attempts();
    } finally {
      down.mockRestore();
      logged.mockRestore();
    }
    // The cache back: the store's alarm takes the line out, and the clock
    // finishes the area.
    await runHeldAlarm();
    await runMinuteTasks();
    const done = await admin.api.members.erasure(person.userId);
    expect({
      said,
      within,
      past,
      after,
      done: areaOf(done, "interview"),
      logged: failed.filter(
        (line) =>
          line.includes("member.erasure_failed") &&
          line.includes('"interview"') &&
          line.includes("past the time they may take")
      ).length,
    }).toStrictEqual({
      said: 200,
      within: 0,
      past: 1,
      after: 1,
      done: "complete",
      logged: 1,
    });
  });

  it("forgets that an erasure found an entry by an address once it is released and kept out for someone else", async () => {
    const store = onboardingStore(env);
    const hash = await sha256Hex(`released-${unique()}`);
    const before = `erased-${unique()}`;
    const now = `erased-${unique()}`;
    // Found by the erasure before, then released by an admin.
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO erased_addresses (hash, user_id, released, matched) VALUES (?, ?, 1, 1)",
        hash,
        before
      );
    });
    // Another account's erasure, by an address that hashes the same.
    await store.eraseEntries(now, hash);
    expect({
      before: await store.matchedBefore(hash, before),
      now: await store.matchedBefore(hash, now),
    }).toStrictEqual({ before: false, now: false });
  });

  it("warns that a person wasn't on the list, though the erasure that found nobody waited on the voice's lines first", async () => {
    await holdAlarm();
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "admin");
    await sayForAdmin(person.session, `Hello ${uniqueLetters()}, I'm Stephen.`);
    await admin.api.members.remove(person.userId);
    const deleting = env.FILES.delete.bind(env.FILES);
    const down = vi
      .spyOn(env.FILES, "delete")
      .mockImplementation(async (keys) => {
        const each = Array.isArray(keys) ? keys : [keys];
        if (each.some((key) => key.startsWith("spoken-lines/"))) {
          throw new Error("The cache can't be reached.");
        }
        await deleting(keys);
      });
    const warned: string[] = [];
    const warning = vi.spyOn(console, "warn").mockImplementation((...args) => {
      warned.push(JSON.stringify(args));
    });
    try {
      try {
        await admin.api.members.erase(
          person.userId,
          String(person.person.name)
        );
      } finally {
        down.mockRestore();
      }
      // The store's alarm takes the line out; the clock finishes the area.
      await runHeldAlarm();
      await runMinuteTasks();
    } finally {
      warning.mockRestore();
    }
    const done = await admin.api.members.erasure(person.userId);
    expect({
      done: areaOf(done, "interview"),
      unmatched: warned.filter(
        (line) =>
          line.includes("member.erasure_interview_unmatched") &&
          line.includes(person.userId)
      ).length,
    }).toStrictEqual({ done: "complete", unmatched: 1 });
  });

  it("deletes their interview, found on the list by the address that was theirs, closes their link, and leaves their entry and everyone else's", async () => {
    // A referral is due as soon as it is made: the store's own alarm, armed
    // half a second on by the list and the erasure, would draw the ones
    // below and drop them, as neither names work to put right. The test
    // reads them before any drawing (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const { theirs, others, roster } = await onTheList(
      String(person.person.email)
    );
    const before = await sessionWith(String(person.person.email));
    await queue(theirs);
    await queue(others);
    // A referral each, still to be drawn: who does what put right from what
    // they agreed to. A referral row names only the person who made it, and
    // when.
    for (const id of [theirs, others]) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      await onList(
        "INSERT INTO referrals (person, at) VALUES (?, ?)",
        id,
        new Date().toISOString()
      );
    }

    await admin.api.members.erase(person.userId, String(person.person.name));

    expect({
      before,
      // Their old link opens nothing any more, so nothing new is saved.
      after: await sessionWith(String(person.person.email)),
      other: await sessionWith(roster.people[1]?.email ?? ""),
      theirEntry: await listedCount(theirs),
      otherEntry: await listedCount(others),
      theirMail: await queuedFor(theirs),
      otherMail: await queuedFor(others),
      theirReferral: await referralsBy(theirs),
      otherReferral: await referralsBy(others),
    }).toStrictEqual({
      before: "open",
      after: "interview.not_found",
      other: "open",
      // Their entry is the company's: it stays, for an admin to remove.
      theirEntry: 1,
      otherEntry: 1,
      theirMail: 0,
      otherMail: 1,
      theirReferral: 0,
      otherReferral: 1,
    });
  });

  it("holds the address, name and job that were theirs nowhere in the onboarding store: not on their entry, which stays in its team, a link or any mail, sent or not", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs, others } = await onTheList(email);
    for (const [id, title] of [
      [theirs, "Rota planner"],
      [others, "Buyer"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      await onList("UPDATE people SET title = ? WHERE id = ?", title, id);
    }
    const entryOf = async (id: string) =>
      await onList(
        "SELECT name, title, team, email FROM people WHERE id = ?",
        id
      );
    // Removed from the company, not erased: their entry is as it was.
    const [left] = await entryOf(theirs);
    // Mail sent to their address about nobody in particular, and someone
    // else's link that once went to it.
    await onList(
      "INSERT INTO mail_outbox (key, about, to_address, mail, state, next_at, queued_at, settled_at) VALUES (?, NULL, ?, '{}', 'sent', 0, ?, ?)",
      `note/${crypto.randomUUID()}`,
      email,
      new Date().toISOString(),
      new Date().toISOString()
    );
    await onList(
      "UPDATE links SET sent_to_email = ? WHERE person = ?",
      email.toLowerCase(),
      others
    );

    await admin.api.members.erase(person.userId, String(person.person.name));

    const holding = await runInDurableObject(
      onboardingStore(env),
      (_instance, state) => {
        const tables = state.storage.sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
          )
          .toArray()
          .map(({ name }) => name);
        const kept = [
          ...tables.map((name) => ({
            name,
            rows: state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray(),
          })),
          ...[...state.storage.kv.list()].map(([key, value]) => ({
            name: `kv:${key}`,
            rows: [value],
          })),
        ];
        return kept
          .filter(({ rows }) => {
            const held = JSON.stringify(rows).toLowerCase();
            return (
              held.includes(email.toLowerCase()) ||
              held.includes("rota planner")
            );
          })
          .map(({ name }) => name);
      }
    );
    const otherMail = await onList(
      "SELECT key FROM mail_outbox WHERE about = ?",
      others
    );
    // The admin saves the list as it stands now, their entry in it.
    const { roster } = await admin.api.onboarding.view();
    if (roster === null) {
      throw new Error("Expected the list");
    }
    await admin.api.onboarding.saveRoster(roster);
    const [entry] = await entryOf(theirs);
    const [other] = await entryOf(others);
    expect({
      left: { name: left?.name, title: left?.title },
      holding,
      entry: { ...entry, team: entry?.team === other?.team },
      other: { name: other?.name, title: other?.title },
      otherMail: otherMail.length > 0,
    }).toStrictEqual({
      left: { name: "Them", title: "Rota planner" },
      holding: [],
      // Their entry is the company's: it stays in its team, so the counts
      // stay right, without their address, name or job.
      entry: { name: "", title: "", team: true, email: "" },
      other: { name: "Someone else", title: "Buyer" },
      otherMail: true,
    });
  });

  it("leaves them out of what a colleague's interview is told of the team, by name, while counting them", async () => {
    const { admin, person } = await removedPerson();
    const { theirs, others } = await onTheList(String(person.person.email));
    const store = onboardingStore(env);
    await leadIs(theirs);

    await admin.api.members.erase(person.userId, String(person.person.name));

    // They led the team: their colleague's interview knows no lead.
    const led = await store.contextOf(others);
    // The colleague leads it: a team of two, nobody else in it by name.
    await leadIs(others);
    const leading = await store.contextOf(others);
    expect({
      lead: led?.lead,
      leadTerms: led?.terms.includes(""),
      team: leading?.known.includes("a team of 2"),
      named: leading?.known.includes("by name and job"),
      terms: leading?.terms.includes(""),
    }).toStrictEqual({
      lead: null,
      leadTerms: false,
      team: true,
      named: false,
      terms: false,
    });
  });

  it("takes every address of theirs off an entry their account's link found, though the list had others for them, and the mail sent to each", async () => {
    const { admin, person } = await removedPerson();
    // The directory's address for them, not the one they signed in with:
    // they opened their link under it, then the list's was corrected.
    const opened = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    const corrected = `fixed-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    const { theirs } = await onTheList(opened);
    await onboardingStore(env).openInterview({
      account: person.userId,
      address: opened,
    });
    await onList("UPDATE people SET email = ? WHERE id = ?", corrected, theirs);
    // Mail to each, about nobody in particular.
    for (const to of [opened, corrected]) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await onList(
        "INSERT INTO mail_outbox (key, about, to_address, mail, state, next_at, queued_at, settled_at) VALUES (?, NULL, ?, '{}', 'sent', 0, ?, ?)",
        `note/${crypto.randomUUID()}`,
        to,
        new Date(Date.now() - 60_000).toISOString(),
        new Date(Date.now() - 60_000).toISOString()
      );
    }

    await admin.api.members.erase(person.userId, String(person.person.name));

    const entry = await onList("SELECT email FROM people WHERE id = ?", theirs);
    const mailTo = async (to: string) => {
      const rows = await onList(
        "SELECT key FROM mail_outbox WHERE lower(to_address) = ?",
        to
      );
      return rows.length;
    };
    expect({
      entry,
      opened: await mailTo(opened),
      corrected: await mailTo(corrected),
    }).toStrictEqual({ entry: [{ email: "" }], opened: 0, corrected: 0 });
  });

  it("closes the link of an entry erased before any went out: it opens for nobody, staff read no link of theirs and can't start, delete or remind one, and no link, reminder or mail goes to it", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs, others, roster } = await onTheList(
      `away-${crypto.randomUUID().slice(0, 8)}@acme.test`
    );
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    // On the list with the address that was theirs, no link out yet.
    const withThem = (away: boolean) => ({
      ...roster,
      people: roster.people.map((one) =>
        one.id === theirs ? { ...one, email, away } : one
      ),
    });
    await onList("DELETE FROM links WHERE person = ?", theirs);
    await store.saveRoster(withThem(true), by);

    await admin.api.members.erase(person.userId, String(person.person.name));
    // Back from away, and everything due run again, a week on.
    await store.saveRoster(withThem(false), by);
    const released = await store.releaseDue();
    const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const reminded = await store.remindDue(later);
    const again = await store.sendAgain(theirs, by);
    // What staff can do with a link, tried on the one closed for them.
    const tried = {
      newStart: await store.newStart(theirs, by),
      deleted: await store.deleteOnRequest(theirs, by),
      remindedByHand: await store.remind([theirs], by),
      taken: await store.linksTaken([theirs], by),
    };
    const listed = await admin.api.onboarding.links();
    const mail = await onList(
      "SELECT key FROM mail_outbox WHERE about = ?",
      theirs
    );
    const facts = await store.adminFacts();
    const shown = new Set(facts.links.map(({ person: one }) => one));
    const sent = await store.sentLinks();
    const sentTo = new Set(sent.map(({ person: one }) => one));
    expect({
      released: released.includes(theirs),
      reminded: reminded.includes(theirs),
      again,
      tried,
      path: pathOf(listed, theirs),
      link: await store.linkOf(theirs),
      mail,
      shown: { theirs: shown.has(theirs), others: shown.has(others) },
      sent: sentTo.has(theirs),
      // Someone else's link still is one: reminded on time, taken, and
      // started anew.
      other: {
        reminded: reminded.includes(others),
        taken: await store.linksTaken([others], by),
        newStart: await store.newStart(others, by),
      },
    }).toStrictEqual({
      released: false,
      reminded: false,
      again: "none_failed",
      tried: { newStart: false, deleted: false, remindedByHand: [], taken: 0 },
      path: null,
      link: null,
      mail: [],
      shown: { theirs: false, others: true },
      sent: false,
      other: { reminded: true, taken: 1, newStart: true },
    });
  });

  it("misses no address that came onto the list while the erasure hashed what the store holds", async () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { person } = await removedPerson();
    const email = String(person.person.email);
    const { roster } = await onTheList(
      `before-${crypto.randomUUID().slice(0, 8)}@acme.test`
    );
    const hash = await emailHashOf(env, email);
    const newcomer = `person-${crypto.randomUUID().slice(0, 8)}`;
    const team = roster.teams[0]?.id ?? "";
    const saved = await runInDurableObject(
      onboardingStore(env),
      async (store: Onboarding) => {
        // The erasure's first hash waits until the save below is done.
        const { promise: done, resolve } = Promise.withResolvers<boolean>();
        const sign = crypto.subtle.sign.bind(crypto.subtle);
        let held = false;
        vi.spyOn(crypto.subtle, "sign").mockImplementation(
          async (...args: Parameters<SubtleCrypto["sign"]>) => {
            if (!held) {
              held = true;
              await done;
            }
            return await sign(...args);
          }
        );
        const erasing = store.eraseEntries(person.userId, hash);
        await store.saveRoster(
          {
            ...roster,
            people: [
              ...roster.people,
              {
                id: newcomer,
                name: "New",
                team,
                email,
                title: "",
                away: false,
              },
            ],
          },
          { type: "system" }
        );
        resolve(true);
        return await erasing;
      }
    );

    const entry = await onList(
      "SELECT email FROM people WHERE id = ?",
      newcomer
    );
    expect({ saved, entry }).toStrictEqual({
      saved: 1,
      entry: [{ email: "" }],
    });
  });

  it("gives the model nothing of their entries once their erasure took the address off, whether a link had gone out to them or not", async () => {
    // The test draws the referral itself, inside its faked provider (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam([
      "lea",
      "max",
      "mia",
      "mo",
      "noor",
      "pim",
    ]);
    await mapped(ids);
    // Noor and Pim were them: Noor's link went out, Pim's never did.
    const email = String(person.person.email);
    for (const id of [ids.noor, ids.pim]) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      await onList("UPDATE people SET email = ? WHERE id = ?", email, id);
    }
    await onList(
      "INSERT OR IGNORE INTO links (person, sent_at) VALUES (?, ?)",
      ids.noor,
      new Date(Date.now() - 60_000).toISOString()
    );
    await onList("DELETE FROM links WHERE person = ?", ids.pim);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    if (rota === undefined) {
      throw new Error("Expected the team's map");
    }
    await agree(ids.max, [
      fact("x1", "who", "Mia handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);

    const { requests } = await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.mia }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );

    const asked = JSON.stringify(requests);
    expect({
      mia: asked.includes(ids.mia),
      noor: asked.includes(ids.noor),
      pim: asked.includes(ids.pim),
    }).toStrictEqual({ mia: true, noor: false, pim: false });
  });

  it("gives the model nothing of their entry while their erasure is recorded but not yet applied to the list", async () => {
    // The test draws the referral itself, inside its faked provider (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam(["lea", "max", "mia", "mo", "noor"]);
    await mapped(ids);
    const email = String(person.person.email);
    await onList("UPDATE people SET email = ? WHERE id = ?", email, ids.noor);
    // Their erasure recorded, its step for the list still to run.
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(
        person.userId,
        String(person.person.name),
        await emailHashOf(env, email),
        emailKeyVersion,
        admin.userId,
        now
      ),
      env.DB.prepare(
        "INSERT INTO person_erasure_areas (user_id, area, state, attempts, updated_at) VALUES (?, 'interview', 'pending', 0, ?)"
      ).bind(person.userId, now),
    ]);
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    if (rota === undefined) {
      throw new Error("Expected the team's map");
    }
    await agree(ids.max, [
      fact("x1", "who", "Mia handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);

    const { requests } = await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.mia }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );

    const asked = JSON.stringify(requests);
    const [entry] = await onList(
      "SELECT email FROM people WHERE id = ?",
      ids.noor
    );
    expect({
      mia: asked.includes(ids.mia),
      noor: asked.includes(ids.noor),
      // Still on the list with it: the store wasn't told yet.
      listed: entry?.email,
    }).toStrictEqual({ mia: true, noor: false, listed: email });
  });

  it("keeps their entry without the address, whatever address a page opened before the erasure saves it with, released or not", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs, roster } = await onTheList(email);
    await admin.api.members.erase(person.userId, String(person.person.name));
    await admin.api.members.releaseAddress(email);

    // The page still shows the list as it was before the erasure.
    await onboardingStore(env).saveRoster(roster, { type: "system" });

    await expect(listedAs(theirs)).resolves.toBe("");
  });

  it("saves the address that was theirs blank on a new entry from an old staff file, and closes that entry, until an admin releases it", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs, roster } = await onTheList(email);
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    await admin.api.members.erase(person.userId, String(person.person.name));
    // Their entry taken off, then the old file uploaded again.
    const without = {
      ...roster,
      people: roster.people.filter(({ id }) => id !== theirs),
    };
    await store.saveRoster(without, by);
    const again = newEntry(roster, email, "Them");
    await store.saveRoster(
      { ...without, people: [...without.people, again] },
      by
    );
    const blank = await listedAs(again.id);
    const link = await store.linkOf(again.id);
    await admin.api.members.releaseAddress(email);
    const later = newEntry(roster, email);
    await store.saveRoster(
      { ...without, people: [...without.people, later] },
      by
    );

    expect({ blank, link, later: await listedAs(later.id) }).toStrictEqual({
      blank: "",
      link: null,
      later: email,
    });
  });

  it("keeps every address of theirs off the list: one only their account's link found comes back on no new entry until an admin releases it, by a recorded release", async () => {
    const { admin, listed, roster, without } = await erasedUnderAnother();
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const again = newEntry(roster, listed, "Them");
    await store.saveRoster(
      { ...without, people: [...without.people, again] },
      by
    );
    const blank = await listedAs(again.id);
    let released: unknown;
    const audited = await auditedDuring(async () => {
      released = await admin.api.members.releaseAddress(listed);
    });
    const later = newEntry(roster, listed);
    await store.saveRoster(
      { ...without, people: [...without.people, later] },
      by
    );

    expect({
      blank,
      released,
      recorded: audited
        .filter(({ action }) => action === "onboarding.address.released")
        .map(({ actor }) => actor),
      later: await listedAs(later.id),
    }).toStrictEqual({
      blank: "",
      released: { released: true },
      recorded: [{ type: "person", userId: admin.userId }],
      later: listed,
    });
  });

  it("refuses to release an address only the staff list keeps out while their erasure's step for the list failed after keeping it out, and waits for the clock", async () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    await onTheList(listed);
    await onboardingStore(env).openInterview({
      account: person.userId,
      address: listed,
    });
    // The store kept their addresses out, then the step failed after it
    // (the Brain out of reach, say): the store's part, then the area's
    // failure.
    await onboardingStore(env).eraseEntries(
      person.userId,
      await emailHashOf(env, String(person.person.email))
    );
    vi.spyOn(Onboarding.prototype, "eraseEntries").mockImplementationOnce(
      () => {
        throw new Error("The Brain is out of reach");
      }
    );
    await admin.api.members.erase(person.userId, String(person.person.name));

    const refused = await outcome(admin.api.members.releaseAddress(listed));
    await runMinuteTasks();
    const released = await admin.api.members.releaseAddress(listed);

    expect({ refused, released }).toStrictEqual({
      refused: "member.release_erasing",
      released: { released: true },
    });
  });

  it("releases nothing an erasure keeps out only after the release looked, and asking again waits for that erasure", async () => {
    const { admin, person } = await removedPerson();
    const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    const { roster } = await onTheList(listed);
    const store = onboardingStore(env);
    await store.openInterview({
      account: person.userId,
      address: listed,
    });
    // Their erasure recorded, its step for the list still to run: nothing
    // keeps the directory's address out yet.
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(
        person.userId,
        String(person.person.name),
        await emailHashOf(env, String(person.person.email)),
        emailKeyVersion,
        admin.userId,
        now
      ),
      env.DB.prepare(
        "INSERT INTO person_erasure_areas (user_id, area, state, attempts, updated_at) VALUES (?, 'interview', 'pending', 0, ?)"
      ).bind(person.userId, now),
    ]);
    // The step's store part lands after the release asked the store whom
    // the address is kept out for: before the release reads core's
    // database again, should it; else just after it answered.
    const keepOut = async () =>
      await store.eraseEntries(
        person.userId,
        await emailHashOf(env, String(person.person.email))
      );
    const { coreEnv, landed } = landingAt(
      /from "person_erasure_areas"/iu,
      "before",
      keepOut
    );
    const { core } = await openRpc(admin.session, { coreEnv });
    using api = core.authenticate();

    const first = await api.members.releaseAddress(listed);
    if (!landed()) {
      await keepOut();
    }
    const again = await outcome(admin.api.members.releaseAddress(listed));
    const back = newEntry(roster, listed);
    await store.saveRoster(
      { ...roster, people: [...roster.people, back] },
      { type: "system" }
    );

    expect({
      first,
      again,
      kept: await listedAs(back.id),
    }).toStrictEqual({
      first: { released: false },
      again: "member.release_erasing",
      kept: "",
    });
  });

  it("lets no admin demoted as they release an address only the staff list keeps out release it", async () => {
    const { admin, listed, roster, without } = await erasedUnderAnother();
    // Demoted just after core looked the address up, before the store's turn.
    const { coreEnv, landed } = landingAt(
      /select "user_id" from "person_erasures"/iu,
      "after",
      async () =>
        await env.DB.prepare(
          "UPDATE members SET role = 'user' WHERE user_id = ?"
        )
          .bind(admin.userId)
          .run()
    );
    const { core } = await openRpc(admin.session, { coreEnv });
    using api = core.authenticate();

    const answered = await outcome(api.members.releaseAddress(listed));
    const again = newEntry(roster, listed);
    await onboardingStore(env).saveRoster(
      { ...without, people: [...without.people, again] },
      { type: "system" }
    );

    expect({
      landed: landed(),
      answered,
      kept: await listedAs(again.id),
    }).toStrictEqual({ landed: true, answered: "role.forbidden", kept: "" });
  });

  it("finishes a release whose store call failed when the admin asks again", async () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { roster } = await onTheList(email);
    const store = onboardingStore(env);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const again = newEntry(roster, email);
    const withAgain = { ...roster, people: [...roster.people, again] };
    // The store's side of the release fails once, after core's own.
    const storeCalls = vi
      .spyOn(Onboarding.prototype, "releaseAddress")
      .mockImplementationOnce(() => {
        throw new Error("The store is out of reach");
      });

    const first = await outcome(admin.api.members.releaseAddress(email));
    await store.saveRoster(withAgain, { type: "system" });
    const between = await listedAs(again.id);
    const second = await admin.api.members.releaseAddress(email);
    const later = newEntry(roster, email);
    await store.saveRoster(
      { ...roster, people: [...roster.people, later] },
      { type: "system" }
    );

    expect({
      failed: first !== "ok",
      storeCalls: storeCalls.mock.calls.length,
      between,
      second,
      later: await listedAs(later.id),
    }).toStrictEqual({
      failed: true,
      storeCalls: 2,
      // Kept out on the list while the release is unfinished.
      between: "",
      second: { released: true },
      later: email,
    });
  });

  it("refuses to release their address while their erasure's step for the list is still to run, and the step runs first", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs } = await onTheList(email);
    // Their erasure recorded, its step for the list not yet run.
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(
        person.userId,
        String(person.person.name),
        await emailHashOf(env, email),
        emailKeyVersion,
        admin.userId,
        now
      ),
      env.DB.prepare(
        "INSERT INTO person_erasure_areas (user_id, area, state, attempts, updated_at) VALUES (?, 'interview', 'pending', 0, ?)"
      ).bind(person.userId, now),
    ]);

    const refused = await outcome(admin.api.members.releaseAddress(email));
    const before = await listedAs(theirs);
    await runMinuteTasks();
    const released = await admin.api.members.releaseAddress(email);

    expect({
      refused,
      before,
      released,
      after: await listedAs(theirs),
    }).toStrictEqual({
      refused: "member.release_erasing",
      before: email.toUpperCase(),
      released: { released: true },
      after: "",
    });
  });

  it("refuses to release their address while their erasure's step for the list failed and waits for the clock, and the step runs first", async () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { theirs } = await onTheList(email);
    vi.spyOn(Onboarding.prototype, "eraseEntries").mockImplementationOnce(
      () => {
        throw new Error("The store is out of reach");
      }
    );
    await admin.api.members.erase(person.userId, String(person.person.name));

    const refused = await outcome(admin.api.members.releaseAddress(email));
    const before = await listedAs(theirs);
    await runMinuteTasks();
    const released = await admin.api.members.releaseAddress(email);

    expect({
      refused,
      before,
      released,
      after: await listedAs(theirs),
    }).toStrictEqual({
      refused: "member.release_erasing",
      before: email.toUpperCase(),
      released: { released: true },
      after: "",
    });
  });

  it("lets an attempt of their erasure that finishes after the address was released write nothing by it", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { roster } = await onTheList(email);
    const store = onboardingStore(env);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const hash = await emailHashOf(env, email);
    await admin.api.members.releaseAddress(email);
    // The address given to someone new, their link out.
    const newcomer = newEntry(roster, email);
    await store.saveRoster(
      { ...roster, people: [...roster.people, newcomer] },
      { type: "system" }
    );
    await store.releaseDue();
    const path = await store.linkOf(newcomer.id);

    // The clock's attempt of the same erasure, which read the hash before
    // the release, lands now.
    await store.eraseEntries(person.userId, hash);
    const later = newEntry(roster, email);
    await store.saveRoster(
      { ...roster, people: [...roster.people, newcomer, later] },
      { type: "system" }
    );

    expect({
      newcomer: await listedAs(newcomer.id),
      link: (await store.linkOf(newcomer.id)) === path && path !== null,
      later: await listedAs(later.id),
    }).toStrictEqual({ newcomer: email, link: true, later: email });
  });

  it("keeps a released address out again when the person it went to is erased in turn", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { roster } = await onTheList(email);
    const store = onboardingStore(env);
    await admin.api.members.erase(person.userId, String(person.person.name));
    await admin.api.members.releaseAddress(email);
    // The address goes to someone new, on the list and as a member.
    const newcomer = newEntry(roster, email);
    await store.saveRoster(
      { ...roster, people: [...roster.people, newcomer] },
      { type: "system" }
    );
    const next = await signedInApi(idp, "user");
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?")
      .bind(email, next.userId)
      .run();
    await admin.api.members.remove(next.userId);

    await admin.api.members.erase(next.userId, String(next.person.name));
    const later = newEntry(roster, email);
    await store.saveRoster(
      { ...roster, people: [...roster.people, newcomer, later] },
      { type: "system" }
    );

    expect({
      newcomer: await listedAs(newcomer.id),
      later: await listedAs(later.id),
    }).toStrictEqual({ newcomer: "", later: "" });
  });

  it("gives the model nothing of a new entry an old staff file brings back with their address", async () => {
    // The test draws the referral itself, inside its faked provider (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam(["lea", "max", "mia", "mo", "noor"]);
    await mapped(ids);
    const email = String(person.person.email);
    await onList("UPDATE people SET email = ? WHERE id = ?", email, ids.noor);
    await admin.api.members.erase(person.userId, String(person.person.name));
    // Noor's entry taken off, then the old file brings them back.
    const { roster } = await store.view();
    if (roster === null) {
      throw new Error("Expected the list");
    }
    const back = newEntry(roster, email, "Noor");
    back.team = ids.team;
    await store.saveRoster(
      {
        ...roster,
        people: [...roster.people.filter(({ id }) => id !== ids.noor), back],
      },
      { type: "system" }
    );
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    if (rota === undefined) {
      throw new Error("Expected the team's map");
    }
    await agree(ids.max, [
      fact("x1", "who", "Mia handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);

    const { requests } = await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.mia }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );

    const asked = JSON.stringify(requests);
    expect({
      mia: asked.includes(ids.mia),
      back: asked.includes(back.id),
    }).toStrictEqual({ mia: true, back: false });
  });

  it.each(["still to run", "failed"] as const)(
    "gives the model nothing of their entry under another address of theirs while their erasure's step for the list is %s",
    async (step) => {
      // The test draws the referral itself, inside its faked provider (aloneInTheStore).
      await aloneInTheStore();
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      const { admin, person } = await removedPerson();
      const store = onboardingStore(env);
      const ids = await onboardingTeam(["lea", "max", "mia", "mo", "noor"]);
      await mapped(ids);
      // The list has Noor under the directory's address; her link
      // belongs to the account she signed in with.
      const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
      await onList(
        "UPDATE people SET email = ? WHERE id = ?",
        listed,
        ids.noor
      );
      await onList(
        "UPDATE links SET user_id = ? WHERE person = ?",
        person.userId,
        ids.noor
      );
      if (step === "failed") {
        vi.spyOn(Onboarding.prototype, "eraseEntries").mockImplementationOnce(
          () => {
            throw new Error("The store is out of reach");
          }
        );
        await admin.api.members.erase(
          person.userId,
          String(person.person.name)
        );
      } else {
        const now = Date.now();
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)"
          ).bind(
            person.userId,
            String(person.person.name),
            await emailHashOf(env, String(person.person.email)),
            emailKeyVersion,
            admin.userId,
            now
          ),
          env.DB.prepare(
            "INSERT INTO person_erasure_areas (user_id, area, state, attempts, updated_at) VALUES (?, 'interview', 'pending', 0, ?)"
          ).bind(person.userId, now),
        ]);
      }
      const works = await store.teamWorks(ids.team);
      const rota = works.find(({ name }) => name === "planning the rota");
      if (rota === undefined) {
        throw new Error("Expected the team's map");
      }
      await agree(ids.max, [
        fact("x1", "who", "Mia handles the new tickets, not Max."),
        fact("x2", "work", "Max plans the rota with Lea."),
      ]);

      const { requests } = await answering(
        [
          {
            text: JSON.stringify({ does: rota.id, person: ids.mia }),
            inputTokens: 100,
            outputTokens: 20,
          },
        ],
        async () => await store.drawNext()
      );

      const asked = JSON.stringify(requests);
      expect({
        mia: asked.includes(ids.mia),
        noor: asked.includes(ids.noor),
        // Still on the list with it: the step didn't run.
        listed: await listedAs(ids.noor),
      }).toStrictEqual({ mia: true, noor: false, listed });
    }
  );

  it("leaves a colleague's interview when an old staff file gives their entry the erased address: it only loses the address", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const { roster, others } = await onTheList(email);
    const store = onboardingStore(env);
    const colleague = await signedInApi(idp, "user");
    await store.openInterview({
      account: colleague.userId,
      address: String(roster.people[1]?.email),
    });
    await admin.api.members.erase(person.userId, String(person.person.name));

    // Their entry corrected to the erased address by an old file.
    await store.saveRoster(
      {
        ...roster,
        people: roster.people.map((each) =>
          each.id === others ? { ...each, email } : each
        ),
      },
      { type: "system" }
    );

    const [link] = await onList(
      "SELECT user_id, erased_at FROM links WHERE person = ?",
      others
    );
    expect({ listed: await listedAs(others), link }).toStrictEqual({
      listed: "",
      link: { user_id: colleague.userId, erased_at: null },
    });
  });

  it("keeps out the address only their link knew when their entry left the list before the erasure, and takes the mail sent to it", async () => {
    const { admin, person, listed, roster, without } =
      await leftBeforeErasure();
    const store = onboardingStore(env);
    await admin.api.members.erase(person.userId, String(person.person.name));
    // An old staff file brings them back.
    const again = newEntry(roster, listed, "Them");
    await store.saveRoster(
      { ...without, people: [...without.people, again] },
      { type: "system" }
    );
    const mail = await onList(
      "SELECT key FROM mail_outbox WHERE lower(to_address) = ?",
      listed
    );
    // Moved into the addresses kept out, and gone from where they waited.
    const waiting = await onList(
      "SELECT hash FROM left_addresses WHERE user_id = ?",
      person.userId
    );

    expect({
      kept: await listedAs(again.id),
      link: await store.linkOf(again.id),
      mail,
      waiting,
    }).toStrictEqual({ kept: "", link: null, mail: [], waiting: [] });
  });

  it("keeps out an address of an entry that left the list for the account its link moved to", async () => {
    const before = `account-${crypto.randomUUID().slice(0, 8)}`;
    const { admin, person, listed, roster, without } =
      await leftBeforeErasure(before);
    const store = onboardingStore(env);
    // Their sign-in turned out to be the directory's member.
    await store.accountMoved(before, person.userId);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const again = newEntry(roster, listed, "Them");
    await store.saveRoster(
      { ...without, people: [...without.people, again] },
      { type: "system" }
    );

    await expect(listedAs(again.id)).resolves.toBe("");
  });

  it("keeps the addresses of an entry that left the list whose address changed while the save hashed what the store holds", async () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    const changed = `new-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    const { theirs, roster } = await onTheList(listed);
    await onboardingStore(env).openInterview({
      account: person.userId,
      address: listed,
    });
    const without = {
      ...roster,
      people: roster.people.filter(({ id }) => id !== theirs),
    };
    const left = await runInDurableObject(
      onboardingStore(env),
      async (store: Onboarding) => {
        // The save taking them off hashes first; another save changes
        // their entry's address meanwhile.
        const { promise: done, resolve } = Promise.withResolvers<boolean>();
        const sign = crypto.subtle.sign.bind(crypto.subtle);
        let held = false;
        vi.spyOn(crypto.subtle, "sign").mockImplementation(
          async (...args: Parameters<SubtleCrypto["sign"]>) => {
            if (!held) {
              held = true;
              await done;
            }
            return await sign(...args);
          }
        );
        const leaving = store
          .saveRoster(without, { type: "system" })
          .then(() => "saved")
          .catch(String);
        await store.saveRoster(
          {
            ...roster,
            people: roster.people.map((one) =>
              one.id === theirs ? { ...one, email: changed } : one
            ),
          },
          { type: "system" }
        );
        resolve(true);
        return await leaving;
      }
    );
    await admin.api.members.erase(person.userId, String(person.person.name));
    const again = newEntry(roster, changed, "Them");
    await onboardingStore(env).saveRoster(
      { ...without, people: [...without.people, again] },
      { type: "system" }
    );

    expect({ left, kept: await listedAs(again.id) }).toStrictEqual({
      left: "saved",
      kept: "",
    });
  });

  it("lets an address of an entry that left the list be released, and an attempt of the erasure finishing after it writes nothing by it", async () => {
    const { admin, person, listed, roster, without } =
      await leftBeforeErasure();
    const store = onboardingStore(env);
    await admin.api.members.erase(person.userId, String(person.person.name));
    const released = await admin.api.members.releaseAddress(listed);
    // The clock's attempt of the same erasure lands after the release.
    await store.eraseEntries(
      person.userId,
      await emailHashOf(env, String(person.person.email))
    );
    const later = newEntry(roster, listed);
    await store.saveRoster(
      { ...without, people: [...without.people, later] },
      { type: "system" }
    );

    expect({ released, later: await listedAs(later.id) }).toStrictEqual({
      released: { released: true },
      later: listed,
    });
  });

  it("gives the model nothing of a new entry an old staff file brings back with an address only their link knew, after their entry had left", async () => {
    // The test draws the referral itself, inside its faked provider (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam(["lea", "max", "mia", "mo", "noor"]);
    await mapped(ids);
    // Noor under the directory's address, her link opened by her account.
    const listed = `dir-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    await onList("UPDATE people SET email = ? WHERE id = ?", listed, ids.noor);
    await onList(
      "INSERT OR IGNORE INTO links (person, sent_at) VALUES (?, ?)",
      ids.noor,
      new Date().toISOString()
    );
    await onList(
      "UPDATE links SET user_id = ? WHERE person = ?",
      person.userId,
      ids.noor
    );
    const { roster } = await store.view();
    if (roster === null) {
      throw new Error("Expected the list");
    }
    const without = {
      ...roster,
      people: roster.people.filter(({ id }) => id !== ids.noor),
    };
    // Taken off, erased, then brought back by an old file.
    await store.saveRoster(without, { type: "system" });
    await admin.api.members.erase(person.userId, String(person.person.name));
    const back = { ...newEntry(roster, listed, "Noor"), team: ids.team };
    await store.saveRoster(
      { ...without, people: [...without.people, back] },
      { type: "system" }
    );
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    if (rota === undefined) {
      throw new Error("Expected the team's map");
    }
    await agree(ids.max, [
      fact("x1", "who", "Mia handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);

    const { requests } = await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.mia }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );

    const asked = JSON.stringify(requests);
    expect({
      mia: asked.includes(ids.mia),
      back: asked.includes(back.id),
    }).toStrictEqual({ mia: true, back: false });
  });

  it("lists no link of theirs once they are erased, as the admin lists the links or saves the list again", async () => {
    const { admin, person } = await removedPerson();
    const { theirs, others, roster } = await onTheList(
      String(person.person.email)
    );

    await admin.api.members.erase(person.userId, String(person.person.name));
    const listed = await admin.api.onboarding.links();
    await admin.api.onboarding.saveRoster(roster);
    const again = await admin.api.onboarding.links();

    const theirsIn = (rows: readonly { person: string }[]) =>
      rows.some((row) => row.person === theirs);
    expect({
      listed: theirsIn(listed),
      again: theirsIn(again),
      other: typeof pathOf(again, others),
      link: await sessionWith(String(person.person.email)),
    }).toStrictEqual({
      // Not on the admin's links at all: theirs is closed for good.
      listed: false,
      again: false,
      other: "string",
      link: "interview.not_found",
    });
  });

  it("refuses a save to their interview while its deletion is still cleaning up, and keeps nothing of one", async () => {
    const { person } = await removedPerson();
    const { theirs } = await onTheList(String(person.person.email));
    const address = String(person.person.email);
    await sessionWith(address);
    // A record the Brain was given from their interview: deleting the
    // interview takes it out of the Brain after, as the voice's lines.
    await onList(
      "INSERT INTO brain_sent (record, type, team, person) VALUES (?, 'statement', 'ops', ?)",
      `record-${crypto.randomUUID()}`,
      theirs
    );
    const keyMark = await accountFor(address);

    // Their page keeps saving for as long as core erases their interview
    // (`eraseEntries`, as person-erasure.ts asks it), the cleanup
    // after the delete included, between every step that waits.
    const saves = await runInDurableObject(
      onboardingStore(env),
      async (store: Onboarding) => {
        const erasure = { running: true };
        const erased = store.eraseEntries(keyMark, null).finally(() => {
          erasure.running = false;
        });
        const answers: string[] = [];
        // Between each of the erasure's steps, never past a bounded count:
        // saves alone, yielding only to it, can't hold up the I/O it waits on.
        for (
          let save = 0;
          erasure.running && save < savesWhileErasing;
          save += 1
        ) {
          // The page reads its version anew, then saves on it.
          const read = store.openInterview({
            account: keyMark,
            address,
          });
          const version = read.ok ? read.value.version : 0;
          // oxlint-disable-next-line no-await-in-loop -- one save after another
          const answer = await store.saveInterview(
            keyMark,
            version,
            interviewProgressSchema.parse(progress)
          );
          answers.push(answer.ok ? "saved" : answer.code);
        }
        await erased;
        return answers;
      }
    );

    const kept = await onList(
      "SELECT person FROM interviews WHERE person = ?",
      theirs
    );
    expect({
      kept: kept.length,
      // Once refused for the erasure, every one after: a save before its
      // transaction (refused here as they never agreed) is taken with it.
      saves: [...new Set(saves.slice(saves.indexOf("interview.not_found")))],
      link: await sessionWith(String(person.person.email)),
    }).toStrictEqual({
      kept: 0,
      saves: ["interview.not_found"],
      link: "interview.not_found",
    });
  });

  it("never names them in a referral someone else makes after their erasure, though their entry stays", async () => {
    // The test draws the referral itself, inside its faked provider: the
    // store's own alarm, armed half a second on by Max's agreement, would
    // otherwise draw it first outside it, fail, and put it off a minute
    // (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam([
      "lea",
      "max",
      "mia",
      "mo",
      "noor",
      "pim",
    ]);
    await mapped(ids);
    // Noor and Pim were them: the list has them twice, by the address that
    // was theirs, spelled two ways, as an address may be.
    const email = String(person.person.email);
    await onList(
      "UPDATE people SET email = ? WHERE id = ?",
      email.toUpperCase(),
      ids.noor
    );
    await onList(
      "UPDATE people SET email = ? WHERE id = ?",
      ` ${email.toLowerCase()} `,
      ids.pim
    );
    await admin.api.members.erase(person.userId, String(person.person.name));
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    if (rota === undefined) {
      throw new Error("Expected the team's map");
    }

    // Max says the tickets are Noor's, and the model names Noor for them.
    await agree(ids.max, [
      fact("x1", "who", "Noor handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);
    await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.noor }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );

    const after = await store.teamWorks(ids.team);
    const entries = await onboardingLog("interview.referred", store);
    expect({
      // Max is moved onto the work they do, as any referral moves them.
      maxOnRota: after
        .find(({ id }) => id === rota.id)
        ?.doers.includes(ids.max),
      // Who named whom: Max named nobody.
      // This team's referrals: the log holds earlier tests' too, whose people
      // the list no longer has.
      logged: entries
        .filter(({ about }) => about === ids.max)
        .map(({ about, named }) => [about, named]),
    }).toStrictEqual({
      maxOnRota: true,
      logged: [[ids.max, null]],
    });
  });

  it("records one deletion of their interview when both their account and the list's address find it", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    await onTheList(email);
    // Their link held by their account, the list still has their address.
    const opened = await sessionWith(email);
    const head = await logHead();
    await admin.api.members.erase(person.userId, String(person.person.name));
    const events = await eventsAfter(head);
    const deleted = events.filter(
      ({ action }) => action === "onboarding.interview.deleted"
    );
    expect({ opened, deleted: deleted.length }).toStrictEqual({
      opened: "open",
      deleted: 1,
    });
  });

  it("leaves the interview of whoever holds the link when the list's address was corrected to theirs after it opened", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    // The entry had someone else's address, who opened the link with it.
    const { theirs } = await onTheList(
      `holder-${crypto.randomUUID().slice(0, 8)}@acme.test`
    );
    const holder = `account-holder-${crypto.randomUUID().slice(0, 8)}`;
    const { roster } = await onboardingStore(env).view();
    const listed = roster?.people.find(({ id }) => id === theirs)?.email ?? "";
    const openAs = async () => {
      const answer = await onboardingStore(env).openInterview({
        account: holder,
        address: listed,
      });
      return answer.ok ? "open" : answer.code;
    };
    const before = await openAs();
    // Then the list's address is corrected to the erased person's.
    await onList("UPDATE people SET email = ? WHERE id = ?", email, theirs);
    await admin.api.members.erase(person.userId, String(person.person.name));
    expect({ before, after: await openAs() }).toStrictEqual({
      before: "open",
      after: "open",
    });
  });

  it("leaves nothing of a referral that named them before their erasure but the company's records of it", async () => {
    // The test draws the referral itself, inside its faked provider (aloneInTheStore).
    await aloneInTheStore();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { admin, person } = await removedPerson();
    const store = onboardingStore(env);
    const ids = await onboardingTeam(["lea", "max", "mia", "mo", "pim"]);
    await mapped(ids);
    // Pim is them: the list has them by the address that is theirs, and
    // their link is held by their account, as their sign-in opened it.
    await onList(
      "UPDATE people SET email = ? WHERE id = ?",
      String(person.person.email),
      ids.pim
    );
    await onList(
      "UPDATE links SET user_id = ? WHERE person = ?",
      person.userId,
      ids.pim
    );
    const works = await store.teamWorks(ids.team);
    const rota = works.find(({ name }) => name === "planning the rota");
    const tickets = works.find(({ name }) => name === "handling new tickets");
    if (rota === undefined || tickets === undefined) {
      throw new Error("Expected the team's map");
    }
    await agree(ids.max, [
      fact("x1", "who", "Pim handles the new tickets, not Max."),
      fact("x2", "work", "Max plans the rota with Lea."),
    ]);
    // Saved before Pim's erasure: it names Pim, and asks them about tickets.
    await answering(
      [
        {
          text: JSON.stringify({ does: rota.id, person: ids.pim }),
          inputTokens: 100,
          outputTokens: 20,
        },
      ],
      async () => await store.drawNext()
    );
    const askedOf = async (id: string) => {
      const [row] = await onList(
        "SELECT work FROM asked_about WHERE person = ?",
        id
      );
      return row?.work ?? null;
    };
    // As whoever holds Pim's interview: them.
    const pimAddress = String(person.person.email);
    const queuedToPim = async () => {
      const rows = await onList(
        "SELECT key FROM mail_outbox WHERE about = ? AND state = 'queued'",
        ids.pim
      );
      return rows.length;
    };
    const state = async () => {
      const entries = await onboardingLog("interview.referred", store);
      const after = await store.teamWorks(ids.team);
      return {
        pimAsked: await askedOf(ids.pim),
        pimLink: await sessionWith(pimAddress),
        pimMail: await queuedToPim(),
        maxAsked: await askedOf(ids.max),
        maxOnRota: after
          .find(({ id }) => id === rota.id)
          ?.doers.includes(ids.max),
        pimOnTickets: after
          .find(({ id }) => id === tickets.id)
          ?.doers.includes(ids.pim),
        logged: entries
          .filter(({ about }) => about === ids.max)
          .map(({ named }) => named),
      };
    };
    const before = await state();

    await admin.api.members.erase(person.userId, String(person.person.name));

    expect({ before, after: await state() }).toStrictEqual({
      before: {
        pimAsked: tickets.id,
        pimLink: "open",
        pimMail: before.pimMail,
        maxAsked: rota.id,
        maxOnRota: true,
        pimOnTickets: true,
        logged: [ids.pim],
      },
      after: {
        // What asked them goes with their interview, and so does their link
        // with any mail still to go to it.
        pimAsked: null,
        pimLink: "interview.not_found",
        pimMail: 0,
        // The referrer's own stays.
        maxAsked: rota.id,
        maxOnRota: true,
        // The company's (D5): who does what on the roster, as their entry
        // stays, and the onboarding's log of who named whom, by ID (D2).
        pimOnTickets: true,
        logged: [ids.pim],
      },
    });
  });

  it("saves nothing of a referral they made whose model call was under way as they were erased", async () => {
    await expect(referralWhileErased("max")).resolves.toStrictEqual({
      asked: 1,
      maxOnRota: false,
      logged: [],
    });
  });

  it("saves nothing of a referral naming them whose model call was under way as they were erased", async () => {
    await expect(referralWhileErased("pim")).resolves.toStrictEqual({
      asked: 1,
      maxOnRota: false,
      logged: [],
    });
  });

  it("saves nothing of a referral naming them, listed under another address of theirs, whose model call was under way as their erasure was recorded", async () => {
    await expect(referralWhileErased("pim", true)).resolves.toStrictEqual({
      asked: 1,
      maxOnRota: false,
      logged: [],
    });
  });

  it("records the interview as skipped, never done, when the address that was theirs can't find them any more", async () => {
    const { admin, person } = await removedPerson();
    const now = Date.now();
    // An erasure made under an older key: its hash finds nobody now.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, ?, ?, 0, ?, ?)"
      ).bind(
        person.userId,
        String(person.person.name),
        `old-${person.userId}`,
        admin.userId,
        now
      ),
      env.DB.prepare(
        "INSERT INTO person_erasure_areas (user_id, area, state, attempts, updated_at) VALUES (?, 'interview', 'pending', 0, ?)"
      ).bind(person.userId, now),
    ]);

    await runMinuteTasks();

    const erasure = await admin.api.members.erasure(person.userId);
    expect({
      areas: erasure.erasure?.areas,
      completed: typeof erasure.erasure?.completedAt,
    }).toStrictEqual({
      areas: [{ area: "interview", state: "skipped" }],
      completed: "string",
    });
  });

  it("closes a link sent to their entry as their erasure ran: its address can't be released before their entry is erased", async () => {
    const { admin, person } = await removedPerson();
    const { theirs } = await onTheList(String(person.person.email));
    // A link sent to the entry again as the erasure ran: after it was
    // asked for, to the address that was still theirs.
    await onList(
      "UPDATE links SET sent_at = ? WHERE person = ?",
      new Date(Date.now() + 60_000).toISOString(),
      theirs
    );

    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      interview: erased.areas.find(({ area }) => area === "interview")?.state,
      link: await sessionWith(String(person.person.email)),
    }).toStrictEqual({
      interview: "complete",
      link: "interview.not_found",
    });
  });

  it("takes out how they were reached: their chat accounts and links, conversations, offers, invitations to their old address, notifications, teams, and what they asked Stephen", async () => {
    const { admin, person } = await removedPerson();
    const { userId } = person;
    const email = String(person.person.email);
    const now = Date.now();
    // What came back, or was left, since they were removed.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO channel_accounts (id, platform, platform_user_id, user_id, name, linked_at, linked_how) VALUES (?, 'teams', ?, ?, 'Them on Teams', ?, 'sign_in_link')"
      ).bind(crypto.randomUUID(), `teams-${userId}`, userId, now),
      env.DB.prepare(
        "INSERT INTO channel_links (secret_hash, platform, platform_user_id, name, email_hash, created_at, expires_at, used_at, used_by) VALUES (?, 'teams', ?, 'Them on Teams', 'a-hash', ?, ?, ?, ?)"
      ).bind(
        `hash-${userId}`,
        `teams-${userId}`,
        now,
        now + 60_000,
        now,
        userId
      ),
      env.DB.prepare(
        "INSERT INTO channel_conversations (platform, thread_id, user_id, created_at, last_message_at) VALUES ('teams', ?, ?, ?, ?)"
      ).bind(`thread-${userId}`, userId, now, now),
      env.DB.prepare(
        "INSERT INTO chat_workflow_offers (id, user_id, workspace_id, chat_id, workflow_id, workflow_name, input, created_at, expires_at) VALUES (?, ?, 'workspace', 'chat', 'workflow', 'Follow-up', '{}', ?, ?)"
      ).bind(crypto.randomUUID(), userId, now, now + 60_000),
      env.DB.prepare(
        "INSERT INTO invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES (?, 'organization', ?, 'user', 'accepted', ?, ?, ?)"
      ).bind(
        crypto.randomUUID(),
        email.toUpperCase(),
        now + 60_000,
        now,
        admin.userId
      ),
      env.DB.prepare(
        "INSERT INTO notifications (id, person_id, type, created_at, updated_at) VALUES (?, ?, 'gap_asked', ?, ?)"
      ).bind(crypto.randomUUID(), userId, now, now),
      env.DB.prepare(
        "INSERT INTO stephen_requests (id, day, place, person_id, kind, outcome, tools, missing) VALUES (?, '2026-10-01', 'teams', ?, 'answered', 'done', '[]', '[]')"
      ).bind(`teams:${crypto.randomUUID()}`, userId),
    ]);
    // A team of theirs that came back.
    const team = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Theirs', 'organization', ?)"
      ).bind(team, now),
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, userId, now),
    ]);
    const seeded = await rowsOf("team_members", "user_id", userId);
    // Someone else's, which stays.
    const other = `other-${crypto.randomUUID().slice(0, 8)}@acme.test`;
    await env.DB.prepare(
      "INSERT INTO invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES (?, 'organization', ?, 'user', 'pending', ?, ?, ?)"
    )
      .bind(crypto.randomUUID(), other, now + 60_000, now, admin.userId)
      .run();

    await admin.api.members.erase(userId, String(person.person.name));

    expect({
      seeded,
      accounts: await rowsOf("channel_accounts", "user_id", userId),
      links: await rowsOf("channel_links", "used_by", userId),
      conversations: await rowsOf("channel_conversations", "user_id", userId),
      offers: await rowsOf("chat_workflow_offers", "user_id", userId),
      notifications: await rowsOf("notifications", "person_id", userId),
      teams: await rowsOf("team_members", "user_id", userId),
      requests: await rowsOf("stephen_requests", "person_id", userId),
      invitedThem: await invitedOf(email),
      invitedOther: await invitedOf(other),
    }).toStrictEqual({
      seeded: 1,
      accounts: 0,
      links: 0,
      conversations: 0,
      offers: 0,
      notifications: 0,
      teams: 0,
      requests: 0,
      invitedThem: 0,
      invitedOther: 1,
    });
  });

  it("takes out every invitation to their old address, however many there were", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const now = Date.now();
    await env.DB.batch(
      Array.from({ length: 150 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES (?, 'organization', ?, 'user', 'canceled', ?, ?, ?)"
        ).bind(
          crypto.randomUUID(),
          index % 2 === 0 ? email : email.toUpperCase(),
          now + 60_000,
          now - index,
          admin.userId
        )
      )
    );

    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      channels: erased.areas.find(({ area }) => area === "channels")?.state,
      invited: await invitedOf(email),
    }).toStrictEqual({ channels: "complete", invited: 0 });
  });

  it("keeps the invitation of someone the address was released to while their erasure ran", async () => {
    const { admin, person } = await removedPerson();
    const email = String(person.person.email);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES (?, 'organization', ?, 'user', 'accepted', ?, ?, ?)"
    )
      .bind(crypto.randomUUID(), email, now + 60_000, now, admin.userId)
      .run();
    // Core's database as the erasure reaches it: just before the batch
    // that takes out their invitations, after it read which were theirs,
    // an admin releases the address and invites its new owner.
    const deletes = new WeakSet<D1PreparedStatement>();
    const tagged = (statement: D1PreparedStatement): D1PreparedStatement => {
      deletes.add(statement);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values) => tagged(bind(...values));
      return statement;
    };
    let reinvited: Promise<{ id: string }> | undefined;
    const real = env.DB;
    const interleaved: D1Database = {
      prepare: (query) => {
        const statement = real.prepare(query);
        return /^delete from "invitations"/iu.test(query)
          ? tagged(statement)
          : statement;
      },
      batch: async <T>(statements: D1PreparedStatement[]) => {
        if (statements.some((statement) => deletes.has(statement))) {
          reinvited ??= (async () => {
            await admin.api.members.releaseAddress(email);
            return await admin.api.members.invite(email, "user");
          })();
          await reinvited;
        }
        return await real.batch<T>(statements);
      },
      exec: async (query) => await real.exec(query),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    // Their address goes first, their invitations on a later try: the
    // area that takes them out fails the first time, as it would on a
    // failure of the database, and the clock runs it again.
    const trigger = `keep_channels_${person.userId.replaceAll("-", "_")}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO channel_accounts (id, platform, platform_user_id, user_id, name, linked_at, linked_how) VALUES (?, 'teams', ?, ?, 'Them on Teams', ?, 'sign_in_link')"
      ).bind(crypto.randomUUID(), `teams-${person.userId}`, person.userId, now),
      env.DB.prepare(
        `CREATE TRIGGER ${trigger} BEFORE DELETE ON channel_accounts
         WHEN OLD.user_id = '${person.userId}'
         BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
      ),
    ]);
    await admin.api.members.erase(person.userId, String(person.person.name));
    await env.DB.prepare(`DROP TRIGGER ${trigger}`).run();

    await runMinuteTasks({ DB: interleaved });

    const newOwner = await reinvited;
    const { results } = await env.DB.prepare(
      "SELECT id FROM invitations WHERE lower(email) = lower(?)"
    )
      .bind(email)
      .all<{ id: string }>();
    const after = await admin.api.members.erasure(person.userId);
    expect({
      invitations: results.map(({ id }) => id),
      channels: after.erasure?.areas.find(({ area }) => area === "channels")
        ?.state,
    }).toStrictEqual({ invitations: [newOwner?.id], channels: "complete" });
  });

  it("empties their personal connections in connect, revoked at the provider, and leaves everyone else's as they were", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "user");
    const theirs = await connectOwnAccount(person);
    const others = await connectOwnAccount(other);
    await madeCall(theirs, person.userId);
    await madeCall(others, other.userId);
    const otherBefore = await keptInConnect(others);
    await admin.api.members.remove(person.userId);

    await admin.api.members.erase(person.userId, String(person.person.name));
    // Connect's own events, once core took them from its outbox.
    const events = await allEvents();

    expect({
      theirs: await keptInConnect(theirs),
      others: await keptInConnect(others),
      otherBefore,
      erased: events
        .filter(
          ({ action, detail }) =>
            action === "connection.person_erased" &&
            detail?.ownerUserId === person.userId
        )
        .map(({ source, detail }) => ({ source, detail })),
    }).toStrictEqual({
      theirs: { status: "disconnected", named: false, tokens: 0, calls: 0 },
      others: otherBefore,
      otherBefore: { status: "active", named: true, tokens: 1, calls: 1 },
      erased: [
        {
          source: "connect",
          // A Microsoft connection reads no sync, so no index of theirs.
          detail: {
            ownerUserId: person.userId,
            connections: 1,
            syncIndexes: 0,
          },
        },
      ],
    });
  });

  it("empties their workspace, their chats and everything in them, and leaves everyone else's as it was", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "user");
    const theirs = await startedChat(person, "Theirs");
    // A picture they pasted there, kept whole in the bucket under their chat.
    const picture = await person.api.chats.attachFile(theirs.id, {
      name: "Image 1",
      bytes: new Uint8Array([
        ...new TextEncoder().encode("GIF89a"),
        1,
        0,
        1,
        0,
        0,
        0,
        0,
        0x3b,
      ]),
    });
    const kept = await startedChat(other, "Someone else's");
    // Who was in a chat on a chat platform, as each chat's agent reads it:
    // one of their own, and someone else's they were in.
    const audience = env.DB.prepare(
      "INSERT INTO chat_audiences (chat_id, workspace_id, members, outsiders, updated_at) VALUES (?, ?, ?, 0, ?)"
    );
    await env.DB.batch([
      audience.bind(
        "their-group-chat",
        personalWorkspaceId(person.userId),
        JSON.stringify([person.userId, other.userId]),
        Date.now()
      ),
      audience.bind(
        "a-group-chat-they-were-in",
        personalWorkspaceId(other.userId),
        JSON.stringify([other.userId, person.userId]),
        Date.now()
      ),
    ]);
    await admin.api.members.remove(person.userId);
    const before = await inWorkspace(person.userId, "chats");
    const pictures = async () => {
      const { objects } = await env.FILES.list({
        prefix: `chat-files/${personalWorkspaceId(person.userId)}/`,
      });
      return objects.length;
    };
    const picturesBefore = await pictures();

    await admin.api.members.erase(person.userId, String(person.person.name));
    const others = await other.api.chats.list();
    const { results: audiences } = await env.DB.prepare(
      "SELECT chat_id AS chatId FROM chat_audiences WHERE chat_id IN ('their-group-chat', 'a-group-chat-they-were-in')"
    ).all<{ chatId: string }>();

    // What would serve it to them: nothing.
    const pictureAfter = await chatSession(env, {
      workspaceId: personalWorkspaceId(person.userId),
      chatId: chatIdSchema.parse(theirs.id),
    }).ownPicture(person.userId, picture.id);

    expect({
      before,
      after: await inWorkspace(person.userId, "chats"),
      picturesBefore,
      picturesAfter: await pictures(),
      pictureAfter,
      outbox: await inWorkspace(person.userId, "audit_outbox"),
      others: others.map(({ id }) => id),
      audiences: audiences.map(({ chatId }) => chatId),
    }).toStrictEqual({
      before: 1,
      after: 0,
      picturesBefore: 1,
      picturesAfter: 0,
      pictureAfter: undefined,
      outbox: 0,
      others: [kept.id],
      // A shared chat elsewhere is the company's, and keeps its audience.
      audiences: ["a-group-chat-they-were-in"],
    });
  });

  it("empties their workspace all the same once a restart as a turn began left a chat of theirs shown working with nothing under way", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    await fakeProvider(says("Never said."));
    const chat = await startedChat(person, "Cut short");
    await restartedAsTurnBegan(person.userId, chat.id, async () => {
      await person.api.chats.send(chat.id, { text: "Hi.", model });
    });
    const shown = await person.api.chats.summary(chat.id);
    await admin.api.members.remove(person.userId);

    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      shown: shown.running,
      area: erased.areas.find(({ area }) => area === "workspace"),
      chats: await inWorkspace(person.userId, "chats"),
    }).toStrictEqual({
      shown: true,
      area: { area: "workspace", state: "complete" },
      chats: 0,
    });
  });

  it("delivers every audit event of their workspace to the log before it goes, and waits while the log is out", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const stub = workspace(env, personalWorkspaceId(person.userId));
    const realLog = env.AUDIT_LOG;
    // The log refuses everything their workspace delivers, for now.
    const failing = {
      getByName: () => ({
        append: async () => {
          await Promise.resolve();
          throw new Error("The audit log is out");
        },
      }),
      jurisdiction: () => failing,
    };
    await runInDurableObject(stub, (instance) => {
      Object.assign(envOf(instance), { AUDIT_LOG: failing });
    });
    const chat = await startedChat(person, "Made while the log was out");
    await admin.api.members.remove(person.userId);

    const erasing = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );
    const meanwhile = {
      chats: await inWorkspace(person.userId, "chats"),
      waiting: await inWorkspace(person.userId, "audit_outbox"),
    };
    await runInDurableObject(stub, (instance) => {
      Object.assign(envOf(instance), { AUDIT_LOG: realLog });
    });
    await runMinuteTasks();
    const done = await admin.api.members.erasure(person.userId);
    const events = await allEvents();

    expect({
      workspace: erasing.areas.find(({ area }) => area === "workspace")?.state,
      meanwhile,
      done: done.erasure?.areas.find(({ area }) => area === "workspace")?.state,
      chats: await inWorkspace(person.userId, "chats"),
      created: events.filter(
        ({ action, target }) =>
          action === "chat.created" && target?.id === chat.id
      ).length,
    }).toStrictEqual({
      workspace: "pending",
      // Nothing went while an event of it was undelivered.
      meanwhile: { chats: 1, waiting: 1 },
      done: "complete",
      chats: 0,
      // Delivered, once, never dropped.
      created: 1,
    });
  });

  it("forgets what their forms sent in every App's store, and leaves everyone else's", async () => {
    const { admin, person } = await removedPerson();
    const other = await signedInApi(idp, "user");
    const { storeId } = await appWithStore();
    const later = Date.now() + 3_600_000;
    await inStore(storeId, (sql) => {
      for (const who of [person.userId, other.userId]) {
        // A form each sent, committed and still to be handed to the App's
        // webhooks, with what it held.
        const receipt = `receipt-${who}`;
        sql.exec(
          "INSERT INTO sdk_mutation_receipts (receipt_id, scope, principal, input_hash, created_at, retain_until, outcome, \"commit\") VALUES (?, '{}', ?, 'h', ?, ?, 'null', 1)",
          receipt,
          who,
          Date.now(),
          later
        );
        sql.exec(
          "INSERT INTO sdk_change_outbox (id, receipt_id, position, kind, intent, created_at, next_attempt_at) VALUES (?, ?, 0, 'app.form_sent', ?, ?, ?)",
          `${receipt}:1:0`,
          receipt,
          JSON.stringify({
            kind: "app.form_sent",
            data: { userId: who, values: { note: `from ${who}` } },
          }),
          Date.now(),
          later
        );
      }
    });
    await admin.api.members.erase(person.userId, String(person.person.name));

    const formSentBy = async (who: string) =>
      await inStore(
        storeId,
        (sql) =>
          sql
            .exec<{ sent: string | null }>(
              "SELECT json_extract(intent, '$.data.values') AS sent FROM sdk_change_outbox WHERE json_extract(intent, '$.data.userId') = ?",
              who
            )
            .one().sent
      );
    expect({
      theirForm: await formSentBy(person.userId),
      otherForm: await formSentBy(other.userId),
    }).toStrictEqual({
      theirForm: null,
      otherForm: JSON.stringify({ note: `from ${other.userId}` }),
    });
  });

  it("takes out the deliveries of the forms they sent to an App's webhooks, waiting or settled, queues none of theirs after, and leaves everyone else's", async () => {
    const { admin, person } = await removedPerson();
    const other = await signedInApi(idp, "user");
    const app = crypto.randomUUID();
    const webhook = crypto.randomUUID();
    const created = Date.now() - 60_000;
    // An App with a webhook an admin approved for its data, so a form's
    // delivery carries what was sent.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Requests', '', ?, ?)"
      ).bind(app, admin.userId, created),
      env.DB.prepare(
        "INSERT INTO app_webhooks (id, app_id, url, events, created_by, created_at, approved_by, approved_at) VALUES (?, ?, 'https://hooks.example.com/in', ?, ?, ?, ?, ?)"
      ).bind(
        webhook,
        app,
        JSON.stringify(["form_sent"]),
        admin.userId,
        created,
        admin.userId,
        created
      ),
    ]);
    const form = async (userId: string, key: string) => {
      await queueFormSent(
        env,
        formSubmissionOf({
          app,
          userId,
          call: {
            reference: { name: "requests", kind: "action" },
            args: { reason: `${key} of ${userId}` },
          },
          key,
          path: "requests.send",
          startedAt: Date.now(),
        })
      );
    };
    await form(person.userId, "waiting");
    await form(person.userId, "settled");
    await form(other.userId, "waiting");
    // One of theirs sent already: its values cleared, as a settled one's are.
    await env.DB.prepare(
      `UPDATE app_webhook_deliveries SET delivered_at = ?, outcome = 'delivered', "values" = NULL
       WHERE webhook_id = ? AND submission = 'settled'`
    )
      .bind(Date.now(), webhook)
      .run();

    await admin.api.members.erase(person.userId, String(person.person.name));
    // A form of theirs still kept untold, in a run's receipt, as they were
    // erased.
    await form(person.userId, "late");

    const { results } = await env.DB.prepare(
      `SELECT submission, "values" AS sent FROM app_webhook_deliveries WHERE webhook_id = ?`
    )
      .bind(webhook)
      .all<{ submission: string; sent: string | null }>();
    expect(results).toStrictEqual([
      {
        submission: "waiting",
        sent: JSON.stringify({ reason: `waiting of ${other.userId}` }),
      },
    ]);
  });

  it("takes out the codes their Apps' frames were opening with, and leaves everyone else's", async () => {
    const { admin, person } = await removedPerson();
    const other = await signedInApi(idp, "user");
    const app = crypto.randomUUID();
    const until = Date.now() + 60_000;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Desk', '', ?, ?)"
      ).bind(app, admin.userId, Date.now()),
      ...[person.userId, other.userId].flatMap((who) =>
        ["open", "enter", "seal"].map((use) =>
          env.DB.prepare(
            "INSERT INTO app_frame_codes (hash, use, app_id, user_id, grant, expires_at) VALUES (?, ?, ?, ?, '{}', ?)"
          ).bind(`${use}-${who}`, use, app, who, until)
        )
      ),
    ]);

    await admin.api.members.erase(person.userId, String(person.person.name));

    const { results } = await env.DB.prepare(
      "SELECT user_id AS whose, count(*) AS codes FROM app_frame_codes WHERE app_id = ? GROUP BY user_id"
    )
      .bind(app)
      .all<{ whose: string; codes: number }>();
    expect(results).toStrictEqual([{ whose: other.userId, codes: 3 }]);
  });
});
