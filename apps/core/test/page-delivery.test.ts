import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema, triggerIdSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { appFunctionPath, pageLimits } from "@grasp-os/shared/pages";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { loadRelease } from "../src/app-releases.ts";
import { findApp } from "../src/apps.ts";
import { callMaxNested } from "../src/call-limits.ts";
import { classifyOutput } from "../src/data-policy-rpc.ts";
import { policyOf } from "../src/data-policy.ts";
import { revokeRelease } from "../src/release-retention.ts";
import { createTriggerResource } from "../src/trigger-resources.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { commitApp, requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { eventsWaiting } from "./outside-fed.ts";
import {
  appModulesOf,
  kitAddressesOf,
  kitFileOf,
  loadFrame,
  modulePartsOf,
  enteredFrame,
  frameApi,
  frameCall,
  frameWatch,
  fromOwnFrame,
  markedBuild,
} from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { calledAs, person as actingAs } from "./sealed-apps.ts";
import { auditedDuring, outcome, signedInApi, unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { definitionOf, ended, endOf, started } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Whether an App's data reaches code, taken from the side of the code that
// wants it. A page core built gets it with nobody's approval, a new build
// of a new version too: it runs sandboxed, with no network, and reaches
// only its App's functions as its viewer. What still keeps the data from
// code: its release revoked, as a call lands, a push or the next call; and
// code core didn't serve (no mark of core's on its document's build, a
// forged one or another App's), refused while the App's data is
// `sensitive`, until an admin classifies it `ordinary`, which a grant to
// the App, or to a workflow, App or trigger whose data it may hold, takes
// back. The sample App runs for real, sealed as each version becomes
// current, and what it holds stands for a client's data. A frame calls its
// functions and follows them live over its own socket at the App's
// address, sending the mark core handed its document; the page asks how
// its build stands (`pages.delivery`) and relays decisions, naming that
// build.

const idp = mockIdp();

const secret = "Acme owes 4,200";

/**
 * How often a held action looks whether the test let it go: each look is
 * one of its nested calls, of which its two marks spend two and a call may
 * make `callMaxNested`. So it gives up, with its own error, before the
 * platform's limit would end it.
 */
const maxLooks = callMaxNested - 2;

/**
 * The longest a held action waits between looks, backed off up to this:
 * time for the test to do what it does meanwhile and let it go. One that
 * nobody will let go (`patient: false`) looks without waiting, so it spends
 * its looks on nested calls alone and ends with its own error long before
 * a page call's 30 seconds, however slow the runner: waited out, its
 * looks would take 24 of them.
 */
const lookCapMs = 400;

// The App, in spec 8's layout and sealed as each version becomes current:
// its notes stand for a client's data. Its actions mark each step they
// take in the store, so the test sees how far one got: what it read, and
// whether it answered. One that is held waits after its read until the
// test lets it go (`<step>: release`, marked once the test has done what
// it does meanwhile), never for a time that a slow runner could outlast.
const functionsCode = `import { AppError, v } from "@grasp-os/sdk";
import { action, mutation, query } from "@server/_generated/server";

const secret = ${JSON.stringify(secret)};

const pause = async (ms: number) => await new Promise((resolve) => setTimeout(resolve, ms));

// Waits until \`released\` says so, looking at most \`maxLooks\` times, each
// look one nested call of the action's: a test that never lets go fails it,
// within the call's nested calls. Between looks it waits for the test to
// do what it does meanwhile, unless it isn't \`patient\`: nobody will let
// it go, so waiting would only spend the call's deadline.
const until = async (released: () => Promise<boolean>, patient = true) => {
  for (let look = 0; look < ${maxLooks}; look += 1) {
    if (await released()) {
      return;
    }
    if (patient) {
      await pause(Math.min(${lookCapMs}, 50 * 2 ** look));
    }
  }
  throw new AppError("notes.never_released", "The test never let this step go.");
};

export const read = query({
  args: {},
  returns: v.array(v.string()),
  handler: async () => [secret],
});

// The notes and every step taken so far: what a live query follows.
export const live = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => [secret, ...(await ctx.db.query("steps").take(100)).map(({ step }) => step)],
});

export const mark = mutation({
  args: { step: v.string().min(1).max(100) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("steps", args);
    return null;
  },
});

// Whether the test let \`step\` go.
export const released = query({
  args: { step: v.string().min(1).max(90) },
  returns: v.boolean(),
  handler: async (ctx, args) =>
    (await ctx.db.query("steps").take(100)).some(({ step }) => step === \`\${args.step}: release\`),
});

// Reads, says so, waits if held, says it answers, then answers what it read.
export const slow = action({
  args: { step: v.string().min(1).max(90), held: v.boolean(), patient: v.boolean().optional() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const notes = [secret];
    await ctx.runMutation(mark, { step: \`\${args.step}: read\` });
    if (args.held) {
      await until(async () => await ctx.runQuery(released, { step: args.step }), args.patient);
    }
    await ctx.runMutation(mark, { step: \`\${args.step}: answered\` });
    return notes;
  },
});

// Reads, says so, waits if held, then answers more than a page takes in one
// call: the answer is refused as too large, by an error in place of it.
export const big = action({
  args: { step: v.string().min(1).max(90), held: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    await ctx.runMutation(mark, { step: \`\${args.step}: read\` });
    if (args.held) {
      await until(async () => await ctx.runQuery(released, { step: args.step }));
    }
    return secret.padEnd(262_084, ".");
  },
});

// Reads, says so, waits if held, then fails with what it read.
export const failing = action({
  args: { step: v.string().min(1).max(90), held: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const note = secret;
    await ctx.runMutation(mark, { step: \`\${args.step}: read\` });
    if (args.held) {
      await until(async () => await ctx.runQuery(released, { step: args.step }));
    }
    throw new AppError("notes.failed", note);
  },
});
`;

const appCode = testApp(
  {
    name: "Notes",
    tables: {
      steps: {
        fields: { step: "v.string().min(1).max(100)" },
        access: { read: "appMembers", write: "appMembers" },
      },
    },
  },
  {
    "server/notes.ts": functionsCode,
  }
);

const pageOf = (
  label: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import { api } from "@server/_generated/api";

function Notes() {
  const notes = useQuery(api.notes.read, {});
  return <Button>${label} {notes?.length ?? 0}</Button>;
}
export const Route = createFileRoute("/")({ component: Notes });
`;

const sampleFiles = withFiles(appCode, {
  "src/routes/index.tsx": pageOf("Notes"),
});

/**
 * A page that imports none of the App's references (`@server/_generated/api`): what it
 * builds to is its own code alone, the same in two Apps.
 */
const plainPageOf = (
  label: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@grasp-os/app-kit/components/button";

function Notes() {
  return <Button>${label}</Button>;
}
export const Route = createFileRoute("/")({ component: Notes });
`;

const personApi = async (role: Role) => await signedInApi(idp, role);

type Person = Awaited<ReturnType<typeof personApi>>;

/** Commits `files` as the App's next version and makes it current. */
const release = async (
  builder: Person,
  app: string,
  files: TestSource
): Promise<number> => {
  const { version } = await commitApp(builder.api, app, files);
  await makeLive(env, await builder.api.whoami(), app, version);
  return version;
};

/** A new App running the sample, whose data is sensitive, as every App's is. */
const sampleApp = async (builder: Person): Promise<string> => {
  const { id } = await builder.api.apps.create({ name: "Notes" });
  await release(builder, id, sampleFiles);
  return id;
};

/** Classifies the App's data as `admin`, under the generation they read now. */
const classifyAs = async (
  admin: Person,
  app: string,
  output: "ordinary" | "sensitive"
): Promise<void> => {
  const { generation } = await admin.api.dataPolicy.read(app);
  await admin.api.dataPolicy.classify(app, output, generation);
};

/**
 * Makes a next version of the App current, with a page more: a frame
 * opened before still runs version 1's build, pinned to it, while the
 * App runs on. Revoking the current release stops the App itself
 * (`version.revoked`); revoking the one a frame runs stops that frame.
 */
const nextVersion = async (builder: Person, app: string): Promise<void> => {
  await release(builder, app, { "src/routes/other.tsx": plainPageOf("Other") });
};

/** Revokes the release of `version` of `app`, as an admin does. */
const revoked = async (app: string, version = 1): Promise<void> => {
  await revokeRelease(
    env,
    await actingAs("admin"),
    { app: appIdSchema.parse(app), version },
    "Leaks data"
  );
};

/**
 * Opens the App's page as `person`, and its frame as the frame's start-up
 * does: the frame, at the App's address, marked with the build it runs.
 */
const openFrame = async (person: Person, app: string): Promise<AppFrame> =>
  await enteredFrame(await person.api.pages.open(app));

/**
 * `person`'s frame at the App's address running code core didn't serve:
 * their cookie, and no mark of core's.
 */
const unmarkedOf = async (person: Person, app: string): Promise<AppFrame> => ({
  ...(await openFrame(person, app)),
  build: undefined,
});

/** `frame` sending `mark` as its build's, as a frame that forged one does. */
const withMark = (frame: AppFrame, mark: string): AppFrame => ({
  ...frame,
  build: mark,
});

/**
 * A call of `contractId` of `app`'s current release, as the page client
 * writes it: the reference with the release's own fingerprint, so a
 * refusal is for who calls and as which build, never for the request.
 */
const requestFor = async (
  app: string,
  contractId: string,
  input: unknown,
  idempotencyKey?: string
): Promise<string> => {
  const id = appIdSchema.parse(app);
  const { currentVersion } = await findApp(env, id);
  if (currentVersion === null) {
    throw new Error("The App has no current version");
  }
  // Its kind as the current release declares it, a query's for a name it
  // doesn't have: a page names a function by its name and kind alone.
  const released = await loadRelease(env, id, currentVersion);
  const kind = released.app.functions[contractId]?.kind ?? "query";
  return JSON.stringify({
    reference: { name: contractId, kind },
    args: input,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
};

/**
 * What `person`'s frame `frame` (none: one running code core didn't
 * serve) gets calling `contractId` of `app` over its socket: the
 * function's result, or the refusal's code thrown, as its runtime rejects
 * it.
 */
const called = async (
  person: Person,
  app: string,
  {
    frame,
    contractId = "notes.read",
    input = {},
    key,
  }: {
    frame?: AppFrame;
    contractId?: string;
    input?: unknown;
    /**
     * The idempotency key a page's session client sends every mutation
     * and action with: an action under one runs in its own invocation
     * (page-calls.ts), checked before it runs and before its
     * answer as an unkeyed call is.
     */
    key?: string;
  } = {}
): Promise<unknown> => {
  const answer = await frameCall(
    frame ?? (await unmarkedOf(person, app)),
    await requestFor(app, contractId, input, key)
  );
  return z.object({ result: z.unknown() }).parse(answer).result;
};

/** What the App holds, as its page gets it. */
const data = { ok: true, value: [secret] };

const pushSchema = z.object({
  result: z.union([
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]),
});

/** What a live query of the App's pushed: its values, and its refusals. */
const follower = () => {
  const values: unknown[] = [];
  const refused: string[] = [];
  const callback = (push: unknown): void => {
    const { result } = pushSchema.parse(push);
    if (result.ok) {
      values.push(result.value);
    } else {
      refused.push(result.error.code);
    }
  };
  return { values, refused, callback };
};

/**
 * A live query's refusal of a revoked release, recorded by whichever
 * check meets it first: its read (`admission`) or the push of what it
 * read (`push`).
 */
const liveRefusal = /^watchQuery\/(?:admission|push): revoked$/u;

/** How long a push may take to arrive, and how often to look. */
const pushWait = { timeout: 20_000, interval: 50 };

/**
 * A live query of the App's notes, from a frame `person` opened (or one
 * running code core didn't serve, `unmarked`), once its first read was
 * pushed: what it is pushed afterwards.
 */
const following = async (person: Person, app: string, unmarked = false) => {
  const frame = unmarked
    ? await unmarkedOf(person, app)
    : await openFrame(person, app);
  const live = follower();
  await frameWatch(
    frame,
    await requestFor(app, "notes.live", {}),
    live.callback
  );
  await vi.waitFor(() => {
    expect(live.values).toStrictEqual([[secret]]);
  }, pushWait);
  return live;
};

/** Whether the App's steps include `step`, read past any page's gate. */
const tookStep = async (
  person: Person,
  app: string,
  step: string
): Promise<boolean> => {
  const result = await calledAs(await person.api.whoami(), app, {
    name: "notes.live",
    kind: "query",
  });
  return result.ok && JSON.stringify(result.value).includes(step);
};

/** Lets the App's held action go on past `step`: the test did what it does meanwhile. */
const letGo = async (
  person: Person,
  app: string,
  step: string
): Promise<void> => {
  const marked = await calledAs(
    await person.api.whoami(),
    app,
    { name: "notes.mark", kind: "mutation" },
    { step: `${step}: release` }
  );
  if (!marked.ok) {
    throw new Error(`The App didn't take the release of ${step}`);
  }
};

/** The refusals among `events`, as what was refused where. */
const refusals = (events: Awaited<ReturnType<typeof auditedDuring>>) =>
  events
    .filter(({ action }) => action === "app.artifact.refused")
    .map(
      ({ detail }) => `${detail.operation}/${detail.stage}: ${detail.reason}`
    );

const failedResult = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string() }),
});

/**
 * What a call failed with, its function's error or a refusal, and whether
 * anything in it carries the App's data.
 */
const failureOf = async (
  call: Promise<unknown>
): Promise<{ code: unknown; carriesData: boolean }> => {
  try {
    const result = await call;
    const failed = failedResult.safeParse(result);
    return {
      code: failed.success ? failed.data.error.code : "ok",
      carriesData: JSON.stringify(result).includes(secret),
    };
  } catch (error) {
    const seen = JSON.stringify({
      error,
      message: error instanceof Error ? error.message : undefined,
    });
    return {
      code:
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : String(error),
      carriesData: seen.includes(secret),
    };
  }
};

/** A workflow of `builder`'s, published with no steps: its ID. */
const workflowOf = async (builder: Person) => {
  const by = await builder.api.whoami();
  const workflow = await createWorkflowResource(env, by, `reach-${unique()}`);
  await publishDefinition(
    env,
    by,
    workflow.id,
    definitionOf({ steps: [idleStep] })
  );
  return workflow.id;
};

/** Grants App `app` `actions` on workflow `workflow`, as an admin does. */
const onWorkflow = async (
  builder: Person,
  app: string,
  workflow: Awaited<ReturnType<typeof workflowOf>>,
  actions: string[]
): Promise<void> => {
  await requestGranted(idp, builder, {
    subject: { type: "app", appId: appIdSchema.parse(app) },
    object: { type: "workflow", workflowId: workflow },
    actions,
    binding: `WORKFLOW_${unique().toUpperCase()}`,
  });
};

/**
 * What each of `apps`' data is now, and what code core didn't serve gets
 * calling it: what the gate (and the link route) decides on.
 */
const gatedNow = async (person: Person, apps: readonly string[]) =>
  await Promise.all(
    apps.map(async (app) => {
      const { output } = await policyOf(env, appIdSchema.parse(app));
      return [output, await outcome(called(person, app))];
    })
  );

/**
 * The Apps `events` classify `sensitive` again, by App ID, with what
 * widened their reach.
 */
const classifiedIn = (events: Awaited<ReturnType<typeof auditedDuring>>) =>
  events
    .filter(({ action }) => action === "app.output.classified")
    .map(
      ({
        target,
        detail: { output: _output, previous: _previous, ...because },
      }) => ({
        app: target?.id ?? "",
        ...because,
      })
    )
    .toSorted((one, other) => one.app.localeCompare(other.app));

/**
 * The sample's next version, with an action that recalls the Brain,
 * declaring no permission to: what it read, counted.
 */
const recallingFiles = {
  "server/brain.ts": `import { v } from "@grasp-os/sdk";
import { action } from "@server/_generated/server";

export const ask = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const pack = await ctx.brain.recall({ question: "What does the company do?", budget: { tokens: 500 } });
    return pack.items.length;
  },
});

// The same read, its outcome sent on as progress before the result.
export const told = action({
  args: {},
  returns: v.null(),
  stream: v.object({ text: v.string() }),
  handler: async (ctx) => {
    const pack = await ctx.brain.recall({ question: "What does the company do?", budget: { tokens: 500 } });
    await ctx.emit({ text: \`recalled \${pack.items.length}\` });
    return null;
  },
});
`,
};

/**
 * Every frame a stream of `app`'s action `name` sends `person`'s frame
 * running code core didn't serve, as it posts it: each frame's type, and
 * its refusal's code if it is one.
 */
const streamedUnmarked = async (
  person: Person,
  app: string,
  name: string
): Promise<string[]> => {
  const response = await fromOwnFrame(
    await unmarkedOf(person, app),
    `${appFunctionPath}/stream`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        reference: { name, kind: "action" },
        args: {},
        idempotencyKey: `stream-${unique()}`,
      }),
    }
  );
  if (!response.ok) {
    const { error } = z
      .object({ error: z.object({ code: z.string() }) })
      .parse(await response.json());
    return [`refused ${error.code}`];
  }
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const frame = z
        .looseObject({
          type: z.string(),
          error: z.object({ code: z.string() }).optional(),
        })
        .parse(JSON.parse(line));
      return frame.error === undefined
        ? frame.type
        : `${frame.type} ${frame.error.code}`;
    });
};

/** A workflow's recall of the Brain by the Brain's own alias. */
const recallStep = {
  id: "recalled",
  type: "call",
  brain: "brain",
  action: "recall",
  args: {
    question: "What does the company do?",
    budget: { tokens: 500 },
  },
};

/** Runs `run` with the clock stopped, which `advance` moves on. */
const atStoppedClock = async <T>(
  run: (advance: (ms: number) => void) => Promise<T>
): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  try {
    return await run((ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
  } finally {
    vi.useRealTimers();
  }
};

describe("page delivery", { timeout: 60_000 }, () => {
  it("serves a made-current version's build and answers its functions, with no admin's approval, a new version's too", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    let firstFrame: AppFrame | undefined;
    let firstAnswer: unknown;
    const events = await auditedDuring(async () => {
      firstFrame = await openFrame(builder, app);
      firstAnswer = await called(builder, app, { frame: firstFrame });
    });
    if (firstFrame === undefined) {
      throw new Error("The page opened");
    }
    // The same build opened again, its frame loaded as a browser does.
    const first = await builder.api.pages.open(app);
    const frame = await loadFrame(first);
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    // A new version whose page is other code: served as it is current.
    await release(builder, app, { "src/routes/index.tsx": pageOf("Send") });
    const second = await builder.api.pages.open(app);

    expect({
      firstAnswer,
      delivery: await builder.api.pages.delivery(app, markedBuild(firstFrame)),
      // The build names the hash of everything the frame runs, as core
      // serves it to the frame: its modules, the kit's it loads, its CSS,
      // built for production. Its modules' imports of each other carry
      // the frame's token as core serves them, which is no part of it.
      markedIsWhatRuns:
        first.artifact === markedBuild(firstFrame).artifact &&
        first.artifact ===
          (await sha256Hex(
            canonicalJson({
              profile: "production",
              code: {
                entry: frame.entry,
                runtime: frame.page.runtime,
                modules: Object.fromEntries(
                  appModulesOf(frame).map((name) => [
                    name,
                    frame.modules[name]?.replaceAll(
                      new URL(frame.page.entry).search,
                      ""
                    ),
                  ])
                ),
                addresses: Object.fromEntries(
                  appModulesOf(frame).map((name) => [
                    name,
                    modulePartsOf(frame.addresses[name] ?? "").hash,
                  ])
                ),
                // An App of no packages: none of their files.
                packages: {},
                packageGraph: null,
                // The kit's files by name, none of them loaded on demand.
                kit: Object.fromEntries(
                  Object.entries(kitAddressesOf(frame)).map(
                    ([name, address]) => [name, kitFileOf(address)]
                  )
                ),
                lazyKit: [],
                css: frame.page.css,
              },
            })
          )),
      second: {
        version: second.version,
        otherBuild: second.artifact !== first.artifact,
        answer: await called(builder, app, {
          frame: await enteredFrame(second),
        }),
      },
      // The frame opened on version 1 is answered by the version current now.
      firstFrameAfter: await called(builder, app, { frame: firstFrame }),
      refused: refusals(events),
    }).toStrictEqual({
      firstAnswer: data,
      delivery: "open",
      markedIsWhatRuns: true,
      second: { version: 2, otherBuild: true, answer: data },
      firstFrameAfter: data,
      refused: [],
    });
  });

  it("answers a frame's calls with the version current now, whatever build it runs from the one before", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const first = await openFrame(builder, app);
    // Version 2 answers `read` with other code.
    await release(builder, app, {
      "server/notes.ts": functionsCode.replace(
        "handler: async () => [secret],",
        'handler: async () => ["version 2"],'
      ),
    });
    const replayed = await called(builder, app, { frame: first });
    // Version 3 takes `read` out of its API, and its page no longer reads it.
    await release(builder, app, {
      "server/notes.ts": functionsCode
        .replace(
          "import { action, mutation, query }",
          "import { action, internalQuery, mutation, query }"
        )
        .replace(
          "export const read = query(",
          "export const read = internalQuery("
        ),
      "src/routes/index.tsx": plainPageOf("Notes"),
    });
    expect({
      replayed,
      gone: await called(builder, app, { frame: first }),
    }).toMatchObject({
      replayed: { ok: true, value: ["version 2"] },
      gone: { ok: false, error: { code: "function.not_found" } },
    });
  });

  it("decides on the build core marked the frame's document with, whatever a frame presents", async () => {
    const builder = await personApi("builder");
    const other = await personApi("builder");
    const shared = await sampleApp(builder);
    const target = await sampleApp(builder);
    await builder.api.apps.members.add(shared, {
      type: "person",
      id: other.userId,
      role: "user",
    });
    const real = await openFrame(builder, shared);
    const mark = real.build ?? "";
    // A mark is `hash.version.mac`.
    const [artifact = "", version = "", mac = ""] = mark.split(".");
    const inTarget = await openFrame(builder, target);

    const forgeries: Record<string, string> = {
      "another App's mark": mark,
      "a served hash, unsigned": `${artifact}.${version}.${"A".repeat(43)}`,
      "a served hash alone": artifact,
      "a made-up hash, with a real MAC": `${"0".repeat(64)}.${version}.${mac}`,
      "a trust flag": "approved",
    };
    const presented: Record<string, unknown> = {};
    for (const [name, forged] of Object.entries(forgeries)) {
      // oxlint-disable-next-line no-await-in-loop -- one forgery at a time
      presented[name] = await outcome(
        called(builder, target, { frame: withMark(inTarget, forged) })
      );
    }
    // Someone else's mark names a build of the same App at the same
    // address, for nobody: it gains them nothing their own doesn't.
    const own = await openFrame(other, shared);
    const borrowed = await called(other, shared, {
      frame: withMark(own, mark),
    });
    const withOwn = [
      await called(other, shared, { frame: own }),
      // Past the gate, to a decision there isn't.
      await outcome(
        other.api.pages.reviewDecision(
          shared,
          markedBuild(own),
          "run-1",
          "review",
          { approved: true }
        )
      ),
    ];
    // A forgery of their own mark names no build, whatever another frame
    // of theirs runs.
    const ownBuild = markedBuild(own);
    const afterForgery = await outcome(
      called(other, shared, {
        frame: withMark(own, `${ownBuild.artifact}.${ownBuild.version}.forged`),
      })
    );
    // The builder's real mark, changed only in the version it was opened
    // on, or in a two-part form that signs no version: neither names a
    // build. (The build a page names to core itself, as it asks how its
    // frame's build stands or relays a decision, is Grasp's own page's
    // word, which no frame's code reaches.)
    const reshaped = {
      "another version, with the real MAC": await outcome(
        called(builder, shared, {
          frame: withMark(real, `${artifact}.${Number(version) + 1}.${mac}`),
        })
      ),
      "the two-part form, with the real MAC": await outcome(
        called(builder, shared, { frame: withMark(real, `${artifact}.${mac}`) })
      ),
    };
    const unchanged = await builder.api.pages.delivery(
      shared,
      markedBuild(real)
    );

    expect({
      presented,
      borrowed,
      withOwn,
      afterForgery,
      reshaped,
      unchanged,
    }).toStrictEqual({
      presented: Object.fromEntries(
        Object.keys(forgeries).map((name) => [name, "page.unreviewed"])
      ),
      borrowed: data,
      withOwn: [data, "decision.not_found"],
      afterForgery: "page.unreviewed",
      reshaped: {
        "another version, with the real MAC": "page.unreviewed",
        "the two-part form, with the real MAC": "page.unreviewed",
      },
      unchanged: "open",
    });
  });

  it("decides a mark only at the address of the App core made it for, the same build served in another", async () => {
    const builder = await personApi("builder");
    const plainApp = async (): Promise<string> => {
      const { id } = await builder.api.apps.create({ name: "Notes" });
      await release(
        builder,
        id,
        withFiles(appCode, {
          "src/routes/index.tsx": plainPageOf("Notes"),
        })
      );
      return id;
    };
    const first = await plainApp();
    const second = await plainApp();
    const inFirst = await openFrame(builder, first);
    const inSecond = await openFrame(builder, second);

    expect({
      sameBuild:
        markedBuild(inFirst).artifact === markedBuild(inSecond).artifact,
      borrowed: await outcome(
        called(builder, second, {
          frame: withMark(inSecond, inFirst.build ?? ""),
        })
      ),
      own: await called(builder, second, { frame: inSecond }),
    }).toStrictEqual({
      sameBuild: true,
      borrowed: "page.unreviewed",
      own: data,
    });
  });

  it("stops at a release's revocation: the answer of a call it lands in, the next push and the next call", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    const live = follower();
    await frameWatch(
      frame,
      await requestFor(app, "notes.live", {}),
      live.callback
    );
    // Its first read in before anything changes, so what it is pushed is
    // known exactly.
    await vi.waitFor(() => {
      expect(live.values).toStrictEqual([[secret]]);
    }, pushWait);
    await nextVersion(builder, app);

    let answered: string[] = [];
    let opened = "";
    const events = await auditedDuring(async () => {
      // The App reads the data and says so, which the page is pushed;
      // the release is revoked while it waits, before it answers.
      const slow = outcome(
        called(builder, app, {
          frame,
          contractId: "notes.slow",
          input: { step: "slow", held: true },
        })
      );
      await vi.waitFor(() => {
        expect(live.values.at(-1)).toStrictEqual([secret, "slow: read"]);
      }, pushWait);
      await revoked(app);
      // Revoked: only now does the App go on past its read.
      await letGo(builder, app, "slow");
      answered = [
        await slow,
        await outcome(called(builder, app, { frame })),
        await outcome(
          builder.api.pages.reviewDecision(
            app,
            markedBuild(frame),
            "run-1",
            "review",
            { approved: true }
          )
        ),
      ];
      // The App's current version, whose release stands, opens.
      opened = await outcome(builder.api.pages.open(app));
      // What the App changed reaches the page as the refusal, never as
      // its data.
      await vi.waitFor(() => {
        expect(live.refused).toStrictEqual(["page.revoked"]);
      }, pushWait);
    });

    expect({
      answered,
      opened,
      pushed: live.values,
      delivery: await builder.api.pages.delivery(app, markedBuild(frame)),
      refused: refusals(events).toSorted(),
    }).toStrictEqual({
      answered: ["page.revoked", "page.revoked", "page.revoked"],
      opened: "ok",
      // Nothing it read after the revocation.
      pushed: [[secret], [secret, "slow: read"]],
      delivery: "revoked",
      refused: [
        // The answer of the call it landed in, after the call ran.
        "call/admission: revoked",
        "call/delivery: revoked",
        "reviewDecision/admission: revoked",
        // The live read after the change, or its push: whichever checked
        // first.
        expect.stringMatching(liveRefusal),
      ],
    });
  });

  it("ends a build's live query when the release it runs is revoked, with nothing written after", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const live = await following(builder, app);
    await nextVersion(builder, app);
    const events = await auditedDuring(async () => {
      await revoked(app);
      await vi.waitFor(() => {
        expect(live.refused).toStrictEqual(["page.revoked"]);
      }, pushWait);
    });
    expect({ pushed: live.values, refused: refusals(events) }).toStrictEqual({
      pushed: [[secret]],
      refused: ["watchQuery/push: revoked"],
    });
  });

  it("refuses a build of a revoked release however its App's data is classified", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    await nextVersion(builder, app);
    await revoked(app);
    await classifyAs(admin, app, "ordinary");

    expect({
      delivery: await builder.api.pages.delivery(app, markedBuild(frame)),
      call: await outcome(called(builder, app, { frame })),
      // Code core didn't serve calls the current version, which stands.
      unmarked: await outcome(called(builder, app)),
    }).toStrictEqual({
      delivery: "revoked",
      call: "page.revoked",
      unmarked: "ok",
    });
  });

  it("hands a page no error of its App's once its release is revoked: the error carries what the App read", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);

    // Before, the App's own message reaches the page, and with it what
    // the App read.
    const before = await failureOf(
      called(builder, app, {
        frame,
        contractId: "notes.failing",
        input: { step: "before", held: false },
      })
    );
    await nextVersion(builder, app);
    let after: Awaited<ReturnType<typeof failureOf>> | undefined;
    const events = await auditedDuring(async () => {
      // The App reads, the release is revoked, then the App fails.
      const failing = failureOf(
        called(builder, app, {
          frame,
          contractId: "notes.failing",
          input: { step: "revoked", held: true },
        })
      );
      await vi.waitFor(async () => {
        await expect(
          tookStep(builder, app, "revoked: read")
        ).resolves.toBeTruthy();
      }, pushWait);
      await revoked(app);
      await letGo(builder, app, "revoked");
      after = await failing;
    });

    expect({ before, after, refused: refusals(events) }).toStrictEqual({
      before: { code: "notes.failed", carriesData: true },
      after: { code: "page.revoked", carriesData: false },
      // After the call ran: its error, not the call, was withheld.
      refused: ["call/delivery: revoked"],
    });
  });

  it("withholds the answer of an action sent under a key once its release is revoked as it runs", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    await nextVersion(builder, app);
    const key = crypto.randomUUID();

    let answered: unknown;
    const events = await auditedDuring(async () => {
      const running = called(builder, app, {
        frame,
        contractId: "notes.slow",
        input: { step: "keyed", held: true },
        key,
      });
      await vi.waitFor(async () => {
        await expect(
          tookStep(builder, app, "keyed: read")
        ).resolves.toBeTruthy();
      }, pushWait);
      await revoked(app);
      await letGo(builder, app, "keyed");
      answered = await running;
    });

    const withheld = z
      .object({
        ok: z.literal(false),
        error: z.object({ code: z.string(), details: z.unknown() }),
      })
      .safeParse(answered);
    expect({
      answered: withheld.success
        ? {
            code: withheld.data.error.code,
            details: withheld.data.error.details,
          }
        : answered,
      carriesData: JSON.stringify(answered).includes(secret),
      refused: refusals(events),
    }).toStrictEqual({
      // It ran, so whether it finished is withheld, with the key that
      // recovers it, and why: never its answer.
      answered: {
        code: "submission.outcome_unknown",
        details: { idempotencyKey: key, refusal: "page.revoked" },
      },
      carriesData: false,
      refused: ["call/delivery: revoked"],
    });
  });

  it("ends a held action nobody lets go with its own error, within its nested calls", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);

    // Every look spent, never let go: the action's own error, never the
    // platform's limit on nested calls or the call's deadline. Nobody lets
    // it go, so it looks without waiting between looks (`patient: false`).
    const failed = await failureOf(
      called(builder, app, {
        frame,
        contractId: "notes.slow",
        input: { step: "never", held: true, patient: false },
      })
    );

    expect({
      failed,
      read: await tookStep(builder, app, "never: read"),
    }).toStrictEqual({
      failed: { code: "notes.never_released", carriesData: false },
      read: true,
    });
  });

  it("runs no action sent under a key without a mark of core's", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    let unmarked = "";
    const events = await auditedDuring(async () => {
      unmarked = await outcome(
        called(builder, app, {
          contractId: "notes.slow",
          input: { step: "unmarked", held: false },
          key: crypto.randomUUID(),
        })
      );
    });
    const ranUnmarked = await tookStep(builder, app, "unmarked: read");
    // The same call from the frame core marked, under a key of its own, runs.
    const frame = await openFrame(builder, app);
    const served = await called(builder, app, {
      frame,
      contractId: "notes.slow",
      input: { step: "served", held: false },
      key: crypto.randomUUID(),
    });

    expect({
      unmarked,
      ranUnmarked,
      refused: refusals(events),
      served,
    }).toStrictEqual({
      unmarked: "page.unreviewed",
      // Refused before it ran: nothing of it was marked.
      ranUnmarked: false,
      refused: ["call/admission: unreviewed"],
      served: data,
    });
  });

  it("opens an App whose data an admin classified as ordinary to code core didn't serve, until they take that back", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    let ordinary: unknown[] = [];
    const events = await auditedDuring(async () => {
      await classifyAs(admin, app, "ordinary");
      // Said again: nothing changes, and nothing is recorded.
      await classifyAs(admin, app, "ordinary");
      ordinary = [await called(builder, app)];
      await classifyAs(admin, app, "sensitive");
    });

    expect({
      ordinary,
      sensitiveAgain: await outcome(called(builder, app)),
      // A frame core marked is served either way.
      served: await called(builder, app, {
        frame: await openFrame(builder, app),
      }),
      classified: events
        .filter(({ action }) => action === "app.output.classified")
        .map(({ actor, target, detail }) => ({ actor, target, detail })),
    }).toStrictEqual({
      ordinary: [data],
      sensitiveAgain: "page.unreviewed",
      served: data,
      classified: [
        {
          actor: { type: "person", userId: admin.userId },
          target: { type: "app", id: app },
          detail: { output: "ordinary", previous: "sensitive" },
        },
        {
          actor: { type: "person", userId: admin.userId },
          target: { type: "app", id: app },
          detail: { output: "sensitive", previous: "ordinary" },
        },
      ],
    });
  });

  it("ends a live query of code core didn't serve when its App's data is sensitive again, with nothing written after", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    await classifyAs(admin, app, "ordinary");
    const live = await following(builder, app, true);
    const events = await auditedDuring(async () => {
      await classifyAs(admin, app, "sensitive");
      await vi.waitFor(() => {
        expect(live.refused).toStrictEqual(["page.unreviewed"]);
      }, pushWait);
    });
    expect({ pushed: live.values, refused: refusals(events) }).toStrictEqual({
      pushed: [[secret]],
      refused: ["watchQuery/push: unreviewed"],
    });
  });

  it("is classified only by an admin, who still is one as it lands", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const user = await personApi("user");
    const app = await sampleApp(builder);
    await builder.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const { generation } = await admin.api.dataPolicy.read(app);

    const byOthers = await Promise.all(
      [builder.api, user.api].map(
        async (api) =>
          await outcome(api.dataPolicy.classify(app, "ordinary", generation))
      )
    );
    // The identity the session check hands over while they are an admin:
    // the check reads the role again on every call, so the only way in
    // between it and the write is to call past it with that identity.
    const checked = await admin.api.whoami();
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(admin.userId)
      .run();
    let demoted = "";
    const events = await auditedDuring(async () => {
      demoted = await outcome(
        classifyOutput(env, checked, app, "ordinary", generation)
      );
    });
    const second = await personApi("admin");
    const { output: after } = await second.api.dataPolicy.read(app);

    expect({
      byOthers,
      demoted,
      events,
      after,
    }).toStrictEqual({
      byOthers: ["role.forbidden", "role.forbidden"],
      demoted: "role.forbidden",
      events: [],
      after: "sensitive",
    });
  });

  it("classifies only under the policy the admin read: a grant in between moves it on", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const { generation: shown } = await admin.api.dataPolicy.read(app);
    const { id: permission } = await builder.api.permissions.request({
      subject: { type: "app", appId: app },
      object: { type: "platform" },
      actions: ["statistics"],
      binding: "LEDGER",
    });
    await admin.api.permissions.grant(permission, { version: 1 });

    let stale = "";
    const events = await auditedDuring(async () => {
      stale = await outcome(
        admin.api.dataPolicy.classify(app, "ordinary", shown)
      );
    });
    const after = await admin.api.dataPolicy.read(app);
    const fresh = await admin.api.dataPolicy.classify(
      app,
      "ordinary",
      after.generation
    );

    expect({
      stale,
      events: events.map(({ action }) => action),
      output: after.output,
      fresh,
    }).toStrictEqual({
      stale: "page.review_outdated",
      events: [],
      output: "sensitive",
      fresh: "ordinary",
    });
  });

  it("grants an App more only by an admin, and makes its ordinary data sensitive again in the grant's batch", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const user = await personApi("user");
    const app = await sampleApp(builder);
    const request = {
      subject: { type: "app" as const, appId: app },
      object: { type: "platform" as const },
      actions: ["statistics"],
      binding: "LEDGER",
    };
    await classifyAs(admin, app, "ordinary");
    const { generation: before } = await admin.api.dataPolicy.read(app);
    const opened = await outcome(called(builder, app));
    const { id: permission } = await builder.api.permissions.request(request);
    // Nobody but an admin grants it: not the App's builder, nor anyone
    // else, and asking leaves the data as it was.
    const byOthers = [
      await outcome(builder.api.permissions.grant(permission, { version: 1 })),
      await outcome(user.api.permissions.grant(permission, { version: 1 })),
    ];
    const whileRequested = await admin.api.dataPolicy.read(app);
    const events = await auditedDuring(async () => {
      await admin.api.permissions.grant(permission, { version: 1 });
    });
    const after = await admin.api.dataPolicy.read(app);
    // Granted more while sensitive: nothing to say again.
    const { id: second } = await builder.api.permissions.request({
      ...request,
      binding: "LEDGER_AGAIN",
    });
    const quiet = await auditedDuring(async () => {
      await admin.api.permissions.grant(second, { version: 1 });
    });

    expect({
      opened,
      byOthers,
      whileRequested: whileRequested.output,
      events: events.map(({ action, actor, detail }) => ({
        action,
        actor,
        detail: action === "app.output.classified" ? detail : undefined,
      })),
      output: after.output,
      // A classification read before the grant no longer lands.
      generationMoved: after.generation > before,
      refused: await outcome(called(builder, app)),
      // The frame core marked is served still.
      served: await called(builder, app, {
        frame: await openFrame(builder, app),
      }),
      quiet: quiet.map(({ action }) => action),
    }).toStrictEqual({
      opened: "ok",
      byOthers: ["role.forbidden", "role.forbidden"],
      whileRequested: "ordinary",
      events: [
        {
          action: "permission.granted",
          actor: { type: "person", userId: admin.userId },
          detail: undefined,
        },
        {
          action: "app.output.classified",
          actor: { type: "person", userId: admin.userId },
          detail: {
            output: "sensitive",
            previous: "ordinary",
            grantedTo: app,
            permission,
          },
        },
      ],
      output: "sensitive",
      generationMoved: true,
      refused: "page.unreviewed",
      served: data,
      quiet: ["permission.granted"],
    });
  });

  it("makes ordinary data sensitive again for the granted App, and for no App that doesn't reach it", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    // Apart reaches nothing of Granted. What reaches it through an app
    // resource isn't followed yet (GRA-954).
    const [granted, apart] = await Promise.all([
      sampleApp(builder),
      sampleApp(builder),
    ]);
    await Promise.all(
      [granted, apart].map(async (app) => {
        await classifyAs(admin, app, "ordinary");
      })
    );

    let permission = "";
    const events = await auditedDuring(async () => {
      ({ id: permission } = await builder.api.permissions.request({
        subject: { type: "app", appId: granted },
        object: { type: "platform" },
        actions: ["statistics"],
        binding: "LEDGER",
      }));
      await admin.api.permissions.grant(permission, { version: 1 });
    });
    const outputs = await Promise.all(
      [granted, apart].map(async (app) => {
        const { output } = await admin.api.dataPolicy.read(app);
        return output;
      })
    );

    expect({
      outputs,
      classified: events
        .filter(({ action }) => action === "app.output.classified")
        .map(({ actor, target, detail }) => ({
          actor,
          app: target?.id,
          detail,
        })),
    }).toStrictEqual({
      outputs: ["sensitive", "ordinary"],
      classified: [
        {
          actor: { type: "person", userId: admin.userId },
          app: granted,
          detail: {
            output: "sensitive",
            previous: "ordinary",
            grantedTo: granted,
            permission,
          },
        },
      ],
    });
  });

  it("makes ordinary data sensitive again for each App following or sending to a workflow granted more, and for no App apart", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const workflow = await workflowOf(builder);
    // One follows the workflow's runs, one sends them events: neither
    // starts it. Apart starts another workflow.
    const [reader, sender, apart] = await Promise.all([
      sampleApp(builder),
      sampleApp(builder),
      sampleApp(builder),
    ]);
    await onWorkflow(builder, reader, workflow, ["read"]);
    await onWorkflow(builder, sender, workflow, ["send"]);
    await onWorkflow(builder, apart, await workflowOf(builder), ["start"]);
    await Promise.all(
      [reader, sender, apart].map(async (app) => {
        await classifyAs(admin, app, "ordinary");
      })
    );

    let permission = "";
    const events = await auditedDuring(async () => {
      permission = await requestGranted(idp, builder, {
        subject: { type: "workflow", workflowId: workflow },
        object: { type: "platform" },
        actions: ["brain"],
        binding: "BRAIN",
      });
    });

    expect({
      gated: await gatedNow(builder, [reader, sender, apart]),
      classified: classifiedIn(events),
    }).toStrictEqual({
      gated: [
        ["sensitive", "page.unreviewed"],
        ["sensitive", "page.unreviewed"],
        ["ordinary", "ok"],
      ],
      classified: [reader, sender]
        .map((app) => ({ app, grantedTo: workflow, permission }))
        .toSorted((one, other) => one.app.localeCompare(other.app)),
    });
  });

  it("makes ordinary data sensitive again for each App starting a workflow an App granted more starts, and leaves one sensitive already as it is", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const workflow = await workflowOf(builder);
    // All three start the workflow: what the granted App reads goes into
    // its runs, and their results come back to the others.
    const [granted, beside, sensitive] = await Promise.all([
      sampleApp(builder),
      sampleApp(builder),
      sampleApp(builder),
    ]);
    for (const app of [granted, beside, sensitive]) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time
      await onWorkflow(builder, app, workflow, ["start"]);
    }
    await Promise.all(
      [granted, beside].map(async (app) => {
        await classifyAs(admin, app, "ordinary");
      })
    );
    const before = await admin.api.dataPolicy.read(sensitive);

    let permission = "";
    const events = await auditedDuring(async () => {
      permission = await requestGranted(idp, builder, {
        subject: { type: "app", appId: granted },
        object: { type: "platform" },
        actions: ["statistics"],
        binding: "LEDGER",
      });
    });
    const after = await admin.api.dataPolicy.read(sensitive);

    expect({
      gated: await gatedNow(builder, [granted, beside, sensitive]),
      classified: classifiedIn(events),
      // A classification read before the grant no longer lands.
      sensitiveMoved: after.generation > before.generation,
    }).toStrictEqual({
      gated: [
        ["sensitive", "page.unreviewed"],
        ["sensitive", "page.unreviewed"],
        ["sensitive", "page.unreviewed"],
      ],
      classified: [granted, beside]
        .map((app) => ({ app, grantedTo: granted, permission }))
        .toSorted((one, other) => one.app.localeCompare(other.app)),
      sensitiveMoved: true,
    });
  });

  it("makes ordinary data sensitive again for each App starting a workflow once a trigger may start it", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const workflow = await workflowOf(builder);
    const app = await sampleApp(builder);
    await onWorkflow(builder, app, workflow, ["start"]);
    await classifyAs(admin, app, "ordinary");
    // A webhook's trigger: what anyone outside posts goes into its runs.
    const trigger = await createTriggerResource(
      env,
      await builder.api.whoami(),
      { kind: "webhook", workflowId: workflow, config: await webhookConfig() }
    );

    let permission = "";
    const events = await auditedDuring(async () => {
      permission = await requestGranted(idp, builder, {
        subject: {
          type: "trigger",
          triggerId: triggerIdSchema.parse(trigger.id),
        },
        object: { type: "workflow", workflowId: workflow },
        actions: ["start"],
        binding: `START_${unique().toUpperCase()}`,
      });
    });

    expect({
      gated: await gatedNow(builder, [app]),
      classified: classifiedIn(events),
    }).toStrictEqual({
      gated: [["sensitive", "page.unreviewed"]],
      classified: [{ app, grantedTo: trigger.id, permission }],
    });
  });

  it("makes ordinary data sensitive again once a version published since first reads the Brain by default, and hands that read to no code core didn't serve", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    await classifyAs(admin, app, "ordinary");
    // No admin sees this version: an App reads the Brain by default
    // unless it declares a permission to.
    await release(builder, app, recallingFiles);

    let asked = "";
    const events = await auditedDuring(async () => {
      // The first read, by code core didn't serve, with a member's session.
      asked = await outcome(called(builder, app, { contractId: "brain.ask" }));
    });

    expect({
      asked,
      gated: await gatedNow(builder, [app]),
      classified: classifiedIn(events),
    }).toStrictEqual({
      asked: "page.unreviewed",
      gated: [["sensitive", "page.unreviewed"]],
      classified: [{ app, brainReadByDefault: app }],
    });
  });

  it("sends code core didn't serve no progress of a stream whose first read of the Brain by default makes its App's data sensitive again", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    await classifyAs(admin, app, "ordinary");
    await release(builder, app, recallingFiles);

    const frames = await streamedUnmarked(builder, app, "brain.told");

    expect({
      frames,
      gated: await gatedNow(builder, [app]),
    }).toStrictEqual({
      frames: ["refused page.unreviewed"],
      gated: [["sensitive", "page.unreviewed"]],
    });
  });

  it("makes ordinary data sensitive again for each App starting a workflow once the workflow first reads the Brain by default, and for no App apart", async () => {
    const admin = await personApi("admin");
    const builder = await personApi("builder");
    const by = await builder.api.whoami();
    const workflow = await createWorkflowResource(
      env,
      by,
      `recall-${unique()}`
    );
    // Declaring no permission, it recalls the Brain by the Brain's alias.
    await publishDefinition(
      env,
      by,
      workflow.id,
      definitionOf({ steps: [recallStep] })
    );
    const [starter, apart] = [
      await sampleApp(builder),
      await sampleApp(builder),
    ];
    await onWorkflow(builder, starter, workflow.id, ["start"]);
    await onWorkflow(builder, apart, await workflowOf(builder), ["start"]);
    await Promise.all(
      [starter, apart].map(async (app) => {
        await classifyAs(admin, app, "ordinary");
      })
    );

    let ran: unknown;
    const events = await auditedDuring(async () => {
      ran = endOf(await ended(by, workflow.id, await started(by, workflow.id)));
    });

    expect({
      ran,
      gated: await gatedNow(builder, [starter, apart]),
      classified: classifiedIn(events),
    }).toStrictEqual({
      ran: { status: "completed", output: { status: "done" } },
      gated: [
        ["sensitive", "page.unreviewed"],
        ["ordinary", "ok"],
      ],
      classified: [{ app: starter, brainReadByDefault: workflow.id }],
    });
  });

  it("makes ordinary data sensitive again for each App following a workflow once an admin approves it events from outside", async () => {
    // An admin's workflow, whose runs wait for a webhook source's events,
    // not yet approved, and an App of theirs that follows its runs.
    const admin = await personApi("admin");
    const { workflow, approval: approving } = await eventsWaiting(
      await admin.api.whoami(),
      "source"
    );
    const app = await sampleApp(admin);
    await onWorkflow(admin, app, workflow, ["read"]);
    await classifyAs(admin, app, "ordinary");

    let approval = "";
    const events = await auditedDuring(async () => {
      ({ id: approval } = await admin.api.workflowResources.approveBinding(
        workflow,
        approving
      ));
    });

    expect({
      gated: await gatedNow(admin, [app]),
      classified: classifiedIn(events),
    }).toStrictEqual({
      gated: [["sensitive", "page.unreviewed"]],
      classified: [{ app, approval }],
    });
  });

  it("counts a call as a request, and records the same refusal once a while", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    const { calls, events, later } = await atStoppedClock(async (advance) => {
      // Code core didn't serve, in the page the person opened: opening it
      // counted one request, and opening its socket one more.
      const socket = await frameApi(await unmarkedOf(builder, app));
      const read = await requestFor(app, "notes.read", {});
      const call = async (): Promise<unknown> =>
        z.object({ result: z.unknown() }).parse(await socket.call(read)).result;
      const tried: string[] = [];
      const recorded = await auditedDuring(async () => {
        for (
          let attempt = 0;
          attempt <= pageLimits.requests.burst;
          attempt += 1
        ) {
          // oxlint-disable-next-line no-await-in-loop -- one call after another, as a page retrying
          tried.push(await outcome(call()));
        }
      });
      // Long after: the same refusal is recorded again, once.
      advance(60 * 60_000);
      const again = await auditedDuring(async () => {
        await outcome(call());
        await outcome(call());
      });
      return { calls: tried, events: recorded, later: again };
    });

    expect({
      unreviewed: calls.filter((code) => code === "page.unreviewed").length,
      limited: calls.filter((code) => code === "page.rate_limited").length,
      refused: refusals(events),
      later: refusals(later),
    }).toStrictEqual({
      unreviewed: pageLimits.requests.burst - 2,
      limited: 3,
      refused: ["call/admission: unreviewed"],
      later: ["call/admission: unreviewed"],
    });
  });

  it("audits a refusal whose record failed to be written at its next refusal", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // The audit outbox refuses this App's refusals for a while.
    await env.DB.prepare(
      `CREATE TRIGGER refuse_refusals BEFORE INSERT ON audit_outbox
       WHEN NEW.event LIKE '%app.artifact.refused%' AND NEW.event LIKE '%${app}%'
       BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`
    ).run();
    let failed = "";
    try {
      failed = await outcome(called(builder, app));
    } finally {
      await env.DB.prepare("DROP TRIGGER refuse_refusals").run();
    }
    const events = await auditedDuring(async () => {
      await outcome(called(builder, app));
    });

    expect({ failed, refused: refusals(events) }).toStrictEqual({
      failed: "internal.unexpected",
      refused: ["call/admission: unreviewed"],
    });
  });

  it("audits two identical refusals that arrive together once", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    const events = await auditedDuring(async () => {
      await Promise.all([
        outcome(called(builder, app)),
        outcome(called(builder, app)),
      ]);
    });

    expect(refusals(events)).toStrictEqual(["call/admission: unreviewed"]);
  });
});
