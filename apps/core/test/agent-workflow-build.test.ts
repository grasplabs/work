import { checkExpression } from "@grasp-os/runtime/check";
import { canonicalText } from "@grasp-os/shared/json";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import {
  brainActions,
  filesActions,
  stepListPaths,
  workflowSchemaUrl,
} from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  buildingApisIn,
  callsInto,
  chatOf,
  codeResults,
  codeStep,
  says,
  returnedOf,
} from "./agent-chat.ts";
import { release, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { workedOf } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  signedIn,
  signedInApi,
  staffPerson,
  unique,
  whoami,
} from "./sign-in.ts";
import { setup as soul } from "./teammate-review.ts";
import {
  checkerDown,
  idleStep,
  olderDefinition,
  publishAs,
} from "./workflow-publishing.ts";

// the `workflowBuild` API and the `workflows` API' independent runs in a chat's
// code: the chat's agent building an independent workflow for its person,
// and following its runs. These tests start from the ways it can fail: the
// agent builds without a permission of its own, or past what its person
// may do (a workflow they have no role in, an App they don't build, any
// workflow for someone who doesn't build); it asks for a permission for
// itself rather than the workflow; a turn creates without end; what it
// changes isn't recorded as its own; and it follows runs it wasn't let to.

const idp = mockIdp();

/**
 * An action a call form of the API's instructions names, as it lists
 * each: its name (a dotted path, `skills.select`), then (past a line
 * break, maybe) its request.
 */
const declaredAction = /`(?<action>[a-z]+(?:\.[a-z]+)*)`\s+\(/gu;

/** A call form of the instructions, `{ <kind>, action, args }`, at a line's start. */
const callForm = /\n +`\{ [a-z]+, (?:action|function),/gu;

/**
 * The actions the declaration's call form `{ <kind>, action, args }`
 * names: those of its clause, up to the next call form.
 */
const declaredActionsOf = (declared: string, kind: string): string[] => {
  const start = declared.indexOf(`\`{ ${kind}, action, args }\``);
  const [next] = declared.slice(start).matchAll(callForm);
  const clause = declared.slice(start, start + (next?.index ?? 0));
  return [...clause.matchAll(declaredAction)].map(
    (match) => match.groups?.action ?? ""
  );
};

/** An example `{ "$expr": "…" }` in the API's instructions. */
const exampleExpression = /"\$expr": "(?<source>[^"\\]*)"/gu;

const returned = (text: string | undefined): unknown =>
  z.unknown().parse(returnedOf(text));

/** Code that makes each call in turn: what it returned, or its message. */
const tryEach = (calls: Record<string, string>, before = ""): string =>
  `${before}
    const tried = async (call) => { try { return await call(); } catch (error) { return error.message; } };
    const results = {};
    ${Object.entries(calls)
      .map(
        ([name, call]) =>
          `results[${JSON.stringify(name)}] = await tried(async () => ${call});`
      )
      .join("\n    ")}
    return results;`;

const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/** A definition that passes and ends with `status`. */
const definitionOf = (status = "done"): string =>
  canonicalText({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status },
    steps: [idleStep],
  });

/**
 * A chat of `role`'s person (a builder unless another is given) answered
 * by `replies`, with an App the builder released, and `grant`: a
 * permission of the agent's own, to read a collection for everyone.
 */
/** A permission's row, as the agent asked for it. */
const rowOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT subject_type, subject_id, status, requested_by FROM permissions WHERE id = ?"
  )
    .bind(id)
    .first();

const setUp = async (
  replies: ProviderReply[],
  role: "builder" | "user" = "builder"
) => {
  const admin = await signedInApi(idp, "admin");
  const builder = await signedInApi(idp, "builder");
  const { id: app } = await builder.api.apps.create({ name: "Ledger" });
  await release(builder, app, { "AGENTS.md": "# Ledger\n" });
  const person = role === "builder" ? builder : await signedInApi(idp, role);
  const chat = await chatOf(person.userId, ...replies);
  return { admin, builder, person, app, chat };
};

const unavailable = workflowResourceErrors.create(
  "workflow.resource_unavailable"
).message;

const workflowBuildCalls = (workflow: string) =>
  tryEach({
    draft: `typeof (await tools.workflowBuildDraft({ workflow: ${JSON.stringify(workflow)} })).revision`,
  });

describe("the agent building an independent workflow", () => {
  it("drafts and test-runs a workflow as its person, recorded as the agent acting for them and as its chat's work, and never publishes it", async () => {
    const name = `summary-${unique()}`;
    const { person, chat } = await setUp([]);
    // Made as Build it makes one, and published once by the person: the
    // agent creates and publishes none.
    const made = await person.api.workflowResources.create(name);
    await publishAs(person, made.id, definitionOf("first"));
    const subject = { kind: "workflow", id: made.id } as const;
    const before = await allEvents(subject);
    const earlier = new Set(before.map(({ id }) => id));
    // A script can't wait: it starts the test run, and a later one reads
    // how it ended.
    const start = `const created = { id: ${JSON.stringify(made.id)} };
      const started = await tools.workflowBuildDraft({ workflow: created.id });
      const saved = await tools.editWorkflow({ workflow: created.id, source: ${JSON.stringify(definitionOf())}, revision: started.revision });
      const { runId } = await tools.workflowBuildStartTest({ workflow: created.id, ...{
        revision: saved.revision,
        args: { who: "Ada" },
        fixtures: {},
      } });
      return { id: created.id, problems: saved.problems, runId };`;
    await fakeProvider(codeStep(start), says("Started."));
    await chat.ask("Build me a summary workflow for Ledger");
    const [started] = await codeResults(chat.stub, chat.chat.id);
    const { runId } = z
      .object({ runId: z.string() })
      .parse(returned(started?.text));
    await vi.waitFor(
      async () => {
        const run = await person.api.workflowResources.candidateRun(
          made.id,
          runId
        );
        expect(["starting", "running"]).not.toContain(run.status);
      },
      { timeout: 20_000, interval: 50 }
    );
    await fakeProvider(
      codeStep(
        `const run = await tools.workflowBuildTestRun({ workflow: ${JSON.stringify(made.id)}, run: ${JSON.stringify(runId)} }); return { status: run.status, result: run.result };`
      ),
      says("Built.")
    );
    await chat.ask("How did its test go?");

    const [result, tested] = await codeResults(chat.stub, chat.chat.id);
    const built = z
      .looseObject({ id: z.string() })
      .parse(returned(result?.text));
    expect({ ...built, test: returned(tested?.text) }).toStrictEqual({
      id: built.id,
      problems: [],
      runId,
      test: { status: "completed", result: { status: "done" } },
    });
    // Its edit is the chat's, whose page carries on in it, waiting in the
    // draft for the person to publish: the workflow's live version is
    // still the person's.
    const draft = await person.api.drafts.get({
      kind: "workflow",
      id: made.id,
    });
    const versions = await person.api.versions.list({
      kind: "workflow",
      id: made.id,
    });
    // Its write names the code step that made it, from the run's own
    // record in the chat's object.
    const checkpoints = await person.api.drafts.checkpoints({
      kind: "workflow",
      id: made.id,
    });
    const written = checkpoints.filter(({ chatId }) => chatId === chat.chat.id);
    // The chat lists it as its work, in that same code step.
    const listed = await workedOf(person.api.chats, chat.chat.id);
    expect({
      changed: draft.changed,
      definitionChanged: draft.definitionChanged,
      versions: versions.length,
      written: written.map(({ callId }) => ({ step: callId !== null })),
      listed: listed.map(({ kind, id, callId }) => ({ kind, id, callId })),
    }).toStrictEqual({
      changed: [],
      definitionChanged: true,
      versions: 1,
      written: [{ step: true }],
      listed: [{ kind: "workflow", id: made.id, callId: written[0]?.callId }],
    });
    // What it changed, each the agent's, acting for the person.
    const events = await vi.waitFor(async () => {
      const all = await allEvents(subject);
      const changes = all.filter(
        ({ id, action, target }) =>
          !earlier.has(id) &&
          action !== "agent.call" &&
          // Made by the person, as Build it makes it.
          action !== "workflow.created" &&
          // A run's own events are the system's, a test run's too.
          !action.startsWith("workflow.run.") &&
          target?.id === built.id
      );
      expect(changes.length).toBeGreaterThan(0);
      return changes;
    });
    const agentActor = {
      type: "agent",
      agentId: chat.agent.agentId,
      onBehalfOf: person.userId,
    };
    expect(
      events
        .filter(({ actor }) => actor.type !== "agent")
        .map(({ action }) => action)
    ).toStrictEqual([]);
    expect(
      new Set(events.map(({ actor }) => JSON.stringify(actor)))
    ).toStrictEqual(new Set([JSON.stringify(agentActor)]));
  });

  it("writes its workflow's draft step after step in one turn, and nothing it does enters the chat's own object", async () => {
    const { person, chat } = await setUp([]);
    const made = await person.api.workflowResources.create(`steps-${unique()}`);
    const writes = 12;
    // Each step reads the draft and writes it over the revision it read:
    // a code run, or the tool that saves a workflow's draft alone.
    const steps = Array.from({ length: writes }, (_, at) =>
      codeStep(`const read = await tools.workflowBuildDraft({ workflow: ${JSON.stringify(made.id)} });
        const saved = await tools.editWorkflow({ workflow: ${JSON.stringify(made.id)}, source: ${JSON.stringify(definitionOf(`step ${String(at)}`))}, revision: read.revision });
        return saved.problems.length;`)
    );
    await fakeProvider(...steps, says("Written."));

    // Each call into the chat's own object through a stub while its turn
    // runs: on Cloudflare, each makes the turn's later calls go deeper.
    const entered = await callsInto(chat.id, chat.chat.id, async () => {
      await chat.ask("Write the workflow step by step.");
    });

    const results = await codeResults(chat.stub, chat.chat.id);
    const draft = await person.api.drafts.get({
      kind: "workflow",
      id: made.id,
    });
    expect({
      problems: results.map(({ text }) => returned(text)),
      revision: draft.revision,
      // The one call that asked, from the chat's Workspace: none from the
      // turn's own code runs or model requests.
      entered,
    }).toStrictEqual({
      problems: Array.from({ length: writes }, () => 0),
      revision: writes,
      entered: ["send"],
    });
  });

  it("test-runs a draft's long wait at once, and reads that it was simulated", async () => {
    const { person, chat } = await setUp([]);
    const made = await person.api.workflowResources.create(`waits-${unique()}`);
    const source = canonicalText({
      ...JSON.parse(definitionOf("waited")),
      steps: [{ id: "hold", type: "wait", for: "3 days" }],
    });
    await fakeProvider(
      codeStep(`const id = ${JSON.stringify(made.id)};
        const { revision: base } = await tools.workflowBuildDraft({ workflow: id });
        const { revision } = await tools.editWorkflow({ workflow: id, source: ${JSON.stringify(source)}, revision: base });
        return await tools.workflowBuildStartTest({ workflow: id, revision, args: { who: "Ada" }, fixtures: {}, simulateWaits: true });`),
      says("Started.")
    );
    await chat.ask("Test the wait");
    const [started] = await codeResults(chat.stub, chat.chat.id);
    const { runId } = z
      .object({ runId: z.string() })
      .parse(returned(started?.text));
    await vi.waitFor(
      async () => {
        const run = await person.api.workflowResources.candidateRun(
          made.id,
          runId
        );
        expect(["starting", "running"]).not.toContain(run.status);
      },
      { timeout: 20_000, interval: 50 }
    );
    await fakeProvider(
      codeStep(
        `const { status, simulatedWaits, result } = await tools.workflowBuildTestRun({ workflow: ${JSON.stringify(made.id)}, run: ${JSON.stringify(runId)} }); return { status, simulatedWaits, result };`
      ),
      says("Done.")
    );
    await chat.ask("How did it go?");
    const [, tested] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(tested?.text)).toStrictEqual({
      status: "completed",
      simulatedWaits: true,
      result: { status: "waited" },
    });
  });

  it("writes and reads a draft whose check can't run as not checked yet, and test-runs it only once checked", async () => {
    const { person, chat } = await setUp([]);
    const made = await person.api.workflowResources.create(`down-${unique()}`);
    // An expression no check has met: only the type checker can check it.
    const source = canonicalText({
      ...JSON.parse(definitionOf()),
      result: { status: { $expr: `args.who + "${unique()}"` } },
    });
    const build = `const id = ${JSON.stringify(made.id)};
      const started = await tools.workflowBuildDraft({ workflow: id });
      const saved = await tools.editWorkflow({ workflow: id, source: ${JSON.stringify(source)}, revision: started.revision });
      const read = await tools.workflowBuildDraft({ workflow: id });
      let test;
      try {
        await tools.workflowBuildStartTest({ workflow: id, ...{ revision: saved.revision, args: { who: "Ada" }, fixtures: {} } });
        test = "started";
      } catch (error) {
        test = error.message;
      }
      return {
        saved: [saved.revision - started.revision, saved.problems.map(({ code }) => code)],
        read: [read.revision === saved.revision, read.source === ${JSON.stringify(source)}, read.problems.map(({ code }) => code)],
        test,
      };`;
    await fakeProvider(codeStep(build), says("It isn't checked yet."));
    const { LOADER: loader } = env;
    env.LOADER = checkerDown(loader);
    try {
      await chat.ask("Write the workflow");
    } finally {
      env.LOADER = loader;
    }

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const checked = await person.api.workflowResources.draft(made.id);
    expect({
      written: returned(result?.text),
      checked: [checked.revision, checked.problems],
    }).toStrictEqual({
      written: {
        saved: [1, ["definition.unchecked"]],
        read: [true, true, ["definition.unchecked"]],
        test: workflowResourceErrors.create("workflow.build_slow").message,
      },
      checked: [1, []],
    });
  });

  it("reads a draft of another format as written, with its format refused, never its live version in its place", async () => {
    const { person, chat } = await setUp([]);
    const made = await person.api.workflowResources.create(`older-${unique()}`);
    const live = definitionOf("live");
    await publishAs(person, made.id, live);
    const { revision } = await person.api.workflowResources.draft(made.id);
    await person.api.workflowResources.edit(made.id, {
      revision,
      source: olderDefinition,
    });
    await fakeProvider(
      codeStep(
        `return await tools.workflowBuildDraft({ workflow: ${JSON.stringify(made.id)} });`
      ),
      says("It needs writing again.")
    );

    await chat.ask("Read the workflow");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const read = z
      .object({
        revision: z.number(),
        source: z.string(),
        problems: z.array(z.object({ code: z.string() })),
        outdated: z.string().optional(),
      })
      .parse(returned(result?.text));
    expect({
      revision: read.revision,
      source: read.source === canonicalText(JSON.parse(olderDefinition)),
      refused: read.problems.some(({ code }) => code === "workflow.version"),
      outdated: read.outdated,
    }).toStrictEqual({
      revision: revision + 1,
      source: true,
      refused: true,
      outdated: undefined,
    });
  });

  it("drafts a model step from the catalog it reads, one step at a time as the canvas does, which publishes as a catalog binding, not code", async () => {
    const name = `expenses-${unique()}`;
    const { admin, person, chat } = await setUp([]);
    const made = await person.api.workflowResources.create(name);
    const judge = `judge-${unique()}`;
    await admin.api.workflowResources.publishContract({
      key: judge,
      kind: "model",
    });
    const soulCalled = async (called: string) => {
      const { teammateId, generation } = await admin.api.teammates.create({
        ...soul,
        name: called,
        key: crypto.randomUUID(),
      });
      return { teammateId, generation };
    };
    const atWork = await soulCalled("Ada");
    const paused = await soulCalled("Bo");
    await admin.api.teammates.update({ ...paused, state: "paused" });
    const definition = JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ claim: { kind: "string" } }),
      returns: objectSchema({ summary: { kind: "string" } }),
      result: { summary: { $expr: "assess.summary" } },
      bindings: { model: { contract: judge } },
      steps: [
        {
          id: "assess",
          type: "generate",
          instructions: "Summarise the expense claim.",
          input: { claim: { $expr: "args.claim" } },
          returns: objectSchema({ summary: { kind: "string" } }),
        },
      ],
    });
    const build = `const catalog = await tools.workflowBuildCatalog();
      const created = { id: ${JSON.stringify(made.id)} };
      const started = await tools.workflowBuildDraft({ workflow: created.id });
      const saved = await tools.editWorkflow({ workflow: created.id, source: ${JSON.stringify(definition)}, revision: started.revision });
      const renamed = await tools.workflowBuildEditStep({ workflow: created.id, operation: {
          kind: "change",
          pointer: "/steps/0",
          step: { ...JSON.parse(saved.source).steps[0], title: "Assess the claim" },
        }, revision: saved.revision });
      const paused = await tools.workflowBuildEditStep({ workflow: created.id, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } }, revision: renamed.revision });
      return {
        catalog: catalog.contracts.filter(({ key }) => key === ${JSON.stringify(judge)}),
        souls: catalog.souls,
        problems: paused.problems,
        steps: JSON.parse(paused.source).steps.map(({ id, title }) => [id, title ?? null]),
        revision: paused.revision,
      };`;
    await fakeProvider(
      codeStep('return await describeNamespace("workflowBuild");'),
      codeStep(build),
      says("Drafted.")
    );

    await chat.ask("Build me a workflow that summarises expense claims");

    // What it read of the API gives each of the format's step types, so
    // a judgement needn't be written as code.
    const [read, result] = await codeResults(chat.stub, chat.chat.id);
    const { instructions: declared } = z
      .looseObject({ instructions: z.string() })
      .parse(returned(read?.text));
    expect(
      Object.keys(stepListPaths).filter(
        (type) => !declared.includes(`\`${type}\`: `)
      )
    ).toStrictEqual([]);
    // And the actions of the run's files and the Brain it teaches are
    // exactly the ones the format takes.
    expect({
      files: declaredActionsOf(declared, "files"),
      brain: declaredActionsOf(declared, "brain"),
    }).toStrictEqual({ files: [...filesActions], brain: [...brainActions] });
    // And each example expression in it is one the format takes, reading
    // the steps its examples name by their IDs.
    const exampleSteps = ["send", "invoice", "extract", "invoiceBody"];
    const examples = [...declared.matchAll(exampleExpression)].map(
      (match) => match.groups?.source ?? ""
    );
    expect(examples.length).toBeGreaterThan(0);
    expect(
      examples.filter(
        (source) =>
          !checkExpression(source, {
            roots: exampleSteps,
          }).ok
      )
    ).toStrictEqual([]);
    const drafted = z
      .looseObject({ revision: z.int() })
      .parse(returned(result?.text));
    // Each step edit's audit says which step it changed, or where it
    // inserted one.
    const defined = await vi.waitFor(async () => {
      const all = await allEvents();
      const calls = all.flatMap(({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chat.chat.id &&
        detail.method === "workflowBuild.editStep"
          ? [
              {
                revision: detail.revision,
                edit: detail.edit,
                pointer: detail.pointer,
                list: detail.list,
                index: detail.index,
              },
            ]
          : []
      );
      if (calls.length !== 2) {
        throw new Error(`${String(calls.length)} step edits audited`);
      }
      return calls.toSorted((a, b) => Number(a.revision) - Number(b.revision));
    });
    // The person publishes what it drafted.
    const subject = { kind: "workflow", id: made.id } as const;
    const live = await person.api.drafts.publish(subject, drafted.revision);
    const version = await person.api.versions.get(subject, live.version);
    expect({
      ...drafted,
      defined,
      bindings:
        "resourceId" in version
          ? version.bindings.map(({ alias, kind, contractId }) => ({
              alias,
              kind,
              contractId,
            }))
          : [],
    }).toStrictEqual({
      catalog: [{ key: judge, kind: "model" }],
      souls: [{ teammateId: atWork.teammateId, name: "Ada", role: soul.role }],
      problems: [],
      steps: [
        ["settle", null],
        ["assess", "Assess the claim"],
      ],
      revision: drafted.revision,
      defined: [
        {
          revision: 2,
          edit: "change",
          pointer: "/steps/0",
          list: undefined,
          index: undefined,
        },
        {
          revision: 3,
          edit: "insert",
          pointer: undefined,
          list: "/steps",
          index: 0,
        },
      ],
      bindings: [{ alias: "ai", kind: "model", contractId: judge }],
    });
  });

  it("builds for a builder with no permission of the agent's own, and nothing for a person who doesn't build", async () => {
    const ungranted = await setUp([]);
    const own = await ungranted.person.api.workflowResources.create(
      `own-${unique()}`
    );
    await fakeProvider(codeStep(workflowBuildCalls(own.id)), says("Read."));
    await ungranted.chat.ask("Work on my workflow");
    const theirs = await ungranted.builder.api.workflowResources.create(
      `theirs-${unique()}`
    );
    // Someone who doesn't build: their turns aren't offered
    // the `workflowBuild` API, and the API itself refuses them all the same,
    // as code a model wrote anyway would reach it.
    const asUser = await setUp([], "user");
    const { workflowBuild } = await buildingApisIn(asUser.chat);
    const forUser = await workflowBuild
      .draft(theirs.id)
      .then(({ revision }) => typeof revision)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : error
      );

    const [read] = await codeResults(
      ungranted.chat.stub,
      ungranted.chat.chat.id
    );
    expect({
      ungranted: returned(read?.text),
      user: { draft: forUser },
    }).toStrictEqual({
      ungranted: { draft: "number" },
      user: { draft: unavailable },
    });
  });

  it("names no Soul to one of Grasp's staff, as anywhere else", async () => {
    const colleague = await signedInApi(idp, "user");
    await colleague.api.teammates.create({ ...soul, key: crypto.randomUUID() });
    const { userId } = await whoami(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const { workflowBuild } = await buildingApisIn(await chatOf(userId));
    const { souls } = await workflowBuild.catalog();

    expect(souls).toStrictEqual([]);
  });

  it("does nothing to a workflow its person has no role in", async () => {
    const { builder, chat } = await setUp([]);
    const other = await signedInApi(idp, "builder");
    const theirs = await other.api.workflowResources.create(
      `theirs-${unique()}`
    );
    const mine = await builder.api.workflowResources.create(`mine-${unique()}`);
    await publishAs(builder, mine.id, definitionOf());
    const id = JSON.stringify(theirs.id);
    const calls = tryEach({
      draft: `await tools.workflowBuildDraft({ workflow: ${id} })`,
      write: `await tools.editWorkflow({ workflow: ${id}, source: "{}", revision: 0 })`,
      define: `await tools.workflowBuildEditStep({ workflow: ${id}, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } }, revision: 0 })`,
      startTest: `await tools.workflowBuildStartTest({ workflow: ${id}, ...{ revision: 1, args: {}, fixtures: {} } })`,
      testRun: `await tools.workflowBuildTestRun({ workflow: ${id}, run: "run-1" })`,
      requestTheirs: `await tools.workflowBuildRequestPermission({ workflow: ${id}, request: { object: { type: "workflow", workflowId: ${JSON.stringify(mine.id)} }, actions: ["start"], binding: "CHILD" } })`,
    });
    await fakeProvider(codeStep(calls), says("No."));

    await chat.ask("Change their workflow");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      results: returned(result?.text),
      // Refused before its turn and step are asked: not the chat's work.
      worked: await workedOf(builder.api.chats, chat.chat.id),
    }).toStrictEqual({
      results: {
        draft: unavailable,
        write: unavailable,
        define: unavailable,
        startTest: unavailable,
        testRun: unavailable,
        requestTheirs: unavailable,
      },
      worked: [],
    });
  });

  it("asks for a permission for the workflow alone, refuses a subject the code names, and grants nothing", async () => {
    const { builder, chat } = await setUp([]);
    const mine = await builder.api.workflowResources.create(`asks-${unique()}`);
    const child = await builder.api.workflowResources.create(
      `child-${unique()}`
    );
    const request = (
      subject: string
    ) => `await tools.workflowBuildRequestPermission({ workflow: ${JSON.stringify(mine.id)}, request: {
        ${subject}
        object: { type: "workflow", workflowId: ${JSON.stringify(child.id)} },
        actions: ["start"],
        binding: "CHILD",
      } })`;
    const calls = tryEach({
      named: request(`subject: ${JSON.stringify(chat.agent)},`),
      requested: request(""),
    });
    await fakeProvider(codeStep(calls), says("Asked."));

    await chat.ask("Ask for what the workflow needs");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const { named, requested } = z
      .object({
        named: z.string(),
        requested: z.object({ id: z.string(), status: z.string() }),
      })
      .parse(returned(result?.text));
    // Behind the boundary, the method itself asks for the workflow alone,
    // whatever subject its request names.
    const { workflowBuild } = await buildingApisIn(chat);
    const direct = await workflowBuild.requestPermission(mine.id, {
      subject: chat.agent,
      object: { type: "workflow", workflowId: child.id },
      actions: ["start"],
      binding: "OTHER",
    });
    const asked = {
      subject_type: "workflow",
      subject_id: mine.id,
      status: "requested",
      requested_by: builder.userId,
    };
    expect({
      named,
      status: requested.status,
      row: await rowOf(requested.id),
      direct: await rowOf(direct.id),
    }).toStrictEqual({
      named:
        "workflowBuildRequestPermission refused its input:\n- /request/subject: unknown field",
      status: "requested",
      row: asked,
      direct: asked,
    });
  });
});

describe("the agent following independent workflows", () => {
  it("lists and follows a workflow's runs only once it may read it, never what a run returned", async () => {
    const { admin, builder, chat } = await setUp([]);
    const flow = await builder.api.workflowResources.create(
      `followed-${unique()}`
    );
    await publishAs(builder, flow.id, definitionOf());
    const { id: run } = await builder.api.workflowResources.start(flow.id, {
      expected: 1,
      args: { who: "Ada" },
      key: `key-${unique()}`,
    });
    const id = JSON.stringify(flow.id);
    const calls = tryEach({
      independent: "(await tools.workflowsIndependent()).map(({ id }) => id)",
      runs: `await tools.workflowsIndependentRuns({ workflow: ${id} })`,
    });
    await fakeProvider(
      codeStep(calls),
      says("Not yet."),
      codeStep(calls),
      says("There.")
    );

    await chat.ask("How is my workflow doing?");
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "workflow", workflowId: flow.id },
      actions: ["read"],
      binding: "FOLLOWED",
    });
    await chat.ask("And now?");

    const [before, after] = await codeResults(chat.stub, chat.chat.id);
    const followed = z
      .object({
        independent: z.array(z.string()),
        runs: z.array(z.record(z.string(), z.unknown())),
      })
      .parse(returned(after?.text));
    expect({
      before: returned(before?.text),
      independent: followed.independent,
      runs: followed.runs.map((listed) => ({
        id: listed.id,
        keys: Object.keys(listed).toSorted(),
      })),
    }).toStrictEqual({
      before: {
        independent: [],
        runs: permissionErrors.create("permission.denied", { action: "read" })
          .message,
      },
      independent: [flow.id],
      runs: [
        {
          id: run,
          keys: [
            "createdAt",
            "endedAt",
            "id",
            "principal",
            "status",
            "version",
            "workflowId",
          ],
        },
      ],
    });
  });
});
