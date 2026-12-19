import { brainOf } from "@grasp-os/brain-next/contract";
import { v } from "@grasp-os/runtime/app";
import { brainCatalog } from "@grasp-os/runtime/brain";
import { readDefinition } from "@grasp-os/runtime/definition";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import {
  appIdSchema,
  permissionIdSchema,
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  WorkflowCandidateRun,
  WorkflowResourceRun,
} from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { appsReadableBy } from "../src/app-access.ts";
import { callAppFunction } from "../src/app-functions.ts";
import { addMember, listMembers, removeMember } from "../src/app-members.ts";
import { sourcesOf, unreadableTeamsBy } from "../src/app-provenance.ts";
import type { Release } from "../src/app-releases.ts";
import { removeApp } from "../src/app-removal.ts";
import { resetAppData } from "../src/app-schema.ts";
import { updateApp } from "../src/app-settings.ts";
import { setArchived } from "../src/app-status.ts";
import { appFor } from "../src/apps.ts";
import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { teamsOf } from "../src/auth/identity.ts";
import { approveBinding } from "../src/binding-approvals.ts";
import {
  addSource,
  eraseSource,
  recallAs,
  recallPassagesAs,
  recalledTokens,
  rememberAs,
  workBrain,
} from "../src/brain-next.ts";
import type { SourceReaders, SourceRef } from "../src/brain-next.ts";
import {
  entitiesCallFor,
  recallFor,
  skillsCallFor,
  whoKnowsFor,
} from "../src/brain-recall.ts";
import { producersOf, relayHandOvers } from "../src/brain-sources.ts";
import { uploadToBrain } from "../src/brain-uploads.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import { permissionsOpenTo } from "../src/permissions-open.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import { createTriggerResource } from "../src/trigger-resources.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import {
  candidateRunFor,
  startCandidateRun,
} from "../src/workflows/candidate-runs.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  says,
  returnedOf,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import { allEvents } from "./audit-events.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { failingAuditLog } from "./failing-audit-log.ts";
import { makeLive } from "./live-version.ts";
import { appWith, person, seal } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// The one recall code reaches (GRA-1731, and GRA-1842 for an App's grant
// naming teams; the threat models are on the issues): an App's action (`ctx.brain.recall`), a workflow's step
// (`ctx.brain.<alias>.recall`) and a chat's code (`tools.brainRecall`)
// send the same request and get the same pack, from core's
// brain-recall.ts. How it can fail, and what each test holds it to:
// 1. Code without the grant to read the Brain recalls: a declaration or
//    a workflow's step with no active grant gets nothing, and a revoked
//    grant stops the next recall. A chat's agent needs none (GRA-2203).
// 2. What an App or a workflow recalls reaches someone who couldn't read
//    it at the source: it may end up in App data, a run's output, a
//    decision or an App a run writes to, which any member may read. So it
//    recalls only what everyone in the company may read, whoever calls:
//    never a team's note, never anyone's own. A chat's code recalls as its
//    person's teams, never their own: what it gets stays in their chat.
// 3. An App's grant names teams: its recall reads, of those, the teams
//    the person it acts for is in, and the App is shared with, and
//    answers, only people in all of them, so what it saved of a team's
//    text reaches nobody outside that team (but its owner and admins,
//    who manage it whatever it read). A rename breaks nothing; only an
//    App's grant names teams.
// 4. The surfaces drift apart: the same passage must keep its citation
//    across callers. A private memory belongs in the person's search alone.
// 5. Untrusted input reaches the Brain, or a refusal or the audit log
//    carries the question: each is refused in the same fixed words, and
//    the audit event says who, for whom and how many, never what.
// The leak harness (brain-next-leaks.test.ts) probes the same recall
// with marked sources, every way it answers.

/** Signing people in, sealing and granting can be slow on CI. */
const setUpTime = { timeout: 90_000 };

type Member = Awaited<ReturnType<typeof person>>;

const rolesOf = (by: Identity) => ({
  app: async (named: string, role: "user" | "builder") =>
    await appFor(env, by, named, role),
  resource: async (
    ref: Parameters<typeof requireResourceRole>[2],
    needed: Parameters<typeof requireResourceRole>[3]
  ) => {
    await requireResourceRole(env, by, ref, needed);
  },
});

/** A permission `by` asks for and `admin` grants, for App `version` if any. */
const granted = async (
  by: Identity,
  admin: Identity,
  request: PermissionRequest,
  version: number | null = null
): Promise<string> => {
  const asked = await requestPermission(env, by, request, rolesOf(by));
  await grantPermission(env, admin, asked.id, { version });
  return asked.id;
};

/**
 * The Brain's grant for `subject`, as an admin gives it, reaching `teams`
 * too when given.
 */
const brainGrant = (
  subject: PermissionRequest["subject"],
  teams?: string[]
): PermissionRequest => ({
  subject,
  object: { type: "platform", ...(teams === undefined ? {} : { teams }) },
  actions: ["brain"],
  binding: `BRAIN_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
});

/** A version as `passedOn` names it: its source's id, shortened, and its number. */
const versionKey = (id: string, version: number): string =>
  `${id.slice(0, 8)} v${version}`;

/**
 * The versions everyone in the company may read now, by their source's id:
 * each `forEveryone` and upload for everyone the test adds, until the test
 * ends (`companysUntilDone`) or core adds
 * the source again for other readers (narrowed: no version of it is the
 * company's then) or erases it (`addSourceNoLongerEveryones`,
 * `eraseSourceNoLongerEveryones` below). What code's recall as the company
 * may find by meaning, and nothing else.
 */
const everyonesVersions = new Map<string, string>();

/** Whether `key` (`versionKey`) is a version everyone may read now. */
const isEveryones = (key: string): boolean =>
  [...everyonesVersions.values()].includes(key);

/**
 * Core's `addSource`, which every call in this file goes through: a
 * source of everyone's added again for other readers is no longer
 * everyone's (`everyonesVersions`).
 */
const addSourceNoLongerEveryones = async (
  ...args: Parameters<typeof addSource>
): Promise<void> => {
  everyonesVersions.delete(args[1].source.id);
  await addSource(...args);
};

/**
 * Core's `eraseSource`, which every call in this file goes through: an
 * erased source is no one's (`everyonesVersions`).
 */
const eraseSourceNoLongerEveryones = async (
  ...args: Parameters<typeof eraseSource>
): Promise<void> => {
  everyonesVersions.delete(args[1].source.id);
  await eraseSource(...args);
};

/** A source in the Brain that `readers` may read. */
const added = async (
  text: string,
  readers: SourceReaders,
  producer: "upload" | "claim" = "upload"
): Promise<SourceRef> => {
  const source: SourceRef = { producer, id: crypto.randomUUID() };
  await addSourceNoLongerEveryones(env, {
    source,
    change: crypto.randomUUID(),
    text,
    readers,
  });
  return source;
};

/**
 * `source`, which everyone in the company may read, erased once the test
 * ends unless the test narrowed or erased it itself: what one test makes
 * the whole company's, no later test reads, by words or by meaning.
 */
const companysUntilDone = (source: SourceRef, readers: SourceReaders): void => {
  onTestFinished(async () => {
    if (everyonesVersions.has(source.id)) {
      await eraseSourceNoLongerEveryones(env, {
        source,
        readers,
        reason: "deleted",
      });
    }
  });
};

/**
 * A source everyone in the company may read, added to the shared store
 * as an upload or onboarding source, until the test ends (`companysUntilDone`).
 */
const forEveryone = async (
  text: string,
  producer: "upload" | "kickoff" | "roster" | "claim" = "upload"
): Promise<SourceRef> => {
  const source: SourceRef = { producer, id: crypto.randomUUID() };
  everyonesVersions.set(source.id, versionKey(source.id, 1));
  companysUntilDone(source, { kind: "everyone" });
  await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
    source: `${producer}:${source.id}`,
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group: "company" },
  });
  return source;
};

/**
 * A team's claim from the onboarding's interviews, as core hands one over
 * (onboarding/new-brain.ts): for every member reading as themselves, until
 * the test ends. Standing in the onboarding, as one it gave the Brain
 * does, of no known week: a chat's search hands one over only while it
 * stands there (brain-search.ts `toldStanding`).
 */
const claimed = async (text: string): Promise<SourceRef> => {
  const source = await added(text, { kind: "members" }, "claim");
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec(
      "INSERT INTO brain_claims (source, record, team, kind, text) VALUES (?, ?, ?, 'tool', ?)",
      source.id,
      crypto.randomUUID(),
      crypto.randomUUID(),
      text
    );
  });
  onTestFinished(async () => {
    await eraseSourceNoLongerEveryones(env, {
      source,
      readers: { kind: "members" },
      reason: "deleted",
    });
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.sql.exec(
        "DELETE FROM brain_claims WHERE source = ?",
        source.id
      );
    });
  });
  return source;
};

/** A WebVTT file saying `text`, as a person uploads one. */
const vttFile = (text: string) => ({
  name: "Notes.vtt",
  bytes: new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${text}\n`
  ),
});

/** Runs core's hand-overs to the Brain now, as its clock would. */
const handOver = async (): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
  await workBrain(env, new Date(Date.now() + 60_000), producersOf(env));
};

/** A team of `members`, as core keeps one. */
const teamOf = async (...members: Member[]): Promise<string> => {
  const team = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Payroll', 'organization', ?)"
    ).bind(team, Date.now()),
    ...members.map((member) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, member.userId, Date.now())
    ),
  ]);
  return team;
};

/**
 * Ada and Uma, each with a note of their own and one of a team of theirs,
 * a team's note neither is in, and a note for everyone: each holding
 * `word`, which nothing else does. An App's or a workflow's recall reads
 * the note for everyone alone; a chat's code its person's teams' notes.
 */
/** "read" when `read` answers, else the code it was refused with. */
const readOutcome = async (read: Promise<unknown>) =>
  await read
    .then(() => "read")
    .catch((error: unknown) =>
      error instanceof Error && "code" in error ? error.code : "thrown"
    );

const company = async () => {
  const word = `leave${unique().replaceAll(/\W/gu, "")}`;
  const admin = await person("admin");
  const ada = await person("builder");
  const uma = await person("user");
  const [payroll, adas, umas] = await Promise.all([
    teamOf(admin),
    teamOf(ada),
    teamOf(uma),
  ]);
  await added(`Ada's own note: ask your lead about ${word}.`, {
    kind: "owner",
    personId: ada.userId,
  });
  await added(`Uma's own note: ${word} is booked for May.`, {
    kind: "owner",
    personId: uma.userId,
  });
  const teamNote = await added(`Ada's team: ${word} is planned in March.`, {
    kind: "team",
    teamId: adas,
  });
  await added(`Uma's team: ${word} is planned in June.`, {
    kind: "team",
    teamId: umas,
  });
  await added(`Payroll only: ${word} is paid at the usual rate.`, {
    kind: "team",
    teamId: payroll,
  });
  const everyone = await forEveryone(
    `For everyone: ${word} is in the handbook.`
  );
  return {
    word,
    admin,
    ada,
    uma,
    teams: { payroll, adas, umas },
    sources: { everyone, teamNote },
    everyone: versionKey(everyone.id, 1),
  };
};

/** The request every surface sends here. */
const requestOf = (word: string) => ({
  question: word,
  budget: { tokens: 800 },
});

const packTexts = z.object({ items: z.array(z.object({ text: z.string() })) });

/** The texts of a pack's items. */
const textsOf = (pack: unknown): string[] =>
  packTexts.parse(pack).items.map(({ text }) => text);

const refusal = z.object({ failed: z.unknown() });

// An App.

/**
 * An App whose action recalls what its caller asks, as asked: through its
 * declared permission to read the Brain, or, `declared` false, declaring
 * none (GRA-2218).
 */
const askApp = (declared = true) =>
  testApp(
    {
      tables: {
        notes: {
          fields: { title: "v.string()" },
          access: { read: "owner", write: "owner" },
        },
      },
      bindings: declared ? ['binding.brain({ operations: ["recall"] })'] : [],
    },
    {
      "server/brain.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const ask = action({
  args: { question: v.string(), tokens: v.number(), asOf: v.string().optional() },
  handler: async (ctx, args) =>
    await ctx.brain.recall({
      question: args.question,
      budget: { tokens: args.tokens },
      ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
    }),
});
`,
    }
  );

/** The Ask App, sealed and current; its users `users`. */
const askOf = async (owner: Member, users: Member[], declared = true) => {
  const fixture: Fixture = await appWith(askApp(declared), "Ask", owner);
  const release: Release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  for (const user of users) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    await env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    )
      .bind(fixture.app, user.userId, owner.userId, Date.now())
      .run();
  }
  return { ...fixture, release };
};

/** What `brain.ask` of `app` answers `by`: its pack, or its error's code. */
const askedOf = async (
  app: Awaited<ReturnType<typeof askOf>>,
  by: Member,
  args: { question: string; tokens: number; asOf?: string }
): Promise<unknown> => {
  const fn = app.release.app.functions["brain.ask"];
  if (fn === undefined) {
    throw new Error("No brain.ask");
  }
  const { result }: { result: FunctionResult } = await callAppFunction(
    env,
    by,
    app.app,
    JSON.stringify({ reference: { name: "brain.ask", kind: fn.kind }, args }),
    "workflow"
  );
  return result.ok ? result.value : { failed: result.error.code };
};

// A workflow.

const fixturePassage = (producer: string) => ({
  source: { producer, id: crypto.randomUUID() },
  version: 1,
  position: 0,
  text: "Our leave policy.",
  found: "words",
  whole: true,
});

/** A pack, as a workflow declares what it returns. */
const packDescriptor = {
  kind: "object",
  fields: {
    items: {
      kind: "array",
      item: {
        kind: "object",
        fields: {
          source: {
            kind: "object",
            fields: { producer: { kind: "string" }, id: { kind: "string" } },
          },
          version: { kind: "number" },
          position: { kind: "number" },
          text: { kind: "string" },
          whole: { kind: "boolean" },
          found: { kind: "string" },
        },
      },
    },
    notFound: { kind: "array", item: { kind: "string" } },
    truncated: { kind: "boolean" },
  },
};

/**
 * A workflow of `by`'s that recalls its args' question within its args'
 * budget and returns the pack, its `brain` permission bound by `admin`
 * to a grant of its own; `grant: false` binds none.
 */
/** A step that waits a moment. */
const holdStep = { id: "hold", type: "wait", for: "3 seconds" };

const recallingWorkflow = async (
  by: Member,
  admin: Member,
  {
    hold,
    byDefault = false,
    alias = byDefault ? "brain" : "docs",
  }: { hold?: "before" | "after"; byDefault?: boolean; alias?: string } = {}
) => {
  const key = `brain-${unique()}`;
  await publishCatalogContract(env, admin, { key, kind: "brain" });
  const workflow = await createWorkflowResource(env, by, `recall-${unique()}`);
  // Declaring no permission, it reads by the Brain's own alias (GRA-2228).
  await publishDefinition(
    env,
    by,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: {
        kind: "object",
        fields: { question: { kind: "string" }, tokens: { kind: "number" } },
      },
      returns: packDescriptor,
      result: { $expr: "recalled" },
      ...(byDefault
        ? {}
        : { bindings: { brain: { [alias]: { contract: key } } } }),
      steps: [
        // A pause before the recall or the run's output, for a test to act
        // in.
        ...(hold === "before" ? [holdStep] : []),
        {
          id: "recalled",
          type: "call",
          brain: alias,
          action: "recall",
          args: {
            question: { $expr: "args.question" },
            budget: { tokens: { $expr: "args.tokens" } },
          },
        },
        ...(hold === "after" ? [holdStep] : []),
      ],
    })
  );
  if (byDefault) {
    return { workflow, permissionId: null };
  }
  const permissionId = await granted(
    by,
    admin,
    brainGrant({ type: "workflow", workflowId: workflow.id })
  );
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias,
      target: { kind: "brain", permissionId },
      reviewed: { version: 1 },
    }
  );
  return { workflow, permissionId };
};

/** A run of `id` for `by` on `args`, started: its ID. */
const startedRun = async (
  by: Member,
  id: string,
  args: { question: string; tokens: number }
): Promise<string> => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    id,
    { expected: 1, args, key: unique() }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  return runId;
};

/** How run `runId` of `id` ended: its pack, or its code. */
const endOf = async (
  by: Member,
  id: string,
  runId: string
): Promise<unknown> => {
  const run: WorkflowResourceRun = await vi.waitFor(
    async () => {
      const read = await resourceRunFor(env, by, id, runId);
      expect(read.endedAt).not.toBeNull();
      return read;
    },
    { timeout: 30_000, interval: 100 }
  );
  return run.status === "completed" ? run.result : { failed: run.error?.code };
};

/** How a run of `id` for `by` on `args` ended: its pack, or its code. */
const ranOf = async (
  by: Member,
  id: string,
  args: { question: string; tokens: number }
): Promise<unknown> => {
  let runId: string;
  try {
    runId = await startedRun(by, id, args);
  } catch (error) {
    // Refused before any run: as a run that failed, by its code.
    return { failed: z.object({ code: z.string() }).parse(error).code };
  }
  return await endOf(by, id, runId);
};

// A chat.

/**
 * Code that returns what `tools.brainRecall(request)` answered, or the
 * refusal's text: all a script hears of a refused call.
 */
const recallCode = (request: unknown) =>
  codeStep(
    `try { return await tools.brainRecall(${JSON.stringify(request)}); } catch (error) { return { failed: String(error.message) }; }`
  );

/** The `brain.recall` audit events of `onBehalfOf`, once `count` are kept. */
const recallEvents = async (
  onBehalfOf: string,
  count: number
): Promise<AuditEvent[]> =>
  await vi.waitFor(
    async () => {
      const all = await allEvents();
      const events = all.filter(
        ({ action, detail }) =>
          action === "brain.recall" && detail?.onBehalfOf === onBehalfOf
      );
      expect(events.length).toBeGreaterThanOrEqual(count);
      return events;
    },
    { timeout: 10_000, interval: 50 }
  );

describe("recall, as an App, a workflow and a chat reach it", setUpTime, () => {
  it("keeps citations across callers, adds team passages for chat code and private memories only for personal search", async () => {
    const { word, admin, ada, sources } = await company();
    const statement = `Ada booked ${word} for July.`;
    const { memory } = await rememberAs(env, ada.userId, {
      change: crypto.randomUUID(),
      about: { kind: "project", names: [word] },
      type: "fact",
      statement,
      quote: statement,
    });
    // A team's claim from the interviews: every member reads it, as Ada
    // does in her own chat, but code is never handed one, which it could
    // keep past the claim's fall (GRA-1946).
    const claimNote = `Five of a team said ${word} is planned after the review.`;
    await claimed(claimNote);
    const request = requestOf(word);
    // The App.
    const app = await askOf(ada, []);
    const appGrant = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId: appGrant },
        reviewed: { version: 1 },
      }
    );
    // The workflow.
    const { workflow } = await recallingWorkflow(ada, admin);
    // The same question through code and the model's own search.
    const { stub, chat, ask } = await chatOf(
      ada.userId,
      recallCode(request),
      toolStep("searchBrain", { question: word }),
      says("Done.")
    );
    await ask("What about leave?");
    const [fromCode] = await codeResults(stub, chat.id);
    const results = await toolResults(stub, chat.id);
    const search = results.find(({ tool }) => tool === "searchBrain");

    const fromApp = await askedOf(app, ada, {
      question: request.question,
      tokens: request.budget.tokens,
    });
    const fromRun = await ranOf(ada, workflow.id, {
      question: request.question,
      tokens: request.budget.tokens,
    });
    // Her own search of the Brain, as the person.
    const own = await recallAs(env, ada.userId, {
      question: request.question,
      budget: request.budget,
      personal: true,
    });
    const forEveryoneNote = `For everyone: ${word} is in the handbook.`;
    const teamNote = `Ada's team: ${word} is planned in March.`;
    const appPack = brainCatalog.recall.output.parse(fromApp);
    const chatPack = brainCatalog.recall.output.parse(
      returnedOf(fromCode?.text)
    );
    expect(appPack.items).toMatchObject([
      {
        source: sources.everyone,
        version: 1,
        position: 0,
        text: forEveryoneNote,
      },
    ]);
    // Chat code gets the very same passage and Ada's team note, never her own.
    expect(
      chatPack.items.toSorted((a, b) => a.text.localeCompare(b.text))
    ).toMatchObject([
      { source: sources.teamNote, version: 1, position: 0, text: teamNote },
      ...appPack.items,
    ]);
    expect(returnedOf(search?.text)).toMatchObject({
      evidence: own.items.map(({ source, version, position, text }) => ({
        source: `${source.producer}:${source.id}`,
        version,
        place: position,
        text,
      })),
      memories: [{ memory, statement, said: "you" }],
    });
    expect({
      sameInRun: fromRun,
      own: own.items.map(({ text }) => text).toSorted(),
    }).toStrictEqual({
      // The note for everyone alone: never her team's, though she is in
      // it, nor her own note (GRA-1762), nor anyone else's.
      sameInRun: fromApp,
      // Her own search, as her chat's turn recalls before her question:
      // hers too, the team's claim from the interviews, and never a
      // team's she isn't in.
      own: [
        `Ada's own note: ask your lead about ${word}.`,
        teamNote,
        forEveryoneNote,
        claimNote,
      ].toSorted(),
    });
    // Each audited for her, with what it found counted, never said.
    const events = await recallEvents(ada.userId, 3);
    expect(JSON.stringify(events)).not.toContain(word);
  });

  it("searches what an App asks as written, a single name or a word of thanks alike", async () => {
    const { admin, ada } = await company();
    const tag = `depot${unique().replaceAll(/\W/gu, "")}`;
    const lease = `Dale signs the lease of the ${tag}.`;
    const cards = `Thanks from the ${tag}: the cards arrived.`;
    await forEveryone(lease);
    await forEveryone(cards);
    const app = await askOf(ada, []);
    const grant = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId: grant },
        reviewed: { version: 1 },
      }
    );

    const asked = async (question: string) =>
      textsOf(await askedOf(app, ada, { question, tokens: 4000 }));
    const name = await asked("Dale?");
    const thanks = await asked("Thanks!");

    expect({
      name: name.includes(lease),
      thanks: thanks.includes(cards),
    }).toStrictEqual({ name: true, thanks: true });
  });

  it("finds an upload for everyone at an App's recall, and never one for a team or for its uploader alone", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const team = await teamOf(ada);
    const word = `upload${unique().replaceAll(/\W/gu, "")}`;
    const [everyoneUpload, teamUpload, herUpload] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    // Uploaded as the Sources page uploads, through the producer itself.
    everyonesVersions.set(everyoneUpload, versionKey(everyoneUpload, 1));
    companysUntilDone(
      { producer: "upload", id: everyoneUpload },
      { kind: "everyone" }
    );
    await uploadToBrain(
      env,
      ada,
      vttFile(`For everyone: ${word} is in the handbook.`),
      { kind: "everyone" },
      everyoneUpload
    );
    await uploadToBrain(
      env,
      ada,
      vttFile(`For her team: ${word} is planned in March.`),
      { kind: "team", teamId: team },
      teamUpload
    );
    await uploadToBrain(
      env,
      ada,
      vttFile(`For her alone: ${word} is booked for May.`),
      { kind: "me" },
      herUpload
    );
    const app = await askOf(ada, []);
    const permissionId = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId },
        reviewed: { version: 1 },
      }
    );

    const pack = z
      .object({
        items: z.array(
          z.object({ source: z.object({ id: z.string() }), found: z.string() })
        ),
      })
      .parse(await askedOf(app, ada, { question: word, tokens: 800 }));
    // By its words or exactly: recall also adds passages by meaning alone.
    const found = new Set(
      pack.items.flatMap(({ source, found: how }) =>
        how === "meaning" ? [] : [source.id]
      )
    );

    expect({
      everyoneUpload: found.has(everyoneUpload),
      teamUpload: found.has(teamUpload),
      herUpload: found.has(herUpload),
    }).toStrictEqual({
      everyoneUpload: true,
      teamUpload: false,
      herUpload: false,
    });
  });

  it("answers everyone an App is shared with the same pack of what the whole company may read, admins included", async () => {
    const { word, admin, ada, uma } = await company();
    const app = await askOf(ada, []);
    const permissionId = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId },
        reviewed: { version: 1 },
      }
    );
    // Shared with Uma as its owner shares any App.
    await addMember(env, ada, app.app, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    const asks = { question: word, tokens: 800 };
    const forEveryoneNote = [`For everyone: ${word} is in the handbook.`];
    expect({
      ada: textsOf(await askedOf(app, ada, asks)),
      uma: textsOf(await askedOf(app, uma, asks)),
      admin: textsOf(await askedOf(app, admin, asks)),
    }).toStrictEqual({
      ada: forEveryoneNote,
      uma: forEveryoneNote,
      admin: forEveryoneNote,
    });
  });

  it("answers a run nobody started by hand, which acts for the workflow's owner, only what the whole company may read", async () => {
    const { word, admin, ada } = await company();
    const { workflow } = await recallingWorkflow(ada, admin);
    const trigger = await createTriggerResource(env, ada, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    await granted(ada, admin, {
      subject: {
        type: "trigger",
        triggerId: triggerIdSchema.parse(trigger.id),
      },
      object: {
        type: "workflow",
        workflowId: workflowResourceIdSchema.parse(workflow.id),
      },
      actions: ["start"],
      binding: `START_${unique().toUpperCase().replaceAll(/\W/gu, "_")}`,
    });
    const { runId } = await startWorkflow(
      env,
      { type: "trigger", triggerId: trigger.id },
      workflow.id,
      { expected: 1, args: { question: word, tokens: 800 }, key: unique() }
    );
    if (runId === null) {
      throw new Error("The start admitted no run");
    }
    expect(textsOf(await endOf(ada, workflow.id, runId))).toStrictEqual([
      `For everyone: ${word} is in the handbook.`,
    ]);
  });

  it("recalls nothing without the grant to read the Brain, and stops at the next call once it is revoked", async () => {
    const { word, admin, ada } = await company();
    const asks = { question: word, tokens: 800 };
    // An App whose declaration no admin bound.
    const unbound = await askOf(ada, []);
    // An App bound, then its grant revoked.
    const app = await askOf(ada, []);
    const permissionId = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId },
        reviewed: { version: 1 },
      }
    );
    const before = textsOf(await askedOf(app, ada, asks));
    await revokePermission(env, admin, permissionId);
    // A workflow whose grant is revoked after its binding was approved.
    const run = await recallingWorkflow(ada, admin);
    await revokePermission(env, admin, run.permissionId);
    expect({
      unbound: await askedOf(unbound, ada, asks),
      before: before.length,
      revoked: await askedOf(app, ada, asks),
      run: await ranOf(ada, run.workflow.id, asks),
    }).toStrictEqual({
      unbound: { failed: "permission.unavailable" },
      before: 1,
      revoked: { failed: "permission.unavailable" },
      run: { failed: "workflow.binding_unapproved" },
    });
  });

  it("refuses a request outside the Brain's limits alike in each, saying nothing of it", async () => {
    const { word, admin, ada } = await company();
    const app = await askOf(ada, []);
    const permissionId = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId },
        reviewed: { version: 1 },
      }
    );
    const { workflow } = await recallingWorkflow(ada, admin);
    const tooLong = `${word} `.repeat(2001).slice(0, 2001);
    const asked = [
      { question: word, budget: { tokens: 0 } },
      { question: word, budget: { tokens: 32_001 } },
      { question: tooLong, budget: { tokens: 800 } },
      { question: word, budget: { tokens: 800 }, asOf: `${word} at noon` },
      { question: word, budget: { tokens: 800 }, only: "memories" },
      { question: word, budget: { tokens: 800 }, reader: ada.userId },
    ];
    const { stub, chat, ask } = await chatOf(
      ada.userId,
      ...asked.map((request) => recallCode(request)),
      says("Done.")
    );
    await ask("Go on.");
    const results = await codeResults(stub, chat.id);
    const fromCode = results.map(({ text }) => returnedOf(text));
    const refused = { failed: "permission.invalid_args" };
    expect({
      app: [
        await askedOf(app, ada, { question: word, tokens: 0 }),
        await askedOf(app, ada, { question: word, tokens: 32_001 }),
        await askedOf(app, ada, { question: tooLong, tokens: 800 }),
        await askedOf(app, ada, {
          question: word,
          tokens: 800,
          asOf: `${word} at noon`,
        }),
      ],
      run: await ranOf(ada, workflow.id, { question: word, tokens: 0 }),
      chat: fromCode.map((answer) => refusal.parse(answer).failed),
      said: JSON.stringify(fromCode).includes(word),
    }).toStrictEqual({
      app: [refused, refused, refused, refused],
      run: refused,
      chat: asked.map(
        () => functionErrors.create("permission.invalid_args").message
      ),
      said: false,
    });
  });

  it("refuses what leaves a run once the company may no longer read what it recalled, and lets it through when nothing changed", async () => {
    const { admin, ada } = await company();
    const elsewhere = await teamOf(admin);
    const words = [1, 2, 3].map(
      (at) => `plan${at}${unique().replaceAll(/\W/gu, "")}`
    );
    const [erasedWord = "", keptWord = "", narrowedWord = ""] = words;
    const erased = await forEveryone(
      `Route plan: ${erasedWord} departs at one.`
    );
    const keptText = `Route plan: ${keptWord} departs at two.`;
    await forEveryone(keptText);
    const narrowed = await forEveryone(
      `Route plan: ${narrowedWord} departs at three.`
    );
    const { workflow } = await recallingWorkflow(ada, admin, { hold: "after" });
    const runs = await Promise.all(
      words.map(
        async (question) =>
          await startedRun(ada, workflow.id, { question, tokens: 800 })
      )
    );
    // Each has recalled, and waits before its output.
    await vi.waitFor(
      async () => {
        const pinned = await Promise.all(
          runs.map(
            async (runId) =>
              await env.DB.prepare(
                "SELECT count(*) AS n FROM run_brain_versions WHERE run_id = ?"
              )
                .bind(runId)
                .first<number>("n")
          )
        );
        expect(pinned).toStrictEqual([1, 1, 1]);
      },
      { timeout: 10_000, interval: 50 }
    );
    // The first plan is erased (it was in the shared store, as any
    // source not one person's own is); the third narrowed to a team.
    await eraseSourceNoLongerEveryones(env, {
      source: erased,
      readers: { kind: "none" },
      reason: "deleted",
    });
    await addSourceNoLongerEveryones(env, {
      source: narrowed,
      change: crypto.randomUUID(),
      text: `Route plan: ${narrowedWord} departs at four.`,
      readers: { kind: "team", teamId: elsewhere },
    });
    const [afterErasure, unchanged, afterNarrowing] = await Promise.all(
      runs.map(async (runId) => await endOf(ada, workflow.id, runId))
    );
    expect({
      afterErasure,
      afterNarrowing,
      unchanged: textsOf(unchanged),
    }).toStrictEqual({
      afterErasure: { failed: "brain.revoked" },
      afterNarrowing: { failed: "brain.revoked" },
      unchanged: [keptText],
    });
  });

  it("withholds a finished run's result once the company may no longer read what it recalled, its status and times still shown", async () => {
    const { admin, ada } = await company();
    const elsewhere = await teamOf(admin);
    const words = [1, 2, 3].map(
      (at) => `band${at}${unique().replaceAll(/\W/gu, "")}`
    );
    const [narrowedWord = "", erasedWord = "", keptWord = ""] = words;
    const narrowed = await forEveryone(`Salary band: ${narrowedWord} is 90k.`);
    const erased = await forEveryone(`Salary band: ${erasedWord} is 70k.`);
    const keptText = `Salary band: ${keptWord} is 80k.`;
    await forEveryone(keptText);
    const { workflow } = await recallingWorkflow(ada, admin);
    const runs: string[] = [];
    for (const question of words) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const runId = await startedRun(ada, workflow.id, {
        question,
        tokens: 800,
      });
      // oxlint-disable-next-line no-await-in-loop -- each ends first
      await endOf(ada, workflow.id, runId);
      runs.push(runId);
    }
    // Once they ended: the first plan narrowed to a team, the second erased.
    await addSourceNoLongerEveryones(env, {
      source: narrowed,
      change: crypto.randomUUID(),
      text: `Salary band: ${narrowedWord} is 95k.`,
      readers: { kind: "team", teamId: elsewhere },
    });
    await eraseSourceNoLongerEveryones(env, {
      source: erased,
      readers: { kind: "none" },
      reason: "deleted",
    });
    /** What its person and an admin see of a run's record. */
    const recordOf = async (by: Member, runId: string) => {
      const run = await resourceRunFor(env, by, workflow.id, runId);
      return {
        status: run.status,
        ended: run.endedAt !== null,
        result: run.result === undefined ? null : textsOf(run.result),
        error: run.error?.code ?? null,
      };
    };
    const withheld = {
      status: "completed",
      ended: true,
      result: null,
      error: "brain.revoked",
    };
    expect({
      narrowed: await recordOf(ada, runs[0] ?? ""),
      erased: await recordOf(admin, runs[1] ?? ""),
      unchanged: await recordOf(ada, runs[2] ?? ""),
    }).toStrictEqual({
      narrowed: withheld,
      erased: withheld,
      unchanged: {
        status: "completed",
        ended: true,
        result: [keptText],
        error: null,
      },
    });
  });

  it("hands a run that recalled over to its person's Brain as how it ended alone, so no copy of what it recalled outlives a narrowing or an erasure", async () => {
    const { admin, ada } = await company();
    const elsewhere = await teamOf(admin);
    const [narrowedWord = "", erasedWord = ""] = [1, 2].map(
      (at) => `hand${at}${unique().replaceAll(/\W/gu, "")}`
    );
    const narrowed = await forEveryone(`Salary band: ${narrowedWord} is 90k.`);
    const erased = await forEveryone(`Salary band: ${erasedWord} is 70k.`);
    const { workflow } = await recallingWorkflow(ada, admin);
    for (const question of [narrowedWord, erasedWord]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const runId = await startedRun(ada, workflow.id, {
        question,
        tokens: 800,
      });
      // oxlint-disable-next-line no-await-in-loop -- each ends first
      await endOf(ada, workflow.id, runId);
    }
    /** What Ada's own recall finds of her runs, for `question`. */
    const ofRuns = async (question: string) => {
      const { items } = await recallAs(env, ada.userId, {
        question,
        budget: { tokens: 4000 },
        personal: true,
      });
      return items
        .filter(({ source }) => source.producer === "run")
        .map(({ text }) => text);
    };
    await handOver();
    const handed = await ofRuns("Workflow run completed");
    const before = [await ofRuns(narrowedWord), await ofRuns(erasedWord)];
    await addSourceNoLongerEveryones(env, {
      source: narrowed,
      change: crypto.randomUUID(),
      text: `Salary band: ${narrowedWord} is 95k.`,
      readers: { kind: "team", teamId: elsewhere },
    });
    await eraseSourceNoLongerEveryones(env, {
      source: erased,
      readers: { kind: "none" },
      reason: "deleted",
    });
    await handOver();
    expect({
      // Both runs were handed over, as how they ended.
      handed: handed.length >= 2,
      handedRecalled: handed.some((text) => text.includes("Salary band")),
      before,
      after: [await ofRuns(narrowedWord), await ofRuns(erasedWord)],
    }).toStrictEqual({
      handed: true,
      handedRecalled: false,
      before: [[], []],
      after: [[], []],
    });
  });

  it("withholds what a chat's code recalled from its later requests once its person's teams may no longer read it", async () => {
    const { ada } = await company();
    const team = await teamOf(ada);
    /**
     * Whether a chat whose code recalled a plan of the team's still sends
     * it in its next turn, once `change` changed the plan's source. One
     * chat at a time: the model's replies are the latest chat's.
     */
    const sentAfter = async (
      change: (source: SourceRef, word: string) => Promise<void>
    ): Promise<boolean> => {
      const word = `route${unique().replaceAll(/\W/gu, "")}`;
      const text = `Route plan: ${word} departs at noon.`;
      const source = await added(text, { kind: "team", teamId: team });
      const { ask, provider } = await chatOf(
        ada.userId,
        recallCode(requestOf(word)),
        says("Read it."),
        says("And now.")
      );
      await ask(word);
      await change(source, word);
      const before = provider.requests.length;
      await ask("And now?");
      return JSON.stringify(provider.requests[before]?.body).includes(text);
    };
    expect({
      unchanged: await sentAfter(async () => {
        await Promise.resolve();
      }),
      erased: await sentAfter(async (source) => {
        await eraseSourceNoLongerEveryones(env, {
          source,
          readers: { kind: "team", teamId: team },
          reason: "deleted",
        });
      }),
      // Narrowed to a team she isn't in.
      narrowed: await sentAfter(async (source, word) => {
        await addSourceNoLongerEveryones(env, {
          source,
          change: crypto.randomUUID(),
          text: `Route plan: ${word} departs at one.`,
          readers: { kind: "team", teamId: await teamOf() },
        });
      }),
    }).toStrictEqual({ unchanged: true, erased: false, narrowed: false });
  });

  it("refuses the whole recall before keeping evidence when the store returns a member-only producer", async () => {
    const { word, ada } = await company();
    const { agent, chat, id } = await chatOf(ada.userId);
    // Simulate a claim wrongly indexed with the company's audience.
    await forEveryone(`Team reports ${word}.`, "claim");
    const kept: number[] = [];
    await expect(
      recallFor(
        env,
        {
          authority: authoritySchema.parse({
            subject: agent,
            onBehalfOf: ada.userId,
            mode: "interactive",
          }),
          context: { type: "chat", workspaceId: id, chatId: chat.id },
          permissionId: null,
          actor: { type: "system" },
          keep: (pack) => {
            kept.push(pack.items.length);
          },
        },
        requestOf(word)
      )
    ).rejects.toThrow("The Brain returned a source outside the SDK's reach");
    const [event] = await recallEvents(ada.userId, 1);
    expect({ kept, refused: event?.detail?.refused }).toStrictEqual({
      kept: [],
      refused: "internal.unexpected",
    });
  });

  it("answers nothing when the audit log can't take the recall", async () => {
    const { word, ada } = await company();
    const { agent, chat, id } = await chatOf(ada.userId);
    // The failed append is logged as an error: that's what it is.
    const logged = vi.spyOn(console, "error").mockReturnValue();
    const answered = await recallFor(
      { ...env, AUDIT_LOG: failingAuditLog() },
      {
        authority: authoritySchema.parse({
          subject: agent,
          onBehalfOf: ada.userId,
          mode: "interactive",
        }),
        context: { type: "chat", workspaceId: id, chatId: chat.id },
        permissionId: null,
        actor: { type: "system" },
      },
      requestOf(word)
    )
      .then((pack) => ({ answered: pack.items.length }))
      .catch(() => "refused");
    logged.mockRestore();
    expect(answered).toBe("refused");
  });

  it("asks a chat's agent no grant, only that its person may still act: each read refused while they are suspended", async () => {
    const { word, ada } = await company();
    /** How each read a chat's code makes answers its agent acting for `userId`, with no grant. */
    const answeredFor = async (userId: string) => {
      const { agent, chat, id } = await chatOf(userId);
      const caller = {
        authority: authoritySchema.parse({
          subject: agent,
          onBehalfOf: userId,
          mode: "interactive",
        }),
        context: { type: "chat", workspaceId: id, chatId: chat.id },
        permissionId: null,
        actor: { type: "system" },
      } as const;
      return {
        recall: await readOutcome(recallFor(env, caller, requestOf(word))),
        whoKnows: await readOutcome(
          whoKnowsFor(
            env,
            {
              ...caller,
              keep: async () => {
                await Promise.resolve();
              },
            },
            requestOf(word)
          )
        ),
        entities: await readOutcome(
          entitiesCallFor(env, caller, "entities.find", { name: word })
        ),
        skills: await readOutcome(
          skillsCallFor(env, caller, "skills.select", { task: word })
        ),
      };
    };
    const suspended = await person("user");
    await env.DB.prepare(
      "UPDATE users SET banned = 1, ban_reason = 'directory', banned_at = ? WHERE id = ?"
    )
      .bind(Date.now(), suspended.userId)
      .run();

    expect({
      active: await answeredFor(ada.userId),
      suspended: await answeredFor(suspended.userId),
    }).toStrictEqual({
      active: {
        recall: "read",
        whoKnows: "read",
        entities: "read",
        skills: "read",
      },
      suspended: {
        recall: "permission.unavailable",
        whoKnows: "permission.unavailable",
        entities: "permission.unavailable",
        skills: "permission.unavailable",
      },
    });
  });

  it("gives a run that would keep more than 1,000 recalled versions no pack, refused and audited so", async () => {
    const { word, admin, ada } = await company();
    const { workflow } = await recallingWorkflow(ada, admin, {
      hold: "before",
    });
    const runId = await startedRun(ada, workflow.id, {
      question: word,
      tokens: 800,
    });
    // While it waits, it is made to hold as many as a run may keep.
    await env.DB.prepare(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO run_brain_versions (run_id, producer, source_id, version, permission_id, recorded_at) SELECT ?, 'upload', 'kept-' || i, 1, 'kept', ? FROM n"
    )
      .bind(runId, Date.now())
      .run();
    const ended = await endOf(ada, workflow.id, runId);
    // Once the call's outcome is in the log, kept through the outbox.
    const ofRun = await vi.waitFor(
      async () => {
        const all = await allEvents();
        const kept = all.filter(({ target }) => target?.id === runId);
        expect(
          kept.some(({ detail }) => detail?.outcome === "brain.budget_exceeded")
        ).toBeTruthy();
        return kept;
      },
      { timeout: 10_000, interval: 50 }
    );
    expect({
      // The run fails: its kept versions are no one's to read (they name
      // nothing), so even its failure is held back as revoked.
      ended,
      // The recall's call was refused for the cap, and so was the recall:
      // never audited as answered.
      call: ofRun
        .filter(
          ({ action, detail }) =>
            action === "workflow.run.called" && detail?.call === "grasp.brain"
        )
        .map(({ detail }) => detail?.outcome),
      recall: ofRun
        .filter(({ action }) => action === "brain.recall")
        .map(({ detail }) => detail?.refused ?? "answered"),
    }).toStrictEqual({
      ended: { failed: "brain.revoked" },
      call: ["started", "brain.budget_exceeded"],
      recall: ["brain.budget_exceeded"],
    });
  });
});

// What code recalls, it passes on: into an App's data, a decision, a run's
// output. It holds only what everyone in the company may read, so whoever
// reads it there could read it at the source.

/** Bob's Notes: notes its members read and write, and no Brain. */
const notesApp = () =>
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
import { mutation, query } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string() },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title),
});
`,
    }
  );

/** The stable ID App `app`'s current definition gives function `name`. */
const functionIdOf = async (app: string, name: string): Promise<string> => {
  const row = await env.DB.prepare(
    "SELECT definition FROM app_versions WHERE app_id = ? ORDER BY version DESC LIMIT 1"
  )
    .bind(app)
    .first<{ definition: string }>();
  const { functions } = readDefinition(JSON.parse(row?.definition ?? "null"));
  const found = functions.find((fn) => fn.path === name);
  if (found === undefined) {
    throw new Error(`No function ${name}`);
  }
  return found.id;
};

/** What `name` of `app` answers `by`: its value, or its error's code. */
const calledOf = async (
  app: Fixture & { release: Release },
  by: Member,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> => {
  const fn = app.release.app.functions[name];
  if (fn === undefined) {
    throw new Error(`No ${name}`);
  }
  const { result }: { result: FunctionResult } = await callAppFunction(
    env,
    by,
    app.app,
    JSON.stringify({ reference: { name, kind: fn.kind }, args }),
    "workflow"
  );
  return result.ok ? result.value : { failed: result.error.code };
};

/**
 * What a run's recall handed on: each item as the way it was found and
 * its version (`versionKey`), joined: short, so a pack of every item it
 * may hold stays within a decision's prompt, and a version of any test's
 * passage the run may not read would be in it.
 */
const joinedTexts =
  "recalled.items.map((item) => item.found + ' ' + item.source.id.slice(0, 8) + ' v' + item.version).join(' | ')";

/**
 * `joined` (`joinedTexts`) as what it handed on: the versions found by
 * words or an exact part (which one depends on whether the random word
 * holds two digits), and those found by meaning that everyone may not
 * read: none, for code's recall as the company. That anything comes back
 * by meaning isn't asserted: a test holds no other test's note for
 * everyone (each is erased as its test ends, `companysUntilDone`), and its
 * own is found by its word, so by meaning there is nothing it may get.
 */
const passedOn = (joined: unknown) => {
  const items = (typeof joined === "string" ? joined.split(" | ") : []).map(
    (each) => {
      const [way = "", ...version] = each.split(" ");
      return { way, version: version.join(" ") };
    }
  );
  return {
    byWord: items
      .filter(({ way }) => way === "words" || way === "exact")
      .map(({ version }) => version),
    hiddenByMeaning: items
      .filter(
        ({ way, version }) =>
          way !== "words" && way !== "exact" && !isEveryones(version)
      )
      .map(({ way, version }) => `${way} ${version}`),
  };
};

/**
 * A workflow of `by`'s that recalls its args' question, its `brain`
 * permission bound by `admin` to a grant of its own, then does `then`
 * with what it recalled, under `permissions` beside its Brain's.
 */
const recallingThen = async (
  by: Member,
  admin: Member,
  then: { bindings: Record<string, unknown>; steps: unknown[] }
) => {
  const key = `brain-${unique()}`;
  await publishCatalogContract(env, admin, { key, kind: "brain" });
  const workflow = await createWorkflowResource(env, by, `then-${unique()}`);
  await publishDefinition(
    env,
    by,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: {
        kind: "object",
        fields: { question: { kind: "string" }, tokens: { kind: "number" } },
      },
      bindings: {
        brain: { docs: { contract: key } },
        ...then.bindings,
      },
      steps: [
        {
          id: "recalled",
          type: "call",
          brain: "docs",
          action: "recall",
          args: {
            question: { $expr: "args.question" },
            budget: { tokens: { $expr: "args.tokens" } },
          },
        },
        ...then.steps,
      ],
    })
  );
  const permissionId = await granted(
    by,
    admin,
    brainGrant({ type: "workflow", workflowId: workflow.id })
  );
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "docs",
      target: { kind: "brain", permissionId },
      reviewed: { version: 1 },
    }
  );
  return workflow;
};

describe(
  "an App that declares no permission to read the Brain",
  setUpTime,
  () => {
    it("recalls what everyone in the company may read with no grant, never a team's nor anyone's own, marked from its first read on, a refused one too", async () => {
      const { word, ada } = await company();
      const kickoff = await forEveryone(`Our vision for ${word}.`, "kickoff");
      const roster = await forEveryone(`Teams working on ${word}.`, "roster");
      const app = await askOf(ada, [], false);
      /** Whether the App is marked as having read the Brain by default. */
      const marked = async () =>
        (await env.DB.prepare(
          "SELECT 1 FROM brain_default_reads WHERE subject_type = 'app' AND subject_id = ?"
        )
          .bind(app.app)
          .first()) !== null;
      const before = await marked();
      // Refused by the recall itself, after the mark.
      const refused = await askedOf(app, ada, { question: word, tokens: 0 });
      const afterRefused = await marked();
      const pack = await askedOf(app, ada, { question: word, tokens: 800 });
      const [event] = await recallEvents(ada.userId, 2);

      expect({
        before,
        refused,
        afterRefused,
        texts: textsOf(pack)
          .filter((text) => text.includes(word))
          .toSorted(),
        audited: event?.target,
      }).toStrictEqual({
        before: false,
        refused: { failed: "permission.invalid_args" },
        afterRefused: true,
        texts: [
          `For everyone: ${word} is in the handbook.`,
          `Our vision for ${word}.`,
          `Teams working on ${word}.`,
        ],
        audited: { type: "app", id: app.app },
      });
      const citations = brainCatalog.recall.output
        .parse(pack)
        .items.map(({ source }) => source);
      expect(citations).toContainEqual(kickoff);
      expect(citations).toContainEqual(roster);
    });
  }
);

describe(
  "a workflow that declares no permission to read the Brain",
  setUpTime,
  () => {
    it("recalls what everyone in the company may read by the Brain's alias with no grant, marked first, its result withheld once that is erased", async () => {
      const { word, admin, ada } = await company();
      const erasedWord = `band${unique().replaceAll(/\W/gu, "")}`;
      const erased = await forEveryone(`Salary band: ${erasedWord} is 70k.`);
      const { workflow } = await recallingWorkflow(ada, admin, {
        byDefault: true,
      });
      /** Whether the workflow is marked as having read the Brain by default. */
      const marked = async () =>
        (await env.DB.prepare(
          "SELECT 1 FROM brain_default_reads WHERE subject_type = 'workflow' AND subject_id = ?"
        )
          .bind(workflow.id)
          .first()) !== null;
      const before = await marked();
      const pack = await ranOf(ada, workflow.id, {
        question: word,
        tokens: 800,
      });
      const later = await startedRun(ada, workflow.id, {
        question: erasedWord,
        tokens: 800,
      });
      const recalledLater = await endOf(ada, workflow.id, later);
      await eraseSourceNoLongerEveryones(env, {
        source: erased,
        readers: { kind: "none" },
        reason: "deleted",
      });
      const record = await resourceRunFor(env, ada, workflow.id, later);

      expect({
        before,
        marked: await marked(),
        texts: textsOf(pack).filter((text) => text.includes(word)),
        recalledLater: textsOf(recalledLater).filter((text) =>
          text.includes(erasedWord)
        ),
        withheld: { result: record.result ?? null, error: record.error?.code },
      }).toStrictEqual({
        before: false,
        marked: true,
        texts: [`For everyone: ${word} is in the handbook.`],
        recalledLater: [`Salary band: ${erasedWord} is 70k.`],
        withheld: { result: null, error: "brain.revoked" },
      });
    });

    it("reads through a permission declared under the Brain's alias, never by default: unmarked, its reads pinned under its grant", async () => {
      const { word, admin, ada } = await company();
      const { workflow, permissionId } = await recallingWorkflow(ada, admin, {
        alias: "brain",
      });
      const runId = await startedRun(ada, workflow.id, {
        question: word,
        tokens: 800,
      });
      const pack = await endOf(ada, workflow.id, runId);
      const pins = await env.DB.prepare(
        "SELECT DISTINCT permission_id AS permission FROM run_brain_versions WHERE run_id = ?"
      )
        .bind(runId)
        .all<{ permission: string }>();
      const marked = await env.DB.prepare(
        "SELECT 1 FROM brain_default_reads WHERE subject_type = 'workflow' AND subject_id = ?"
      )
        .bind(workflow.id)
        .first();

      expect({
        texts: textsOf(pack).filter((text) => text.includes(word)),
        pinnedUnder: pins.results.map(({ permission }) => permission),
        marked,
      }).toStrictEqual({
        texts: [`For everyone: ${word} is in the handbook.`],
        pinnedUnder: [permissionId],
        marked: null,
      });
    });

    it("answers a draft's test run of the Brain's alias from its fixtures, as a real run's call", async () => {
      const ada = await person("builder");
      const workflow = await createWorkflowResource(
        env,
        ada,
        `test-${unique()}`
      );
      const { revision } = await workflowDraft(env, ada, workflow.id);
      const saved = await editWorkflowDraft(env, ada, workflow.id, {
        revision,
        source: JSON.stringify({
          $schema: workflowSchemaUrl,
          args: { kind: "object", fields: {} },
          returns: packDescriptor,
          result: { $expr: "recalled" },
          steps: [
            {
              id: "recalled",
              type: "call",
              brain: "brain",
              action: "recall",
              args: { question: "leave", budget: { tokens: 100 } },
            },
          ],
        }),
      });
      const runWith = async (result: unknown) => {
        const { runId } = await startCandidateRun(env, ada, workflow.id, {
          revision: saved.revision,
          args: {},
          fixtures: { brain: { result } },
        });
        const run: WorkflowCandidateRun = await vi.waitFor(
          async () => {
            const read = await candidateRunFor(env, ada, workflow.id, runId);
            if (read.status === "starting" || read.status === "running") {
              throw new Error(`Test run ${runId} is ${read.status}`);
            }
            return read;
          },
          { timeout: 20_000, interval: 100 }
        );
        return run.status === "completed"
          ? { status: run.status, result: run.result }
          : { status: run.status, code: run.error?.code };
      };
      const answer = {
        items: [
          "upload",
          "chat",
          "channel",
          "run",
          "kickoff",
          "roster",
          "connected",
        ].map(fixturePassage),
        notFound: [],
        truncated: false,
      };
      expect(saved.problems).toStrictEqual([]);
      await expect(runWith(answer)).resolves.toStrictEqual({
        status: "completed",
        result: answer,
      });
      await expect(
        runWith({ ...answer, items: [fixturePassage("capture")] })
      ).resolves.toStrictEqual({
        status: "failed",
        code: "workflow.call_invalid",
      });
    });
  }
);

describe("what code recalls, passed on", setUpTime, () => {
  it("reaches a shared App as what everyone in the company may read: never the team text of the person the run was for", async () => {
    const { word, admin, uma, everyone } = await company();
    const bob = await person("builder");
    const ben = await person("user");
    // Bob's Notes, with no Brain, shared with Uma and Ben.
    const fixture: Fixture = await appWith(notesApp(), "Notes", bob);
    const release: Release = await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const notes = { ...fixture, release };
    for (const member of [uma, ben]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await addMember(env, bob, notes.app, {
        type: "person",
        id: member.userId,
        role: "user",
      });
    }
    const create = await functionIdOf(notes.app, "notes.create");
    const workflow = await recallingThen(bob, admin, {
      bindings: {
        apps: {
          notes: { app: notes.app, functions: { [create]: "notes.create" } },
        },
      },
      steps: [
        {
          id: "made",
          type: "call",
          app: "notes",
          function: create,
          args: { title: { $expr: joinedTexts } },
        },
      ],
    });
    await granted(
      bob,
      admin,
      {
        subject: { type: "workflow", workflowId: workflow.id },
        object: { type: "app", appId: notes.app, function: create },
        actions: ["call"],
        binding: `NOTES_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
      },
      1
    );
    await shareWorkflowResource(env, bob, workflow.id, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    // A run for Uma, who is in her team: it recalls, then writes.
    const ran = await ranOf(uma, workflow.id, { question: word, tokens: 800 });
    expect({
      ran: z.object({ failed: z.unknown() }).safeParse(ran).success,
      benReads: z
        .array(z.string())
        .parse(await calledOf(notes, ben, "notes.titles", {}))
        .map(passedOn),
    }).toStrictEqual({
      ran: false,
      // The note for everyone by its word, never the team note; by
      // meaning, only what everyone may read.
      benReads: [{ byWord: [everyone], hiddenByMeaning: [] }],
    });
  });

  it("asks deciders about what everyone in the company may read, never the team text of the person the run was for", async () => {
    const { word, admin, uma, everyone } = await company();
    const bob = await person("builder");
    const reviewer = await person("user");
    const contract = `recalled-review-${unique()}`;
    await publishCatalogContract(env, admin, {
      key: contract,
      kind: "decision",
      input: JSON.stringify(v.object({ amount: v.number() }).descriptor),
      response: JSON.stringify(v.null().descriptor),
    });
    const workflow = await recallingThen(bob, admin, {
      bindings: { decisions: { review: { contract } } },
      steps: [
        {
          id: "asked",
          type: "decide",
          decision: "review",
          recipients: [`person:${reviewer.userId}`],
          prompt: { $expr: joinedTexts },
          input: { amount: 1 },
        },
      ],
    });
    await approveBinding(
      env,
      admin,
      { type: "workflow", id: workflow.id },
      {
        alias: "review",
        target: { kind: "decision", deciders: [`person:${reviewer.userId}`] },
        reviewed: { version: 1 },
      }
    );
    await shareWorkflowResource(env, bob, workflow.id, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    const runId = await startedRun(uma, workflow.id, {
      question: word,
      tokens: 800,
    });
    const asked = await vi.waitFor(
      async () => {
        const row = await env.DB.prepare(
          "SELECT description FROM workflow_decisions WHERE resource_run_id = ?"
        )
          .bind(runId)
          .first<{ description: string }>();
        if (row === null) {
          throw new Error("No decision yet");
        }
        return row.description;
      },
      { timeout: 20_000, interval: 100 }
    );
    expect(passedOn(asked)).toStrictEqual({
      byWord: [everyone],
      hiddenByMeaning: [],
    });
  });
});

/**
 * Keep: an action that recalls its question and saves each item's text
 * as a note its members read, and a query of those notes.
 */
const keepApp = () =>
  testApp(
    {
      tables: {
        notes: {
          fields: { title: "v.string()" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
      bindings: ['binding.brain({ operations: ["recall"] })'],
    },
    {
      "server/keep.ts": `import { v } from "@grasp-os/sdk/app";
import { action, mutation, query } from "@server/_generated/server";

export const save = mutation({
  args: { title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("notes", args);
    return null;
  },
});

export const keep = action({
  args: { question: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const pack = await ctx.brain.recall({ question: args.question, budget: { tokens: 800 } });
    for (const item of pack.items) {
      await ctx.runMutation(save, { title: item.text });
    }
    return pack.items.map((item) => item.text);
  },
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort(),
});
`,
    }
  );

/**
 * `app`'s `brain` declaration bound by `admin` to a grant `owner` asked
 * for, reaching `teams`.
 */
const boundToTeams = async (
  app: Fixture & { release: Release },
  owner: Member,
  admin: Member,
  teams: string[]
): Promise<string> => {
  const permissionId = await granted(
    owner,
    admin,
    brainGrant({ type: "app", appId: app.app }, teams),
    app.release.manifest.resourceVersion
  );
  await approveBinding(
    env,
    admin,
    { type: "app", id: app.app },
    {
      alias: "brain",
      target: { kind: "brain", permissionId },
      reviewed: { version: 1 },
    }
  );
  return permissionId;
};

/** The Keep App of `owner`, sealed and current. */
const keepOf = async (owner: Member) => {
  const fixture: Fixture = await appWith(keepApp(), "Keep", owner);
  const release: Release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  return { ...fixture, release };
};

/** How `run` ended: `done`, or its error's code and details. */
const outcomeOf = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    await run();
    return "done";
  } catch (error) {
    const { code, details } = z
      .object({ code: z.string(), details: z.unknown().optional() })
      .parse(error);
    return { code, details };
  }
};

/**
 * A workflow of `by`'s that calls `name` (its stable ID `fn`) of App
 * `app` and returns its answer, its grant to call it asked for by `by`:
 * the request's outcome (`outcomeOf`) and the workflow.
 */
const callingWorkflow = async (
  by: Member,
  admin: Member,
  app: string,
  fn: string,
  name: string
) => {
  const workflow = await createWorkflowResource(env, by, `calls-${unique()}`);
  await publishDefinition(
    env,
    by,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: { kind: "object", fields: { question: { kind: "string" } } },
      bindings: {
        apps: { keep: { app, functions: { [fn]: name } } },
      },
      steps: [
        { id: "read", type: "call", app: "keep", function: fn, args: {} },
      ],
    })
  );
  const asked = await outcomeOf(
    async () =>
      await granted(
        by,
        admin,
        {
          subject: { type: "workflow", workflowId: workflow.id },
          object: { type: "app", appId: app, function: fn },
          actions: ["call"],
          binding: `KEEP_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
        },
        1
      )
  );
  return { asked, workflow };
};

/** How a run of `id` for `by` ended: its value, or its code. */
const ranOfCalls = async (by: Member, id: string): Promise<unknown> => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    id,
    { expected: 1, args: { question: "any" }, key: unique() }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  return await endOf(by, id, runId);
};

/**
 * Of `answer`, a list of texts, those that carry this test's own `word`,
 * sorted; anything else (a refusal) as it is. Recall also finds what other
 * tests added by meaning, which the reader may read: never this test's to
 * count.
 */
const carrying = (word: string, answer: unknown): unknown =>
  Array.isArray(answer)
    ? answer
        .filter(
          (text): text is string =>
            typeof text === "string" && text.includes(word)
        )
        .toSorted()
    : answer;

/** `member` as a request of theirs is signed in now: their teams now. */
const now = async (member: Member): Promise<Member> => ({
  ...member,
  teams: await teamsOf(env, member.userId),
});

/** `member`, put in `team` as core keeps it. */
const joined = async (team: string, member: Member): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(crypto.randomUUID(), team, member.userId, Date.now())
    .run();
};

describe("an App whose grant names teams", setUpTime, () => {
  it("recalls its grant's team for someone in it, beside the company's, never another team's nor anyone's own, and answers nobody outside the team, an admin included", async () => {
    const { word, admin, ada, teams } = await company();
    const app = await askOf(ada, []);
    // Ada's team: she is in it, the admin isn't.
    await boundToTeams(app, ada, admin, [teams.adas]);
    const asks = { question: word, tokens: 800 };
    expect({
      ada: carrying(word, textsOf(await askedOf(app, await now(ada), asks))),
      admin: await askedOf(app, await now(admin), asks),
    }).toStrictEqual({
      ada: [
        `Ada's team: ${word} is planned in March.`,
        `For everyone: ${word} is in the handbook.`,
      ],
      admin: { failed: "app.unreadable" },
    });
  });

  it("keeps what an action saved of a team's recall from everyone outside that team it is shared with, a rename of the team breaking nothing", async () => {
    const { word, admin, ada, uma, teams } = await company();
    const ben = await person("user");
    await joined(teams.adas, ben);
    const app = await keepOf(ada);
    // What carries this test's word: what else recall finds isn't its to count.
    const own = async (...args: Parameters<typeof calledOf>) =>
      carrying(word, await calledOf(...args));
    await boundToTeams(app, ada, admin, [teams.adas]);
    const share = async (member: Member) =>
      await addMember(env, await now(ada), app.app, {
        type: "person",
        id: member.userId,
        role: "user",
      });
    // Ben is in Ada's team: shared. Uma isn't: refused. Nor is an admin
    // outside it, alike; an admin in it is shared.
    const adminInTeam = await person("admin");
    await joined(teams.adas, adminInTeam);
    await share(ben);
    await share(adminInTeam);
    await expect(share(uma)).rejects.toMatchObject({
      code: "app.share_unreadable",
    });
    await expect(share(admin)).rejects.toMatchObject({
      code: "app.share_unreadable",
    });
    // The team renamed: nothing names it by its name.
    await env.DB.prepare("UPDATE teams SET name = 'Renamed' WHERE id = ?")
      .bind(teams.adas)
      .run();
    // Ben keeps what he recalls: his team's note, and the note for
    // everyone.
    const teamNote = `Ada's team: ${word} is planned in March.`;
    const kept = [
      teamNote,
      `For everyone: ${word} is in the handbook.`,
    ].toSorted();
    expect({
      saved: await own(app, await now(ben), "keep.keep", {
        question: word,
      }),
      benReads: await own(app, await now(ben), "keep.titles", {}),
    }).toStrictEqual({ saved: kept, benReads: kept });
    // Uma shared with anyway (a share that raced the grant): every call
    // refused, so she never reads the team's note Ben saved.
    await env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    )
      .bind(app.app, uma.userId, ada.userId, Date.now())
      .run();
    // Ben leaves the team: from his next call, he is refused too.
    await env.DB.prepare(
      "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
    )
      .bind(teams.adas, ben.userId)
      .run();
    expect({
      umaReads: await own(app, await now(uma), "keep.titles", {}),
      umaKeeps: await own(app, await now(uma), "keep.keep", {
        question: word,
      }),
      benReads: await own(app, await now(ben), "keep.titles", {}),
      adaReads: await own(app, await now(ada), "keep.titles", {}),
    }).toStrictEqual({
      umaReads: { failed: "app.unreadable" },
      umaKeeps: { failed: "app.unreadable" },
      benReads: { failed: "app.unreadable" },
      adaReads: kept,
    });
    // Its owner leaves the team too: she no longer reads it either.
    await env.DB.prepare(
      "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
    )
      .bind(teams.adas, ada.userId)
      .run();
    await expect(
      own(app, await now(ada), "keep.titles", {})
    ).resolves.toStrictEqual({ failed: "app.unreadable" });
  });

  it("closes what an App kept of a team's recall to its owner and an admin outside that team, who still revoke, reset, archive and remove it", async () => {
    const { word, admin, ada, teams } = await company();
    // Carl is in payroll, as the admin is; Ada, who owns Keep, isn't, nor
    // is a second admin.
    const carl = await person("builder");
    await joined(teams.payroll, carl);
    const outsideAdmin = await person("admin");
    const app = await keepOf(ada);
    // What carries this test's word: what else recall finds isn't its to count.
    const own = async (...args: Parameters<typeof calledOf>) =>
      carrying(word, await calledOf(...args));
    await addMember(env, await now(ada), app.app, {
      type: "person",
      id: carl.userId,
      role: "builder",
    });
    const grant = await boundToTeams(app, carl, admin, [teams.payroll]);
    const payrollNote = `Payroll only: ${word} is paid at the usual rate.`;
    const kept = [
      payrollNote,
      `For everyone: ${word} is in the handbook.`,
    ].toSorted();
    expect({
      saved: await own(app, await now(carl), "keep.keep", {
        question: word,
      }),
      carlReads: await own(app, await now(carl), "keep.titles", {}),
      adminReads: await own(app, await now(admin), "keep.titles", {}),
      adaReads: await own(app, await now(ada), "keep.titles", {}),
      adaKeeps: await own(app, await now(ada), "keep.keep", {
        question: word,
      }),
      outsideAdminReads: await calledOf(
        app,
        await now(outsideAdmin),
        "keep.titles",
        {}
      ),
      adaOpens: await outcomeOf(
        async () => await appFor(env, await now(ada), app.app, "user")
      ),
    }).toStrictEqual({
      saved: kept,
      carlReads: kept,
      adminReads: kept,
      adaReads: { failed: "app.unreadable" },
      adaKeeps: { failed: "app.unreadable" },
      outsideAdminReads: { failed: "app.unreadable" },
      adaOpens: { code: "app.unreadable", details: undefined },
    });
    // Managing it reads none of its data: still theirs.
    const name = await env.DB.prepare("SELECT name FROM apps WHERE id = ?")
      .bind(app.app)
      .first<{ name: string }>();
    // Whom it is shared with is theirs to see and take back; renaming it
    // stays closed, as every change of the App does.
    const sharedWith = await listMembers(env, await now(ada), app.app);
    const adminSees = await listMembers(env, await now(outsideAdmin), app.app);
    expect({
      sharedWith: sharedWith.map(({ id }) => id),
      adminSees: adminSees.map(({ id }) => id),
      renamed: await outcomeOf(
        async () =>
          await updateApp(env, await now(ada), app.app, { name: "Renamed" })
      ),
      unshared: await outcomeOf(async () => {
        await removeMember(env, await now(ada), app.app, {
          type: "person",
          id: carl.userId,
        });
      }),
      carlAfter: await own(app, await now(carl), "keep.titles", {}),
    }).toStrictEqual({
      sharedWith: [carl.userId],
      adminSees: [carl.userId],
      renamed: { code: "app.unreadable", details: undefined },
      unshared: "done",
      carlAfter: { failed: "app.not_found" },
    });
    const listed = await permissionsOpenTo(env, await now(outsideAdmin), {
      type: "app",
      appId: app.app,
    });
    expect({
      // The grant is listed to them, to decide, as any App's.
      listed: listed.some(({ id }) => id === grant),
      revoked: await outcomeOf(
        async () => await revokePermission(env, outsideAdmin, grant)
      ),
      reset: await outcomeOf(async () => {
        await resetAppData(env, await now(outsideAdmin), app.app, name?.name);
      }),
      archived: await outcomeOf(
        async () => await setArchived(env, await now(ada), app.app, true)
      ),
      removed: await outcomeOf(async () => {
        await removeApp(env, await now(ada), app.app);
      }),
    }).toStrictEqual({
      listed: true,
      revoked: "done",
      reset: "done",
      archived: "done",
      removed: "done",
    });
  });

  it("names in a grant only teams its requester is in now, refusing a team they aren't in, one that isn't there and another company's alike", async () => {
    const { admin, ada, teams } = await company();
    const app = await askOf(ada, []);
    // Another company's team, Ada among its members.
    const other = crypto.randomUUID();
    const otherTeam = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO organizations (id, name, slug, created_at) VALUES (?, 'Other', ?, ?)"
      ).bind(other, other, Date.now()),
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Theirs', ?, ?)"
      ).bind(otherTeam, other, Date.now()),
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), otherTeam, ada.userId, Date.now()),
    ]);
    const asked = async (team: string) =>
      await outcomeOf(
        async () =>
          await requestPermission(
            env,
            ada,
            brainGrant({ type: "app", appId: app.app }, [teams.adas, team]),
            rolesOf(ada)
          )
      );
    const refused = {
      code: "permission.invalid",
      details: { issues: ["object: Name only teams you are in."] },
    };
    expect({
      notIn: await asked(teams.payroll),
      none: await asked(crypto.randomUUID()),
      otherCompany: await asked(otherTeam),
      own: await outcomeOf(
        async () =>
          await granted(
            ada,
            admin,
            brainGrant({ type: "app", appId: app.app }, [teams.adas]),
            1
          )
      ),
    }).toStrictEqual({
      notIn: refused,
      none: refused,
      otherCompany: refused,
      own: "done",
    });
  });

  it("is never called from a workflow: its grant to a workflow is refused, so is naming teams once a workflow may call it, and so is a call that got past both", async () => {
    const { admin, ada: asCreated, teams } = await company();
    const ada = await now(asCreated);
    const refused = {
      code: "permission.team_brain_workflow",
      details: undefined,
    };
    // A team's Keep: a workflow's grant to call it is refused.
    const scoped = await keepOf(ada);
    await boundToTeams(scoped, ada, admin, [teams.adas]);
    const titles = await functionIdOf(scoped.app, "keep.titles");
    const toScoped = await callingWorkflow(
      ada,
      admin,
      scoped.app,
      titles,
      "keep.titles"
    );
    // A Keep a workflow may call: naming a team for it is refused.
    const called = await keepOf(ada);
    const calledTitles = await functionIdOf(called.app, "keep.titles");
    const toCalled = await callingWorkflow(
      ada,
      admin,
      called.app,
      calledTitles,
      "keep.titles"
    );
    const naming = await outcomeOf(
      async () => await boundToTeams(called, ada, admin, [teams.adas])
    );
    // A team's grant written past both (as no request can): the run's call
    // is refused all the same.
    await env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, granted_by, granted_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', 'TEAM_BRAIN', 'active', ?, ?, ?, ?, ?)"
    )
      .bind(
        crypto.randomUUID(),
        called.app,
        ada.userId,
        Date.now(),
        admin.userId,
        Date.now(),
        JSON.stringify([teams.adas])
      )
      .run();
    expect({
      grantToScoped: toScoped.asked,
      grantToCalled: toCalled.asked,
      naming,
      run: await ranOfCalls(await now(ada), toCalled.workflow.id),
    }).toStrictEqual({
      grantToScoped: refused,
      grantToCalled: "done",
      naming: refused,
      run: { failed: "permission.team_brain_workflow" },
    });
  });

  it("reads a stored teams value no request could make as the team nobody is in, every shape alike: listed so, closing its App, refusing its recall", async () => {
    const { word, admin, ada, teams } = await company();
    const app = await askOf(ada, []);
    const shapes: Record<string, string> = {
      empty: "[]",
      twice: JSON.stringify([teams.adas, teams.adas]),
      tooMany: JSON.stringify(
        Array.from({ length: 1000 }, (_, at) => `team-${at}`)
      ),
      notAnId: "[1]",
      nullInside: JSON.stringify([teams.adas, null]),
      notJson: "not json",
      aString: JSON.stringify(teams.adas),
      aNumber: "5",
      anObject: JSON.stringify({ teams: [teams.adas] }),
    };
    const insert = env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, granted_by, granted_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', ?, 'active', ?, 0, ?, 0, ?)"
    );
    const rows = Object.entries(shapes).map(([name, stored]) => ({
      name,
      stored,
      listedGrant: crypto.randomUUID(),
      // An App of its own, to hold the gate and recall to it alone.
      appId: appIdSchema.parse(`app-${crypto.randomUUID()}`),
      grant: crypto.randomUUID(),
    }));
    await env.DB.batch(
      rows.flatMap(({ name, stored, listedGrant, appId, grant }) => [
        insert.bind(
          listedGrant,
          app.app,
          `TEAMS_${name.toUpperCase()}`,
          ada.userId,
          admin.userId,
          stored
        ),
        insert.bind(grant, appId, "BRAIN", ada.userId, admin.userId, stored),
      ])
    );
    const listed = await permissionsOpenTo(env, await now(admin), {
      type: "app",
      appId: app.app,
    });
    const adaNow = await now(ada);
    const adaTeams = adaNow.teams.map(({ id }) => id);
    const outcomes: Record<string, unknown> = {};
    for (const { name, listedGrant, appId, grant } of rows) {
      // oxlint-disable-next-line no-await-in-loop -- one shape at a time
      const { brainTeams } = await sourcesOf(env, appId);
      const opens =
        unreadableTeamsBy(brainTeams, { teamIds: adaTeams }).length === 0;
      // oxlint-disable-next-line no-await-in-loop -- one shape at a time
      const recalled = await outcomeOf(
        async () =>
          await recallFor(
            env,
            {
              authority: authoritySchema.parse({
                subject: { type: "app", appId },
                onBehalfOf: ada.userId,
                mode: "interactive",
                appVersion: 1,
              }),
              context: { type: "app", appId },
              permissionId: permissionIdSchema.parse(grant),
              actor: { type: "system" },
            },
            requestOf(word)
          )
      );
      outcomes[name] = {
        listedAs: listed.find(({ id }) => id === listedGrant)?.object,
        opens,
        recalled,
      };
    }
    const unreadable = {
      listedAs: { type: "platform", teams: ["*"] },
      opens: false,
      recalled: {
        code: "permission.denied",
        details: { action: "brain" },
      },
    };
    expect(outcomes).toStrictEqual(
      Object.fromEntries(rows.map(({ name }) => [name, unreadable]))
    );
  });

  it("closes only the App whose stored teams don't read as teams, never another's listing", async () => {
    const { ada } = await company();
    const [broken, fine] = await Promise.all([keepOf(ada), askOf(ada, [])]);
    await env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, granted_by, granted_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', 'BROKEN', 'active', ?, ?, ?, ?, '\"not a list\"')"
    )
      .bind(
        crypto.randomUUID(),
        broken.app,
        ada.userId,
        Date.now(),
        ada.userId,
        Date.now()
      )
      .run();
    expect({
      readable: [
        ...(await appsReadableBy(env, await now(ada), [broken.app, fine.app])),
      ],
      brokenOpens: await outcomeOf(
        async () => await appFor(env, await now(ada), broken.app, "user")
      ),
    }).toStrictEqual({
      readable: [fine.app],
      brokenOpens: { code: "app.unreadable", details: undefined },
    });
  });

  it("names teams only on an App's permission to read the Brain", async () => {
    const { admin, ada, teams } = await company();
    const { workflow } = await recallingWorkflow(ada, admin);
    const app = await askOf(ada, []);
    const asked = async (request: PermissionRequest) =>
      await requestPermission(env, ada, request, rolesOf(ada));
    await expect(
      asked(
        brainGrant({ type: "workflow", workflowId: workflow.id }, [teams.adas])
      )
    ).rejects.toMatchObject({ code: "permission.invalid" });
    await expect(
      asked(
        brainGrant({ type: "app", appId: app.app }, [teams.adas, teams.adas])
      )
    ).rejects.toMatchObject({ code: "permission.invalid" });
  });
});

describe("code's recall beside team claims", setUpTime, () => {
  it("answers an App, a workflow and a chat's code exactly as before any team claim, however many match and however small the budget, while the member reads them", async () => {
    const { word, admin, ada } = await company();
    const question = `${word} rota`;
    // A budget that holds one passage: what the company may read for the
    // question, recalled with room to spare and counted as the Brain
    // counts it. Whatever else took a place would show.
    await brainWorkedNow();
    const { items: roomy } = await recallPassagesAs(env, ada.userId, {
      question,
      budget: { tokens: 2000 },
      personal: false,
      company: true,
      teams: [],
    });
    const [onePassage] = roomy;
    if (onePassage === undefined) {
      throw new Error("Nothing the company may read answers the question.");
    }
    const request = {
      question,
      budget: {
        tokens: recalledTokens({
          items: [onePassage],
          memories: [],
          contested: [],
          notFound: [],
          truncated: false,
        }),
      },
    };
    const app = await askOf(ada, []);
    const appGrant = await granted(
      ada,
      admin,
      brainGrant({ type: "app", appId: app.app }),
      app.release.manifest.resourceVersion
    );
    await approveBinding(
      env,
      admin,
      { type: "app", id: app.app },
      {
        alias: "brain",
        target: { kind: "brain", permissionId: appGrant },
        reviewed: { version: 1 },
      }
    );
    const { workflow } = await recallingWorkflow(ada, admin);
    const { stub, chat, ask } = await chatOf(
      ada.userId,
      recallCode(request),
      says("Done."),
      recallCode(request),
      says("Done.")
    );
    const asked = { question: request.question, tokens: request.budget.tokens };
    const codeRecalls = async () => ({
      app: await askedOf(app, ada, asked),
      run: await ranOf(ada, workflow.id, asked),
    });
    await brainWorkedNow();
    const before = await codeRecalls();
    await ask("What about leave?");
    // Claims that match the question better than anything code may read,
    // shorter, newer and many: each would take the one place, change what
    // is not found and whether the budget cut something, if code's recall
    // so much as counted it.
    const claims = Array.from(
      { length: 12 },
      (_, at) => `${word} rota ${at}: five said so.`
    );
    for (const text of claims) {
      // oxlint-disable-next-line no-await-in-loop -- one claim at a time
      await claimed(text);
    }
    // Embedded too, so the search by meaning is asked of them as well.
    await brainWorkedNow();
    const after = await codeRecalls();
    await ask("And now?");
    const [chatBefore, chatAfter] = await codeResults(stub, chat.id);
    const own = await recallAs(env, ada.userId, {
      question: request.question,
      budget: { tokens: 2000 },
      personal: true,
    });
    expect({
      heldBefore: textsOf(before.app).length,
      after,
      chat: returnedOf(chatAfter?.text),
      ownFindsClaims: own.items.some(({ text }) => claims.includes(text)),
    }).toStrictEqual({
      heldBefore: 1,
      after: before,
      chat: returnedOf(chatBefore?.text),
      ownFindsClaims: true,
    });
  });
});
