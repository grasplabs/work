import { brainOf } from "@grasp-os/brain/contract";
import { v } from "@grasp-os/runtime/app";
import { declaredWorkflows, generatedPaths } from "@grasp-os/runtime/host";
import type { DecisionPage } from "@grasp-os/shared/decisions";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { canonicalJson } from "@grasp-os/shared/json";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { appFor, versionFiles } from "../src/apps/apps.ts";
import { admitCall } from "../src/apps/functions/call-admission.ts";
import {
  callAppFunction,
  callPageFunction,
} from "../src/apps/functions/functions.ts";
import { buildPages } from "../src/apps/versions/builds.ts";
import { versionManifest } from "../src/apps/versions/releases.ts";
import type { Release } from "../src/apps/versions/releases.ts";
import { approveBinding } from "../src/bindings/approvals.ts";
import type { SourceRef } from "../src/brain/index.ts";
import { brainVersionRead } from "../src/chat/assistant/history-access.ts";
import {
  answerDecision,
  confirmDecision,
  decisionFor,
  decisionOutcome,
  reviewDecision,
  uncheckedAskText,
  waitingDecisions,
  withheldAskText,
} from "../src/decisions/decisions.ts";
import { startOfCompanyDay } from "../src/organization/company-day.ts";
import {
  grantPermission,
  requestPermission,
} from "../src/permissions/permissions.ts";
import { requireResourceRole } from "../src/permissions/resources.ts";
import { inJurisdiction, workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import {
  publishCatalogContract,
  resolveCatalogKeys,
} from "../src/workflows/catalog.ts";
import {
  confirmPageDecision,
  decidePageRun,
  reviewPageDecision,
} from "../src/workflows/page-decisions.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { withRespond } from "../src/workflows/run-waits.ts";
import { workflowsToday } from "../src/workflows/today.ts";
import { repairWakes } from "../src/workflows/wakes.ts";
import { boundIn, testApp } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitDefined } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { chatIn } from "./contexts.ts";
import { savedVerdict } from "./draft-verdicts.ts";
import {
  contractOf,
  controlCommand,
  queryCall,
  startCommand,
} from "./json-workflow-apps.ts";
import { makeLive } from "./live-version.ts";
import { withReferencesFrom } from "./page-references.ts";
import {
  resumed,
  runInstance,
  stopped as stopRun,
  whileEngineRefuses,
} from "./runs.ts";
import {
  artifactKey,
  appWith,
  person,
  queryReference,
  seal,
} from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { outcome, unique } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// The decisions of the workflows an App binds, in the references its
// pages import: each decision the App declares for the workflow
// (`binding.workflow`), as the bound version has it, typed in
// `workflows.<alias>.decisions`. A binding changed later changes no
// version's pages: they are typed from the App's own code.

/** A page reading `key` of the `review` workflow's decisions. */
const pageOf = (
  key: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { workflows } from "@server/_generated/api";

const decision = workflows.review.decisions.${key};

function Desk() {
  return <p>{decision.name}</p>;
}

export const Route = createFileRoute("/")({ component: Desk });
`;

/** The `review` workflow's decision, as the App declares it. */
const declaresDecision = contractOf({
  decisions: {
    approval: {
      value: v.object({ comment: v.string() }).descriptor,
      context: v.object({ amount: v.number() }).nullable().descriptor,
    },
  },
});

/** The `review` workflow's event and the task waiting on it, as the App declares them. */
const declaresEvent = contractOf({
  events: {
    jobEvents: {
      type: "grasp.job.completed",
      data: v.object({ jobId: v.string() }).descriptor,
    },
  },
  listens: { awaitJob: ["jobEvents"] },
});

const files = (
  page = pageOf("approval"),
  declares = declaresDecision
): TestApp =>
  testApp(
    {
      tables: {
        invoices: {
          fields: { amount: "v.number()" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
      bindings: [
        'binding.workflow("review", {\n  args: v.object({ amount: v.number() }),\n  returns: v.object({ status: v.string() }),\n})',
      ],
      contracts: { review: declares },
    },
    {
      "server/invoices.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const review = bindings.review;

export const count = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => (await ctx.db.query("invoices").collect()).length,
});
`,

      "src/routes/index.tsx": page,
    }
  );

/** A value's schema: an object of exactly `fields`, each required. */
const objectDocument = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/**
 * An approval workflow asking, in `ask`, for decision `contract` as
 * `approval`; with `looped`, once for each item of a `forEach`, `lines`.
 */
const definitionOf = (contract: string, looped = false): string => {
  const ask = {
    id: "ask",
    type: "decide",
    decision: "approval",
    recipients: ["role:admin"],
    prompt: "Approve this invoice?",
    input: { amount: { $expr: "args.amount" } },
  };
  return JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectDocument({ amount: { kind: "number" } }),
    returns: objectDocument({ status: { kind: "string" } }),
    result: { status: "done" },
    bindings: { decisions: { approval: { contract } } },
    steps: looped
      ? [
          {
            id: "lines",
            type: "forEach",
            items: { $expr: "[1, 2]" },
            do: [ask],
          },
        ]
      : [ask],
  });
};

// Null too: a decision's context may be JSON `null` when its contract takes it.
const context = v.object({ amount: v.number() }).nullable();
const value = v.object({ comment: v.string() });

/** An App bound to a workflow version with a decision binding, as `review`. */
const boundApp = async (
  looped = false
): Promise<{
  fixture: Fixture;
  workflowId: string;
}> => {
  const admin = await person("admin");
  const owner = await person("builder");
  const key = `approval-${unique()}`;
  await publishCatalogContract(env, admin, {
    key,
    kind: "decision",
    input: JSON.stringify(context.descriptor),
    response: JSON.stringify(value.descriptor),
  });
  const workflow = await createWorkflowResource(
    env,
    owner,
    `approve-${unique()}`
  );
  await publishDefinition(env, owner, workflow.id, definitionOf(key, looped));
  const fixture = await appWith(
    boundIn(files(), { review: workflow.id }),
    "Invoices",
    owner
  );
  return { fixture, workflowId: workflow.id };
};

/** A page naming the `review` workflow's `jobEvents`, its name literal. */
const eventPage = `import { createFileRoute } from "@tanstack/react-router";
import { workflows } from "@server/_generated/api";

const event = workflows.review.events.jobEvents;
export const name: "workflows.review.events.jobEvents" = event.name;

function Desk() {
  return <p>{event.name}</p>;
}

export const Route = createFileRoute("/")({ component: Desk });
`;

/** A job's events, one a page sends and one it doesn't, both of `jobId`. */
const jobEvents = {
  "grasp.job.completed": {
    data: JSON.stringify(v.object({ jobId: v.string() }).descriptor),
    browser: true,
  },
  "grasp.job.timeout": {
    data: JSON.stringify(v.object({ jobId: v.string() }).descriptor),
    browser: false,
  },
};

/** A workflow waiting, in `awaitJob`, for the job event a page sends. */
const eventDefinitionOf = (contract: string): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectDocument({ amount: { kind: "number" } }),
    returns: objectDocument({ status: { kind: "string" } }),
    result: { status: "done" },
    bindings: { events: { jobEvents: { contract } } },
    steps: [
      {
        id: "awaitJob",
        type: "waitForEvent",
        events: "jobEvents",
        eventType: "grasp.job.completed",
        timeout: "24 hours",
      },
    ],
  });

/**
 * Publishes `fixture`'s App again without its binding: it binds nothing as
 * `review` from then on, its new version declaring it all the same.
 */
const publishedUnbound = async (fixture: Fixture): Promise<void> => {
  const { version } = await commitDefined(
    env,
    fixture.owner,
    fixture.app,
    files()
  );
  await makeLive(env, fixture.owner, fixture.app, version);
};

/** An App bound, as `review`, to a workflow version waiting for a page's event. */
const eventApp = async (): Promise<Fixture> => {
  const admin = await person("admin");
  const owner = await person("builder");
  const key = `job-events-${unique()}`;
  await publishCatalogContract(env, admin, {
    key,
    kind: "event",
    events: jobEvents,
  });
  const workflow = await createWorkflowResource(env, owner, `wait-${unique()}`);
  await publishDefinition(env, owner, workflow.id, eventDefinitionOf(key));
  return await appWith(
    boundIn(files(eventPage, declaresEvent), { review: workflow.id }),
    "Invoices",
    owner
  );
};

/** The text of `path` among `release`'s artifacts, as it was sealed. */
const sealedText = async (release: Release, path: string): Promise<string> => {
  const entry = release.manifest.artifacts.find(
    (artifact) => artifact.path === path
  );
  const object =
    entry === undefined
      ? null
      : await env.FILES.get(await artifactKey(entry.sha256));
  if (object === null) {
    throw new Error(`The release has no ${path}`);
  }
  return await object.text();
};

/** The errors of a build of `files`' pages, for `fixture`'s version 1. */
const pageErrors = async (
  fixture: Fixture,
  built: Record<string, string>
): Promise<string[]> => {
  const build = await buildPages(env, built, fixture.app);
  return build.ok
    ? []
    : build.diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ file, line, message }) => `${file}:${line}: ${message}`);
};

/** "answered" when `call` succeeds, else the code it was refused with. */
const codeOf = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    await call();
    return "answered";
  } catch (error) {
    return error instanceof Error && "code" in error
      ? error.code
      : String(error);
  }
};

/**
 * The person `who`'s whole answer `answer` to decision `of` on `page`, as
 * the page makes it: reviewed, confirmed in its dialog, then sent with
 * that confirmation. Answers the decision's status as it answered, or the
 * code it was refused with.
 */
const answered = async (
  who: Parameters<typeof reviewPageDecision>[1],
  page: Parameters<typeof reviewPageDecision>[2],
  of: { runId: string; decisionId: string },
  answer: { approved: boolean; payload?: unknown },
  /** Between the confirmation and the answer. */
  between: () => Promise<void> = async () => {
    await Promise.resolve();
  }
): Promise<unknown> => {
  try {
    const reviewed = await reviewPageDecision(
      env,
      who,
      page,
      of.runId,
      of.decisionId,
      answer
    );
    if (reviewed.state !== "review") {
      return reviewed.decision.status;
    }
    const { confirmation } = await confirmPageDecision(
      env,
      who,
      page,
      of.runId,
      of.decisionId,
      reviewed.decision.revision,
      reviewed.response
    );
    await between();
    const view = await decidePageRun(
      env,
      who,
      page,
      of.runId,
      of.decisionId,
      reviewed.response,
      confirmation
    );
    return view.status;
  } catch (error) {
    return error instanceof Error && "code" in error
      ? error.code
      : String(error);
  }
};

/** Decision `decision`'s status, as its row has it. */
const statusOf = async (decision: string): Promise<string> => {
  const row = await env.DB.prepare(
    "SELECT status FROM workflow_decisions WHERE id = ?"
  )
    .bind(decision)
    .first();
  return z.object({ status: z.string() }).parse(row).status;
};

/**
 * `database`, but ending run `runId` (completed, with an output) right
 * after the read that admits a person to its snapshot (apps/pages/workflows.ts,
 * `visibleRun`), before the snapshot reads the run again.
 */
const endsRunAfterAdmission = (database: D1Database, runId: string) => {
  const ended = async () => {
    await database
      .prepare(
        "UPDATE workflow_resource_runs SET status = 'completed', ended_at = ? WHERE id = ?"
      )
      .bind(Date.now(), runId)
      .run();
  };
  /** `statement`, ending the run once any of its reads settled. */
  const ending = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (inner, name) => {
        const member: unknown = Reflect.get(inner, name);
        if (typeof member !== "function") {
          return member;
        }
        if (name === "bind") {
          return (...args: unknown[]) => {
            // SAFETY: `bind` answers a prepared statement, as D1 types it.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            const bound = Reflect.apply(
              member,
              inner,
              args
            ) as D1PreparedStatement;
            return ending(bound);
          };
        }
        return async (...args: unknown[]) => {
          const result: unknown = await Reflect.apply(member, inner, args);
          await ended();
          return result;
        };
      },
    });
  return new Proxy(database, {
    get: (target, property) => {
      const member: unknown = Reflect.get(target, property);
      if (property !== "prepare") {
        return typeof member === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(member, target, args)
          : member;
      }
      return (query: string) =>
        query.includes("origin_app_version")
          ? ending(target.prepare(query))
          : target.prepare(query);
    },
  });
};

/** What a call answered, or its refusal's code. */
const answerOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.code;

/**
 * An App bound to the decision workflow, sealed and current, with a
 * reviewer, a starter and an outsider among its people; runs of its pinned
 * version it started for the starter, each asking the admins; and a call
 * of its decision queries, as whoever calls.
 */
const decisionInbox = async (looped = false) => {
  const { fixture, workflowId } = await boundApp(looped);
  const release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  const [reviewer, starter, outsider] = await Promise.all([
    person("admin"),
    person("admin"),
    person("user"),
  ]);
  await env.DB.batch(
    [reviewer, starter, outsider].map((member) =>
      env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      ).bind(fixture.app, member.userId, fixture.owner.userId, Date.now())
    )
  );
  const pinnedRow = await env.DB.prepare(
    "SELECT manifest_hash AS hash FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
  )
    .bind(workflowId)
    .first<{ hash: string }>();
  const manifestHash = pinnedRow?.hash ?? "";
  const opened = Date.now() - 60_000;
  /** A run of the pinned version `app` started for `starter`, asking `ask`. */
  const runAsking = async (
    app: string,
    at: number,
    {
      step = "ask:task",
      version = 1,
      input = { amount: 5 },
      principal = starter.userId,
    }: {
      step?: string;
      version?: number;
      input?: unknown;
      /** Whom it acts for: the starter, unless the test says otherwise. */
      principal?: string;
    } = {}
  ): Promise<{ runId: string; decisionId: string }> => {
    const runId = crypto.randomUUID();
    const decisionId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workflow_start_receipts (id, invoker_type, invoker_id, idempotency_key, workflow_resource_id, workflow_resource_version, manifest_hash, principal_id, authority_generation, input_hash, created_at, origin_app_version) VALUES (?, 'app', ?, ?, ?, ?, ?, ?, 1, 'h', ?, 1)"
      ).bind(
        runId,
        app,
        `key-${runId}`,
        workflowId,
        version,
        manifestHash,
        principal,
        at
      ),
      env.DB.prepare(
        "INSERT INTO workflow_resource_runs (id, workflow_resource_id, version, manifest_hash, build_hash, principal_id, status, created_at) VALUES (?, ?, ?, ?, 'b', ?, 'running', ?)"
      ).bind(runId, workflowId, version, manifestHash, principal, at),
      env.DB.prepare(
        "INSERT INTO workflow_decisions (id, resource_run_id, step, deciders, description, status, opened_at, expires_at, input) VALUES (?, ?, ?, 'role:admin', 'Approve this invoice?', 'open', ?, ?, ?)"
      ).bind(
        decisionId,
        runId,
        step,
        at,
        at + 86_400_000,
        input === null ? null : JSON.stringify(input)
      ),
    ]);
    return { runId, decisionId };
  };
  const ask = async (
    who: Parameters<typeof callAppFunction>[1],
    name: "decisions" | "decision",
    input: unknown
  ): Promise<unknown> => {
    const { result } = await callAppFunction(
      env,
      who,
      fixture.app,
      JSON.stringify({
        reference: queryReference(release, "review", name),
        args: input,
      }),
      "workflow"
    );
    return answerOf(result);
  };
  return {
    fixture,
    release,
    workflowId,
    manifestHash,
    opened,
    reviewer,
    starter,
    outsider,
    runAsking,
    ask,
  };
};

/**
 * When runs open, a minute ago but never before the company's day began,
 * and when that day is read: a minute after they opened. A run opened a
 * minute before the clock is yesterday's in the day's first minute, and a
 * test that runs past midnight reads the next day.
 */
const companyDay = async (): Promise<{ opened: number; readAt: Date }> => {
  const now = Date.now();
  const { start } = await startOfCompanyDay(env, now);
  const opened = Math.max(now - 60_000, start);
  return { opened, readAt: new Date(opened + 60_000) };
};

/** The shared Brain's store, as core reaches it. */
const brainStore = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/**
 * Source `source` of the shared Brain, saying `text`, for `group`: everyone
 * in the company by default. A source added again is its next version,
 * and who may read it is the newest version's.
 */
const sourceFor = async (
  source: SourceRef,
  text: string,
  group = "company"
): Promise<void> => {
  await brainStore().addSource({
    source: `${source.producer}:${source.id}`,
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group },
  });
};

/** A new source everyone in the company may read, at version 1. */
const companySource = async (): Promise<SourceRef> => {
  const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
  await sourceFor(source, `Invoice ${unique()} is due.`);
  return source;
};

/**
 * Pins version 1 of `source` to run `runId`, as a chat of `personId`'s
 * whose agent started the run had read it: a real chat with its agent,
 * pinned as a start from a chat pins what it read (workflows/starts.ts).
 */
const startedFromChat = async (
  runId: string,
  personId: string,
  source: SourceRef
): Promise<void> => {
  const agentId = `agent-${unique()}`;
  const workspaceId = personalWorkspaceId(personId);
  const chat = await chatIn(workspace(env, workspaceId), "Questions", personId);
  await env.DB.prepare(
    "INSERT INTO run_chat_sources (run_id, source_id, workspace_id, chat_id, agent_id, person_id) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(
      runId,
      brainVersionRead({ source, version: 1 }, "person"),
      workspaceId,
      chat.id,
      agentId,
      personId
    )
    .run();
};

/**
 * A grant of the Brain to workflow `workflowId`, asked by its owner in
 * `fixture` and given by `admin`: its ID.
 */
const brainGrantOf = async (
  fixture: Fixture,
  workflowId: string,
  admin: Awaited<ReturnType<typeof person>>
): Promise<string> => {
  const { owner } = fixture;
  const asked = await requestPermission(
    env,
    owner,
    {
      subject: { type: "workflow", workflowId },
      object: { type: "platform" },
      actions: ["brain"],
      binding: `BRAIN_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
    },
    {
      app: async (named, role) => await appFor(env, owner, named, role),
      resource: async (ref, needed) => {
        await requireResourceRole(env, owner, ref, needed);
      },
    }
  );
  await grantPermission(env, admin, asked.id, { version: null });
  return asked.id;
};

/**
 * Keeps that run `runId` recalled version 1 of `source` through grant
 * `permissionId`, as a recall keeps it with the run (run-evidence.ts).
 */
const recalledBy = async (
  runId: string,
  source: SourceRef,
  permissionId: string
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO run_brain_versions (run_id, producer, source_id, version, permission_id, recorded_at) VALUES (?, ?, ?, 1, ?, ?)"
  )
    .bind(runId, source.producer, source.id, permissionId, Date.now())
    .run();
};

/** The statements of a run's evidence check: its tables and its grants. */
const evidenceStatement =
  /"(?:run_brain_versions|run_brain_memories|run_chat_sources|permissions)"/u;

/**
 * What `read` costs of the check of runs' evidence: its statements on
 * D1, and its calls to the Brain's stores.
 */
const evidenceCostOf = async (
  read: () => Promise<unknown>
): Promise<{ statements: number; brainCalls: number }> => {
  const prepared = vi.spyOn(env.DB, "prepare");
  const stores = vi.spyOn(env.BRAIN_STORE, "getByName");
  try {
    await read();
    return {
      statements: prepared.mock.calls.filter(([query]) =>
        evidenceStatement.test(query)
      ).length,
      brainCalls: stores.mock.calls.length,
    };
  } finally {
    prepared.mockRestore();
    stores.mockRestore();
  }
};

describe(
  "the decisions of an App's bound workflows",
  { timeout: 180_000 },
  () => {
    it("are the release's declared ones in its references, typed for its pages, and stay so when the binding goes", async () => {
      const { fixture } = await boundApp();
      const release = await seal(fixture);
      const references = await sealedText(release, generatedPaths.api);
      const sealedFiles = await versionFiles(env, fixture.app, 1);
      const sealedBuild = async () =>
        await pageErrors(
          fixture,
          await withReferencesFrom(
            sealedFiles,
            async () => await versionManifest(env, fixture.app, 1, sealedFiles)
          )
        );
      const typedBefore = await sealedBuild();

      await publishedUnbound(fixture);

      expect({
        sealed: declaredWorkflows(release.app, release.workflows).find(
          ({ alias }) => alias === "review"
        )?.decisions,
        referencesNameIt:
          references.includes("approval") && references.includes("comment"),
        typedBefore,
        typedAfterUnbinding: await sealedBuild(),
      }).toStrictEqual({
        sealed: {
          approval: { value: value.descriptor, context: context.descriptor },
        },
        referencesNameIt: true,
        typedBefore: [],
        typedAfterUnbinding: [],
      });
    });

    it("list the decisions of the App's runs a person may answer now, oldest first, and refuse every other decision alike", async () => {
      const {
        workflowId,
        fixture,
        manifestHash,
        opened,
        reviewer,
        starter,
        outsider,
        runAsking,
        ask,
      } = await decisionInbox();
      const first = await runAsking(fixture.app, opened);
      const second = await runAsking(fixture.app, opened + 1000);
      // Another App's run, and a step no decision task of the build names.
      const elsewhere = await runAsking(`other-${unique()}`, opened + 2000);
      const unnamed = await runAsking(fixture.app, opened + 3000, {
        step: "other:task",
      });
      const waitOf = (
        { runId, decisionId }: { runId: string; decisionId: string },
        at: number
      ) => ({
        run: {
          runId,
          workflowId,
          workflowVersion: 1,
          manifestHash,
        },
        wait: {
          kind: "decision",
          id: decisionId,
          taskId: "ask",
          key: "approval",
          title: "ask",
          openedAt: at,
          deadline: at + 86_400_000,
          canRespond: true,
        },
      });
      const page = await ask(reviewer, "decisions", {
        pagination: { pageSize: 1 },
      });
      const cursor =
        typeof page === "object" && page !== null && "nextCursor" in page
          ? page.nextCursor
          : null;
      const detail = async (who: typeof reviewer, of: typeof first) =>
        await ask(who, "decision", {
          runId: of.runId,
          decisionId: of.decisionId,
        });
      const before = {
        page,
        next: await ask(reviewer, "decisions", {
          pagination: { pageSize: 1, cursor },
        }),
        ofRun: await ask(reviewer, "decisions", {
          runId: second.runId,
          pagination: {},
        }),
        // A live list's loaded page: up to where the next would start.
        ended: await ask(reviewer, "decisions", {
          pagination: {
            pageSize: 1,
            endCursor: `${opened + 1000}:${second.decisionId}`,
          },
        }),
        starter: await ask(starter, "decisions", { pagination: {} }),
        outsider: await ask(outsider, "decisions", { pagination: {} }),
        detail: await detail(reviewer, first),
        starterDetail: await detail(starter, first),
        outsiderDetail: await detail(outsider, first),
        elsewhere: await detail(reviewer, elsewhere),
        unnamed: await detail(reviewer, unnamed),
        mismatched: await ask(reviewer, "decision", {
          runId: second.runId,
          decisionId: first.decisionId,
        }),
        unknown: await ask(reviewer, "decision", {
          runId: first.runId,
          decisionId: "decision-1",
        }),
      };
      await env.DB.prepare(
        "UPDATE workflow_decisions SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?"
      )
        .bind(reviewer.userId, Date.now(), first.decisionId)
        .run();

      expect({
        ...before,
        answered: await detail(reviewer, first),
        afterAnswer: await ask(reviewer, "decisions", { pagination: {} }),
      }).toStrictEqual({
        page: {
          items: [waitOf(first, opened)],
          nextCursor: `${opened}:${first.decisionId}`,
          hasMore: true,
        },
        // The unnamed decision after it takes a place it never shows in.
        next: {
          items: [waitOf(second, opened + 1000)],
          nextCursor: `${opened + 1000}:${second.decisionId}`,
          hasMore: true,
        },
        ofRun: {
          items: [waitOf(second, opened + 1000)],
          nextCursor: null,
          hasMore: false,
        },
        ended: {
          items: [waitOf(first, opened), waitOf(second, opened + 1000)],
          nextCursor: `${opened + 1000}:${second.decisionId}`,
          hasMore: true,
        },
        // Their own run's decision is never theirs to answer (R8).
        starter: { items: [], nextCursor: null, hasMore: false },
        outsider: { items: [], nextCursor: null, hasMore: false },
        detail: {
          key: "approval",
          wait: waitOf(first, opened).wait,
          prompt: "Approve this invoice?",
          context: { amount: 5 },
          canRespond: true,
        },
        starterDetail: "workflow.decision_unavailable",
        outsiderDetail: "workflow.decision_unavailable",
        elsewhere: "workflow.decision_unavailable",
        unnamed: "workflow.decision_unavailable",
        mismatched: "workflow.decision_unavailable",
        unknown: "workflow.decision_unavailable",
        // Theirs to read, but no longer taking an answer.
        answered: null,
        afterAnswer: {
          items: [waitOf(second, opened + 1000)],
          nextCursor: null,
          hasMore: false,
        },
      });
    });

    it("list and answer a decision asked in a loop's item, as the run host names its step", async () => {
      const { fixture, opened, reviewer, runAsking, ask } =
        await decisionInbox(true);
      // As the SDK names its task's second run in a loop's items.
      const looped = await runAsking(fixture.app, opened, {
        step: "ask:task@1",
      });
      // A count in a form the SDK never writes, and a part of a decision.
      const unencoded = await runAsking(fixture.app, opened + 1000, {
        step: "ask:task%401",
      });
      const part = await runAsking(fixture.app, opened + 2000, {
        step: "ask:task@1#answer",
      });
      const list = await ask(reviewer, "decisions", { pagination: {} });
      const listed =
        typeof list === "object" && list !== null && "items" in list
          ? list.items
          : list;
      const detail = async (of: { runId: string; decisionId: string }) =>
        await ask(reviewer, "decision", {
          runId: of.runId,
          decisionId: of.decisionId,
        });
      expect({
        listed: z
          .array(
            z.object({
              run: z.object({ runId: z.string() }),
              wait: z.object({ taskId: z.string() }),
            })
          )
          .parse(listed)
          .map(({ run, wait }) => ({ runId: run.runId, taskId: wait.taskId })),
        looped: z.object({ key: z.string() }).parse(await detail(looped)).key,
        unencoded: await detail(unencoded),
        part: await detail(part),
      }).toStrictEqual({
        listed: [{ runId: looped.runId, taskId: "ask" }],
        looped: "approval",
        unencoded: "workflow.decision_unavailable",
        part: "workflow.decision_unavailable",
      });
    });

    it("show an open decision whose context is null, as its contract allows", async () => {
      const { fixture, opened, reviewer, runAsking, ask } =
        await decisionInbox();
      const open = await runAsking(fixture.app, opened, { input: null });

      await expect(
        ask(reviewer, "decision", {
          runId: open.runId,
          decisionId: open.decisionId,
        })
      ).resolves.toMatchObject({
        key: "approval",
        prompt: "Approve this invoice?",
        context: null,
        canRespond: true,
      });
    });

    it("give nothing of what a decision asks once the source the chat that started its run read is narrowed, as its own page withholds it", async () => {
      const { fixture, opened, reviewer, starter, runAsking, ask } =
        await decisionInbox();
      const kept = await runAsking(fixture.app, opened);
      const asking = await runAsking(fixture.app, opened + 1000);
      const source = await companySource();
      await startedFromChat(asking.runId, starter.userId, source);
      const detail = async (of: typeof kept) => {
        const shown = z
          .object({ prompt: z.string(), context: z.unknown() })
          .nullable()
          .parse(
            await ask(reviewer, "decision", {
              runId: of.runId,
              decisionId: of.decisionId,
            })
          );
        return shown === null
          ? null
          : { prompt: shown.prompt, context: shown.context };
      };
      const before = await detail(asking);

      // Narrowed to a team its person isn't in: what the chat read is no
      // longer theirs to read.
      await sourceFor(source, "For the team alone.", `team:${unique()}`);
      const page = await decisionFor(env, reviewer, asking.decisionId);

      expect({
        before,
        kept: await detail(kept),
        after: await detail(asking),
        page: {
          description: page.description,
          input: page.input,
          withheld: page.withheld,
        },
      }).toStrictEqual({
        before: { prompt: "Approve this invoice?", context: { amount: 5 } },
        kept: { prompt: "Approve this invoice?", context: { amount: 5 } },
        after: null,
        page: {
          description: withheldAskText,
          input: undefined,
          withheld: "revoked",
        },
      });
    });

    it("show nothing of only the decision whose run can't be checked: the inbox and the day list the rest as they ask", async () => {
      const { fixture, reviewer, starter, runAsking } = await decisionInbox();
      const { opened, readAt } = await companyDay();
      const kept = await runAsking(fixture.app, opened);
      const unchecked = await runAsking(fixture.app, opened + 1000);
      // A chat pin of its run the check can't read: it throws, refusing
      // nothing, so the run is checked alone and withheld.
      await env.DB.prepare(
        "INSERT INTO run_chat_sources (run_id, source_id, workspace_id, chat_id, agent_id, person_id) VALUES (?, 'unchecked-pin', '', '', '', ?)"
      )
        .bind(unchecked.runId, starter.userId)
        .run();
      const { items: inbox } = await waitingDecisions(env, reviewer);
      const today = await workflowsToday(env, reviewer, readAt);
      const shownOf = (of: typeof kept) => {
        const view = inbox.find(({ id }) => id === of.decisionId);
        const waits = today.lanes
          .flatMap(({ runs }) => runs)
          .find(({ id }) => id === of.runId)?.waits;
        return {
          description: view?.description,
          input: view?.input,
          withheld: view?.withheld,
          asks: waits?.asks,
          todayWithheld: waits?.withheld,
        };
      };

      expect({
        kept: shownOf(kept),
        unchecked: shownOf(unchecked),
      }).toStrictEqual({
        kept: {
          description: "Approve this invoice?",
          input: { amount: 5 },
          withheld: undefined,
          asks: "Approve this invoice?",
          todayWithheld: undefined,
        },
        // A row that can never be read: it stays so, and its decision
        // waits for its deadline.
        unchecked: {
          description: uncheckedAskText,
          input: undefined,
          withheld: "unchecked",
          asks: uncheckedAskText,
          todayWithheld: "unchecked",
        },
      });
    });

    it("take no answer to a decision while its run's evidence can't be checked, the Brain away, and show it as it asks once it is back", async () => {
      const { fixture, workflowId, reviewer, runAsking, ask } =
        await decisionInbox();
      const { opened, readAt } = await companyDay();
      const permissionId = await brainGrantOf(fixture, workflowId, reviewer);
      const source = await companySource();
      const asking = await runAsking(fixture.app, opened);
      await recalledBy(asking.runId, source, permissionId);
      const { decisionId } = asking;
      const approval = { approved: true };
      const rejection = { approved: false };
      /** What the reviewer is shown of it, everywhere they see it. */
      const shown = async () => {
        const page = await decisionFor(env, reviewer, decisionId);
        const { items: inbox } = await waitingDecisions(env, reviewer);
        const today = await workflowsToday(env, reviewer, readAt);
        const waits = today.lanes
          .flatMap(({ runs }) => runs)
          .find(({ id }) => id === asking.runId)?.waits;
        // As the App's page reads it: its code gets none of it then.
        const detail = await ask(reviewer, "decision", {
          runId: asking.runId,
          decisionId,
        });
        return {
          app:
            detail === null
              ? null
              : z.object({ prompt: z.string() }).parse(detail).prompt,
          page: {
            description: page.description,
            input: page.input,
            withheld: page.withheld,
          },
          inbox: inbox.find(({ id }) => id === decisionId)?.withheld,
          today: { asks: waits?.asks, withheld: waits?.withheld },
        };
      };
      // The Brain away: every call to it fails.
      const away = vi
        .spyOn(env.BRAIN_STORE, "getByName")
        .mockImplementation(() => {
          throw new Error("The Brain can't be reached");
        });
      let during: unknown;
      let answers: unknown;
      try {
        during = await shown();
        const { revision } = await decisionFor(env, reviewer, decisionId);
        answers = {
          approve: await codeOf(
            async () =>
              await reviewDecision(env, reviewer, decisionId, approval)
          ),
          reject: await codeOf(
            async () =>
              await reviewDecision(env, reviewer, decisionId, rejection)
          ),
          confirm: await codeOf(
            async () =>
              await confirmDecision(
                env,
                reviewer,
                decisionId,
                revision,
                rejection
              )
          ),
          answer: await codeOf(
            async () =>
              await answerDecision(env, reviewer, decisionId, rejection, "")
          ),
        };
      } finally {
        away.mockRestore();
      }
      const events = await allEvents();
      const afterReview = await reviewDecision(
        env,
        reviewer,
        decisionId,
        approval
      );

      expect({
        during,
        answers,
        refusalsAudited: events.filter(
          ({ action, target, detail }) =>
            action === "workflow.decision.answer_refused" &&
            target?.id === decisionId &&
            detail?.errorCode === "decision.unavailable"
        ).length,
        after: await shown(),
        approvable: afterReview.state,
      }).toStrictEqual({
        during: {
          app: null,
          page: {
            description: uncheckedAskText,
            input: undefined,
            withheld: "unchecked",
          },
          inbox: "unchecked",
          today: { asks: uncheckedAskText, withheld: "unchecked" },
        },
        // No answer at all: an outage is no reason to reject.
        answers: {
          approve: "decision.unavailable",
          reject: "decision.unavailable",
          confirm: "decision.unavailable",
          answer: "decision.unavailable",
        },
        refusalsAudited: 2,
        // Back by itself on the next read that can check it.
        after: {
          app: "Approve this invoice?",
          page: {
            description: "Approve this invoice?",
            input: { amount: 5 },
            withheld: undefined,
          },
          inbox: undefined,
          today: { asks: "Approve this invoice?", withheld: undefined },
        },
        approvable: "review",
      });
    });

    it("check each run of a batch as its own person: one who left withholds their own run's ask, never another's", async () => {
      const { fixture, workflowId, opened, reviewer, runAsking } =
        await decisionInbox();
      const permissionId = await brainGrantOf(fixture, workflowId, reviewer);
      const source = await companySource();
      const leaving = await person("admin");
      const stays = await runAsking(fixture.app, opened);
      // The newer, so first in the inbox and in its check.
      const left = await runAsking(fixture.app, opened + 1000, {
        principal: leaving.userId,
      });
      for (const { runId } of [stays, left]) {
        // oxlint-disable-next-line no-await-in-loop -- one run at a time
        await recalledBy(runId, source, permissionId);
      }
      // No longer a member: they read nothing of the company's.
      await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
        .bind(leaving.userId)
        .run();
      const { items: inbox } = await waitingDecisions(env, reviewer);
      const withheldOf = ({ decisionId }: typeof stays) =>
        inbox.find(({ id }) => id === decisionId)?.withheld ?? "shown";

      expect({
        order: inbox
          .map(({ id }) => id)
          .filter((id) => id === stays.decisionId || id === left.decisionId),
        stays: withheldOf(stays),
        left: withheldOf(left),
      }).toStrictEqual({
        order: [left.decisionId, stays.decisionId],
        stays: "shown",
        left: "revoked",
      });
    });

    it("check the runs of an inbox together: what its check reads and asks of the Brain doesn't grow with how many decisions it lists", async () => {
      const { fixture, workflowId, opened, reviewer, runAsking } =
        await decisionInbox();
      const permissionId = await brainGrantOf(fixture, workflowId, reviewer);
      const source = await companySource();
      /** `count` more runs that recalled `source`, each asking: their decisions. */
      const recalling = async (count: number, from: number) => {
        const decisions: string[] = [];
        for (let at = from; at < from + count; at += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one run at a time
          const asked = await runAsking(fixture.app, opened + at);
          // oxlint-disable-next-line no-await-in-loop -- as it was asked
          await recalledBy(asked.runId, source, permissionId);
          decisions.push(asked.decisionId);
        }
        return decisions;
      };
      const few = await recalling(2, 0);
      const fewCost = await evidenceCostOf(
        async () => await waitingDecisions(env, reviewer)
      );
      const many = [...few, ...(await recalling(10, 100))];
      const manyCost = await evidenceCostOf(
        async () => await waitingDecisions(env, reviewer)
      );
      const { items: inbox } = await waitingDecisions(env, reviewer);

      expect({
        askedTheBrain: fewCost.brainCalls > 0,
        manyCost,
        // Each one checked, and still readable: none withheld.
        shown: many.map(
          (id) => inbox.find((view) => view.id === id)?.withheld ?? false
        ),
      }).toStrictEqual({
        askedTheBrain: true,
        manyCost: fewCost,
        shown: many.map(() => false),
      });
    });

    it("list what waits in the inbox a page of at most 50 at a time, latest first, each once, also those opened at the same moment", async () => {
      const { fixture, workflowId, opened, reviewer, runAsking } =
        await decisionInbox();
      const asked: { at: number; decisionId: string }[] = [];
      // More than two pages (50), opened by the ten at each
      // moment (the last by seven), so each page ends within a moment.
      for (let index = 0; index < 104; index += 1) {
        const at = opened + Math.floor((index + 3) / 10);
        // oxlint-disable-next-line no-await-in-loop -- one run at a time
        const { decisionId } = await runAsking(fixture.app, at);
        asked.push({ at, decisionId });
      }
      const latestFirst = asked
        .toSorted(
          (one, other) =>
            other.at - one.at || (one.decisionId < other.decisionId ? 1 : -1)
        )
        .map(({ decisionId }) => decisionId);
      const pages: DecisionPage[] = [];
      let cursor: string | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page names the next
        const page = await waitingDecisions(env, reviewer, {
          workflow: workflowId,
          ...(cursor === undefined ? {} : { cursor }),
        });
        pages.push(page);
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      const [first] = pages;
      const again = await waitingDecisions(env, reviewer, {
        workflow: workflowId,
        cursor: first?.next,
      });

      expect({
        sizes: pages.map(({ items }) => items.length),
        totals: pages.map(({ total }) => total),
        listed: pages.flatMap(({ items }) => items.map(({ id }) => id)),
        // The same cursor gives the same page.
        again: again.items.map(({ id }) => id),
        notACursor: await outcome(
          waitingDecisions(env, reviewer, { cursor: "the next one" })
        ),
      }).toStrictEqual({
        sizes: [50, 50, 4],
        totals: [104, 104, 104],
        listed: latestFirst,
        again: latestFirst.slice(50, 100),
        notACursor: "decision.not_found",
      });
    });

    it("ask removed members nothing", async () => {
      const { fixture, opened, reviewer, runAsking, ask } =
        await decisionInbox();
      const open = await runAsking(fixture.app, opened);
      const listed = async (who: typeof reviewer) => {
        const page = await ask(who, "decisions", { pagination: {} });
        return (
          z
            .object({
              items: z.array(z.object({ wait: z.object({ id: z.string() }) })),
            })
            .safeParse(page)
            .data?.items.map(({ wait }) => wait.id) ?? page
        );
      };
      const detail = async (who: typeof reviewer, of: typeof open) =>
        await ask(who, "decision", {
          runId: of.runId,
          decisionId: of.decisionId,
        });
      const before = { listed: await listed(reviewer) };
      // The reviewer, removed from the organization: asked nothing more.
      const removed = await env.DB.prepare(
        "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ?2 WHERE id = ?1"
      )
        .bind(reviewer.userId, Date.now())
        .run();

      expect({
        ...before,
        removedWritten: removed.success,
        removedListed: await listed(reviewer),
        removedDetail: await detail(reviewer, open),
      }).toStrictEqual({
        listed: [open.decisionId],
        removedWritten: true,
        removedListed: [],
        removedDetail: "workflow.decision_unavailable",
      });
    });

    it("answer an independent run's decision from the App's page once, after the page's confirmation, and refuse every decision the App may not answer alike", async () => {
      const { fixture, opened, reviewer, outsider, runAsking } =
        await decisionInbox();
      const { app } = fixture;
      // The page's App, at the release its frame runs.
      const page = { app, version: 1 };
      const asked = await runAsking(app, opened);
      const other = await runAsking(app, opened + 1000);
      const elsewhere = await runAsking(`other-${unique()}`, opened + 2000);
      const answer = { approved: true, payload: { comment: "Looks right" } };
      const review = async (
        who: typeof reviewer,
        of: typeof asked
      ): Promise<unknown> =>
        await codeOf(
          async () =>
            await reviewPageDecision(
              env,
              who,
              page,
              of.runId,
              of.decisionId,
              answer
            )
        );
      const refusals = {
        elsewhere: await review(reviewer, elsewhere),
        // Its ID with another run of the App's: never the decision's.
        mismatched: await review(reviewer, {
          runId: other.runId,
          decisionId: asked.decisionId,
        }),
        outsider: await review(outsider, asked),
      };
      const reviewed = await reviewPageDecision(
        env,
        reviewer,
        page,
        asked.runId,
        asked.decisionId,
        answer
      );
      if (reviewed.state !== "review") {
        throw new Error("Nothing to review");
      }
      // The page alone can't answer: only with the page's confirmation.
      const unconfirmed = await codeOf(
        async () =>
          await decidePageRun(
            env,
            reviewer,
            page,
            asked.runId,
            asked.decisionId,
            reviewed.response,
            null
          )
      );
      const { confirmation } = await confirmPageDecision(
        env,
        reviewer,
        page,
        asked.runId,
        asked.decisionId,
        reviewed.decision.revision,
        reviewed.response
      );
      const decided = await decidePageRun(
        env,
        reviewer,
        page,
        asked.runId,
        asked.decisionId,
        reviewed.response,
        confirmation
      );
      // Exactly that answer again is the recorded decision; another isn't.
      const again = await decidePageRun(
        env,
        reviewer,
        page,
        asked.runId,
        asked.decisionId,
        reviewed.response,
        confirmation
      );
      const changed = await codeOf(
        async () =>
          await decidePageRun(
            env,
            reviewer,
            page,
            asked.runId,
            asked.decisionId,
            { approved: false },
            confirmation
          )
      );
      const events = await allEvents();
      const answeredEvent = events.find(
        ({ action, target }) =>
          action === "workflow.decision.approved" &&
          target?.id === asked.decisionId
      );
      const stored = await env.DB.prepare(
        "SELECT status, decided_by AS decidedBy, payload FROM workflow_decisions WHERE id = ?"
      )
        .bind(asked.decisionId)
        .first();
      // Another run's: its page may answer it, until the App no longer
      // binds the workflow.
      const matching = await runAsking(app, opened + 4000);
      const beforeUnbinding = await review(reviewer, matching);
      await publishedUnbound(fixture);

      expect({
        ...refusals,
        unconfirmed,
        decided: decided.status,
        again: again.status,
        changed,
        stored,
        answeredBy: answeredEvent?.detail,
        beforeUnbinding,
        unbound: await review(reviewer, matching),
      }).toMatchObject({
        elsewhere: "decision.not_found",
        mismatched: "decision.not_found",
        outsider: "decision.forbidden",
        unconfirmed: "decision.unconfirmed",
        decided: "approved",
        again: "approved",
        changed: "decision.closed",
        stored: {
          status: "approved",
          decidedBy: reviewer.userId,
          payload: JSON.stringify({ comment: "Looks right" }),
        },
        // Which App's page answered: an independent run names none.
        answeredBy: { via: "page", app },
        beforeUnbinding: "answered",
        unbound: "decision.not_found",
      });
    });

    it("keep one answer of a decision answered from pages at once, or against its deadline, and take none against a changed context or a binding gone", async () => {
      const { fixture, workflowId, opened, reviewer, runAsking } =
        await decisionInbox();
      const { app } = fixture;
      const page = { app, version: 1 };
      const second = await person("admin");
      await env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      )
        .bind(app, second.userId, fixture.owner.userId, Date.now())
        .run();
      const approve = { approved: true, payload: { comment: "Yes" } };
      const reject = { approved: false, payload: { comment: "No" } };

      // Two reviewers answer at once, differently: both confirm before
      // either answers (a barrier), so both confirmed answers reach the
      // final write together. One answer stands.
      const raced = await runAsking(app, opened);
      let confirmed = 0;
      const bothConfirmed = Promise.withResolvers<null>();
      const barrier = async (): Promise<void> => {
        confirmed += 1;
        if (confirmed === 2) {
          bothConfirmed.resolve(null);
        }
        await bothConfirmed.promise;
      };
      const both = await Promise.all([
        answered(reviewer, page, raced, approve, barrier),
        answered(second, page, raced, reject, barrier),
      ]);
      const racedStatus = await statusOf(raced.decisionId);
      const racedEvents = await allEvents();
      const racedAnswers = racedEvents.filter(
        ({ action, target }) =>
          (action === "workflow.decision.approved" ||
            action === "workflow.decision.rejected") &&
          target?.id === raced.decisionId
      ).length;

      // An answer against its run closing it at the deadline, both orders,
      // each landed at the exact point: reviewed and confirmed first, then
      // the close just before the answer's write, or just after it.
      const runOf = (asked: { runId: string }) => ({
        kind: "resource" as const,
        runId: asked.runId,
        workflow: workflowId,
        version: 1,
      });
      const closedFirst = await runAsking(app, opened + 1000);
      let closedBefore: { answered: boolean } | undefined;
      const lateAnswer = await answered(
        reviewer,
        page,
        closedFirst,
        approve,
        async () => {
          closedBefore = await decisionOutcome(
            env,
            runOf(closedFirst),
            closedFirst.decisionId,
            true
          );
        }
      );
      const answeredFirst = await runAsking(app, opened + 1500);
      const intime = await answered(reviewer, page, answeredFirst, approve);
      const closedAfter = await decisionOutcome(
        env,
        runOf(answeredFirst),
        answeredFirst.decisionId,
        true
      );
      const deadline = {
        closedFirst: {
          answer: lateAnswer,
          status: await statusOf(closedFirst.decisionId),
          answered: closedBefore?.answered,
        },
        answeredFirst: {
          answer: intime,
          status: await statusOf(answeredFirst.decisionId),
          answered: closedAfter.answered,
        },
      };

      // The context changes between the confirmation and the answer.
      const changed = await runAsking(app, opened + 2000);
      const conflict = await answered(
        reviewer,
        page,
        changed,
        approve,
        async () => {
          await env.DB.prepare(
            "UPDATE workflow_decisions SET description = 'Approve this larger invoice?' WHERE id = ?"
          )
            .bind(changed.decisionId)
            .run();
        }
      );
      const changedStatus = await statusOf(changed.decisionId);
      // Asked again, against the context as it is: it takes the answer.
      const reviewedAgain = await answered(reviewer, page, changed, approve);
      // Its acknowledgement lost, the page asks once more: the recorded
      // answer, never a second one.
      const askedTwice = await answered(reviewer, page, changed, approve);
      const events = await allEvents();
      const answers = events.filter(
        ({ action, target }) =>
          action.startsWith("workflow.decision.") &&
          ["approved", "rejected"].some((end) => action.endsWith(end)) &&
          target?.id === changed.decisionId
      ).length;

      // The App unbinds the workflow between the confirmation and the answer.
      const unbound = await runAsking(app, opened + 3000);
      const gone = await answered(
        reviewer,
        page,
        unbound,
        approve,
        async () => {
          await publishedUnbound(fixture);
        }
      );

      const winners = both.filter(
        (became) => became === "approved" || became === "rejected"
      );
      expect({
        // Exactly one answered; the other found it closed.
        oneStands: winners.length === 1 && both.includes("decision.closed"),
        racedMatches: racedStatus === winners[0],
        racedAnswers,
        // The answer and the close agree on how it ended, either way.
        deadline,
        conflict,
        changedStatus,
        reviewedAgain,
        askedTwice,
        answers,
        gone,
        unboundStatus: await statusOf(unbound.decisionId),
      }).toStrictEqual({
        oneStands: true,
        racedMatches: true,
        racedAnswers: 1,
        deadline: {
          closedFirst: {
            answer: "decision.closed",
            status: "timed_out",
            answered: false,
          },
          answeredFirst: {
            answer: "approved",
            status: "approved",
            answered: true,
          },
        },
        conflict: "decision.conflict",
        changedStatus: "open",
        reviewedAgain: "approved",
        askedTwice: "approved",
        answers: 1,
        gone: "decision.not_found",
        unboundStatus: "open",
      });
    });

    it("let a reviewer watch the run a decision asks them about, its decisions to them alone and no control, until it no longer asks them", async () => {
      const { fixture, opened, reviewer, starter, outsider, runAsking } =
        await decisionInbox();
      const { app } = fixture;
      const workflow = { name: "workflows.review" };
      /**
       * `who`'s snapshot of run `runId` through the reference's `run`
       * query, as `useWorkflow` reads it (null for a run they may not
       * see), or the code it was refused with.
       */
      const watched = async (
        who: Parameters<typeof callAppFunction>[1],
        runId: string,
        on: Env = env
      ): Promise<unknown> => {
        const { result } = await callPageFunction(
          on,
          who,
          await admitCall(on, who, app),
          queryCall(workflow, "run", { runId }),
          Date.now() + 30_000
        );
        return answerOf(result);
      };
      const shownTo = async (who: typeof reviewer, runId: string) => {
        const snapshot = await watched(who, runId);
        const parsed = z
          .looseObject({
            waits: z.array(z.looseObject({ kind: z.string() })),
            control: z.looseObject({}),
          })
          .safeParse(snapshot);
        return parsed.success
          ? {
              fields: Object.keys(parsed.data).toSorted(),
              waits: parsed.data.waits.map(({ kind, canRespond }) => ({
                kind,
                canRespond,
              })),
              control: parsed.data.control,
            }
          : snapshot;
      };
      const asked = await runAsking(app, opened);
      // A control asked of it by the reviewer: refused, as for no run.
      const cancelled = await callPageFunction(
        env,
        reviewer,
        await admitCall(env, reviewer, app),
        controlCommand(workflow, "cancel", asked.runId, "0".repeat(32)),
        Date.now() + 30_000
      );
      const before = {
        reviewer: await shownTo(reviewer, asked.runId),
        outsider: await watched(outsider, asked.runId),
        cancel: answerOf(cancelled.result),
      };
      // Each way a decision stops asking the reviewer: answered, closed at
      // its deadline, or asked of someone else.
      const answeredRun = await runAsking(app, opened + 1000);
      const closedRun = await runAsking(app, opened + 2000);
      const reassignedRun = await runAsking(app, opened + 3000);
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE workflow_decisions SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?"
        ).bind(starter.userId, Date.now(), answeredRun.decisionId),
        env.DB.prepare(
          "UPDATE workflow_decisions SET status = 'timed_out' WHERE id = ?"
        ).bind(closedRun.decisionId),
        env.DB.prepare(
          "UPDATE workflow_decisions SET deciders = ? WHERE id = ?"
        ).bind(`person:${outsider.userId}`, reassignedRun.decisionId),
      ]);
      // A run that ends between the read that admits the reviewer and the
      // read of what it is: they see neither its output nor its error.
      const endingRun = await runAsking(app, opened + 4000);
      const racing = {
        ...env,
        DB: endsRunAfterAdmission(env.DB, endingRun.runId),
      };
      const ending = await watched(reviewer, endingRun.runId, racing);
      const stopped = {
        answered: await watched(reviewer, answeredRun.runId),
        closed: await watched(reviewer, closedRun.runId),
        reassigned: await watched(reviewer, reassignedRun.runId),
      };

      expect({
        ...before,
        ...stopped,
        ending,
      }).toStrictEqual({
        reviewer: {
          // Who the run is, its status, its waits and no control: nothing
          // of its outcome (what it returned, why it failed, what it rolls
          // back after), however the snapshot grows.
          fields: [
            "control",
            "finishedAt",
            "manifestHash",
            "runId",
            "startedAt",
            "status",
            "waits",
            "workflowId",
            "workflowVersion",
          ],
          // No engine runs these rows' run, so it waits on nothing the
          // engine lists (run-waits.ts); a real run's decision wait, as a
          // reviewer and its starter see it, is page-typed-workflows'.
          waits: [],
          control: {
            canPause: false,
            canResume: false,
            canCancel: false,
            pendingControl: null,
          },
        },
        // Not seen, as a run that doesn't exist: no snapshot at all.
        outsider: null,
        cancel: "workflow.run_unavailable",
        ending: null,
        answered: null,
        closed: null,
        reassigned: null,
      });
    });

    it("go on once with a page's answer whose wake is lost while the run is down, the answer given again recording nothing twice", async () => {
      const { fixture, workflowId } = await boundApp();
      const { app, owner } = fixture;
      const admin = await person("admin");
      const reviewer = await person("admin");
      await approveBinding(
        env,
        admin,
        { type: "workflow", id: workflowId },
        {
          alias: "approval",
          target: { kind: "decision", deciders: ["role:admin"] },
          reviewed: { version: 1 },
        }
      );
      const release = await seal(fixture);
      await makeLive(env, owner, app, 1);
      const asked = await requestPermission(
        env,
        owner,
        {
          subject: { type: "app", appId: app },
          object: { type: "workflow", workflowId },
          actions: ["start"],
          binding: "REVIEW",
        },
        {
          app: async (named, role) => await appFor(env, owner, named, role),
          resource: async (ref, needed) => {
            await requireResourceRole(env, owner, ref, needed);
          },
        }
      );
      await grantPermission(env, admin, asked.id, {
        version: release.manifest.resourceVersion,
      });
      // The App's page starts a run on the real engine, as its owner.
      const { result } = await callPageFunction(
        env,
        owner,
        await admitCall(env, owner, app),
        startCommand(
          { name: "workflows.review" },
          { amount: 5 },
          "1".repeat(32)
        ),
        Date.now() + 30_000
      );
      const { runId } = z.object({ runId: z.string() }).parse(answerOf(result));
      const decisionId = await vi.waitFor(
        async () => {
          const row = await env.DB.prepare(
            "SELECT id FROM workflow_decisions WHERE resource_run_id = ? AND status <> 'prepared'"
          )
            .bind(runId)
            .first<{ id: string }>();
          if (row === null) {
            throw new Error("No decision yet");
          }
          return row.id;
        },
        { timeout: 20_000, interval: 100 }
      );
      const page = { app, version: 1 };
      const answer = { approved: true, payload: { comment: "Looks right" } };
      const reviewed = await reviewPageDecision(
        env,
        reviewer,
        page,
        runId,
        decisionId,
        answer
      );
      if (reviewed.state !== "review") {
        throw new Error("Nothing to review");
      }
      const { confirmation } = await confirmPageDecision(
        env,
        reviewer,
        page,
        runId,
        decisionId,
        reviewed.decision.revision,
        reviewed.response
      );
      const decide = async (response: unknown) =>
        await codeOf(async () => {
          const decided = await decidePageRun(
            env,
            reviewer,
            page,
            runId,
            decisionId,
            response,
            confirmation
          );
          return decided.status;
        });
      // Waiting on the engine for its wake, as the engine reports it: its
      // look at the decision (`:decision:reached`) done, it heard no
      // answer. Stopped before that look, it would read the answer as it
      // resumes and need no wake.
      {
        using waits = await runInstance(runId).subscribe({
          filter: ["wait_started"],
        });
        const { done } = await waits.next();
        if (done === true) {
          throw new Error(`Run ${runId} ended before it waited`);
        }
      }
      // Killed while it waits, and the engine unreachable as the page's
      // answer comes in: the answer is recorded, and the wake it owes is
      // lost.
      await stopRun(runId);
      const first = await whileEngineRefuses(
        (method) => method === "sendEvent",
        async () => await decide(reviewed.response)
      );
      // The page sends the same answer again, as after an acknowledgement
      // that never came: the decision already taken. Another finds it
      // closed.
      const again = await decide(reviewed.response);
      const other = await decide({ ...reviewed.response, approved: false });
      // The repair sends the wake while the run is down; it takes it once,
      // back up.
      await repairWakes(env, new Date(Date.now() + 60_000));
      await resumed(runId);
      const ended = await vi.waitFor(
        async () => {
          const run = await resourceRunFor(env, owner, workflowId, runId);
          expect(run.status).toBe("completed");
          return run.status === "completed"
            ? { status: run.status, output: run.result }
            : { status: run.status };
        },
        { timeout: 30_000, interval: 100 }
      );
      const events = await allEvents();

      expect({
        first,
        again,
        other,
        ended,
        decisions: await env.DB.prepare(
          "SELECT status, decided_by AS decidedBy FROM workflow_decisions WHERE resource_run_id = ?"
        )
          .bind(runId)
          .all()
          .then(({ results }) => results),
        preparations: events.filter(
          ({ action, target }) =>
            action === "workflow.decision.prepared" && target?.id === decisionId
        ).length,
        approvals: events.filter(
          ({ action, target }) =>
            action === "workflow.decision.approved" && target?.id === decisionId
        ).length,
        receipts: events
          .filter(
            ({ action, target, detail }) =>
              action === "workflow.run.called" &&
              target?.id === runId &&
              detail?.call === "grasp.decision"
          )
          .map(({ detail }) => detail?.outcome),
      }).toStrictEqual({
        first: "answered",
        again: "answered",
        other: "decision.closed",
        ended: { status: "completed", output: { status: "done" } },
        decisions: [{ status: "approved", decidedBy: reviewer.userId }],
        preparations: 1,
        approvals: 1,
        receipts: ["prepared", "answered"],
      });
    });

    it("answer from a page a decision of whichever version of the bound workflow a run is of, as its inbox lists them", async () => {
      const { fixture, opened, reviewer, runAsking } = await decisionInbox();
      const { app } = fixture;
      // A run of version 2, though the release was sealed with version 1:
      // a binding follows its workflow's live version, and a run of any
      // version of it is the App's.
      const unsealed = await runAsking(app, opened, { version: 2 });

      await expect(
        codeOf(
          async () =>
            await reviewPageDecision(
              env,
              reviewer,
              { app, version: 1 },
              unsealed.runId,
              unsealed.decisionId,
              { approved: true, payload: { comment: "Fine" } }
            )
        )
      ).resolves.toBe("answered");
    });

    it("say a run's decision wait is answerable only by whom it asks", async () => {
      const { fixture, opened, reviewer, starter, outsider, runAsking } =
        await decisionInbox();
      const asked = await runAsking(fixture.app, opened);
      const decisionWait = {
        kind: "decision",
        id: asked.decisionId,
        taskId: "ask",
        key: "approval",
        title: "ask",
        openedAt: opened,
        deadline: opened + 86_400_000,
        canRespond: false,
      };
      // A timer beside it, which nothing of this changes.
      const timer = { kind: "timer", id: "wait-1", purpose: "sleep" };
      const respond = async (
        viewer: Parameters<typeof withRespond>[3]
      ): Promise<unknown[]> => {
        const waits = await withRespond(
          env,
          asked.runId,
          [decisionWait, timer],
          viewer
        );
        return waits.map(
          (wait) =>
            z.object({ canRespond: z.boolean() }).safeParse(wait).data
              ?.canRespond
        );
      };
      const shown = {
        reviewer: await respond({
          userId: reviewer.userId,
        }),
        starter: await respond({
          userId: starter.userId,
        }),
        outsider: await respond({
          userId: outsider.userId,
        }),
      };
      await env.DB.prepare(
        "UPDATE workflow_decisions SET status = 'approved' WHERE id = ?"
      )
        .bind(asked.decisionId)
        .run();

      expect({
        ...shown,
        answered: await respond({
          userId: reviewer.userId,
        }),
      }).toStrictEqual({
        reviewer: [true, undefined],
        starter: [false, undefined],
        outsider: [false, undefined],
        answered: [false, undefined],
      });
    });

    it("type a draft's pages from the App's own declaration, bound or not, and fail a page's type check on a decision it doesn't declare", async () => {
      const { fixture } = await boundApp();
      /**
       * The errors of the draft's pages as its gate builds them, once its
       * owner saved the page reading `key` into it.
       */
      const draftErrors = async (key: string) => {
        const { builds } = await savedVerdict(fixture.app, fixture.owner, {
          "src/routes/index.tsx": pageOf(key),
        });
        return builds.pages.diagnostics
          .filter(({ severity }) => severity === "error")
          .map(({ file, line, message }) => `${file}:${line}: ${message}`);
      };
      const bound = await draftErrors("approval");
      const missing = await draftErrors("missing");
      await publishedUnbound(fixture);
      const unbound = await draftErrors("approval");

      expect({
        bound,
        missing: missing.some((message) => message.includes("missing")),
        unbound,
      }).toStrictEqual({ bound: [], missing: true, unbound: [] });
    });

    it("seal the events a page sends, and the event waits on them as typed waits", async () => {
      const fixture = await eventApp();
      const release = await seal(fixture);
      const references = await sealedText(release, generatedPaths.api);
      const sealedFiles = await versionFiles(env, fixture.app, 1);
      const sealed = declaredWorkflows(release.app, release.workflows).find(
        ({ alias }) => alias === "review"
      );

      expect({
        events: sealed?.events,
        listens: sealed?.listens,
        typedWait: references.includes(
          'WorkflowEventWait<"awaitJob", WorkflowEventReference<"workflows.review", "jobEvents", { jobId: string }>>'
        ),
        page: await pageErrors(
          fixture,
          await withReferencesFrom(
            sealedFiles,
            async () => await versionManifest(env, fixture.app, 1, sealedFiles)
          )
        ),
      }).toStrictEqual({
        events: {
          jobEvents: {
            type: "grasp.job.completed",
            data: v.object({ jobId: v.string() }).descriptor,
          },
        },
        listens: { awaitJob: ["jobEvents"] },
        typedWait: true,
        page: [],
      });
    });

    it("read the catalog contracts their decisions name, more of them than one statement binds values", async () => {
      const admin = await person("admin");
      const contract = canonicalJson({
        kind: "decision",
        input: JSON.stringify(context.descriptor),
        response: JSON.stringify(value.descriptor),
      });
      const fingerprint = await sha256Hex(contract);
      const keys = Array.from(
        { length: 120 },
        (_, index) => `many-${unique()}-${index}`
      );
      await env.DB.batch(
        keys.map((key) =>
          env.DB.prepare(
            "INSERT INTO workflow_catalog_contracts (key, kind, contract, fingerprint, published_by, published_at) VALUES (?, 'decision', ?, ?, ?, ?)"
          ).bind(key, contract, fingerprint, admin.userId, Date.now())
        )
      );

      const resolved = await resolveCatalogKeys(env, keys);

      expect(resolved.size).toBe(120);
    });
  }
);
