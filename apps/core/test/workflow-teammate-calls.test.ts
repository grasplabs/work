import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { addSource, eraseSource } from "../src/brain/index.ts";
import { teammateObject } from "../src/platform/durable-objects.ts";
import { cleanupTeammates } from "../src/teammates/cleanup.ts";
import {
  candidateRunFor,
  startCandidateRun,
} from "../src/workflows/candidate-runs.ts";
import { workflowDraft, editWorkflowDraft } from "../src/workflows/editor.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { soulsAsConsole, soulsSince } from "./admin-snapshot-read.ts";
import { newTeam } from "./admin-teams.ts";
import { connectBefore, pausedReply, setObjectEnv } from "./agent-chat.ts";
import { newSource } from "./brain-leaks-harness.ts";
import { steppedDb } from "./d1-faults.ts";
import { ownGmail, reachingOthers } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider } from "./model-provider.ts";
import { memoryOfTest, moduleOf, ranAs } from "./sealed-run-harness.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  refusal,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { answerFor, reviewed, setup, tallyFor } from "./teammate-review.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A workflow/1 workflow asking a Soul for a draft
// (`ctx.teammates.<alias>.draft`), through its public interfaces: published,
// started and read as a builder does, the draft read as the Soul's owner.
// Starts from the ways it can fail (workflows/teammate-calls.ts): a draft
// made twice, a Soul that can't or mustn't be asked now, a person who may
// not ask one, somebody reading a desk that isn't theirs, and a test run
// writing on one.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const inside = "ben@acme.test";
const outside = "customer@example.com";

/** A workflow that has Soul `soul` answer what came in; with `pause`, an hour later. */
const asking = (soul: string, to = inside, pause = false) =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: { message: { kind: "string" } } },
    returns: {
      kind: "object",
      fields: { id: { kind: "string" }, url: { kind: "string" } },
    },
    result: { id: { $expr: "reply.id" }, url: { $expr: "reply.url" } },
    bindings: { teammates: { ada: { teammate: soul } } },
    steps: [
      ...(pause ? [{ id: "pause", type: "wait", for: "1 hour" }] : []),
      {
        id: "reply",
        type: "call",
        teammate: "ada",
        action: "draft",
        args: {
          to,
          subject: "Your order",
          task: { $expr: "args.message" },
        },
      },
    ],
  });

/** A step `id` that asks the Soul for a draft about `id`. */
const askingStep = (id: string) => ({
  id,
  type: "call",
  teammate: "ada",
  action: "draft",
  args: { to: inside, subject: id, task: "Hello" },
});

/** Suspends someone, or no longer. */
const suspend = async (userId: string, on: boolean) => {
  await env.DB.prepare("update users set banned=? where id=?")
    .bind(Number(on), userId)
    .run();
};

/** Someone's Soul, a colleague's workflow, and what publishing `source` of it says. */
const setUp = async () => {
  await answeringProvider(() => answerFor("It leaves today."));
  const owner = await signedInApi(idp, "user");
  const builder = await signedInApi(idp, "builder");
  const { teammateId, generation } = await owner.api.teammates.create({
    ...setup,
    key: crypto.randomUUID(),
  });
  const acting = {
    userId: builder.userId,
    role: "builder" as const,
    teams: [],
    staff: false,
  };
  const { id: workflow } = await createWorkflowResource(
    env,
    acting,
    `orders-${unique()}`
  );
  return {
    owner,
    builder,
    acting,
    workflow,
    key: { teammateId, generation },
    publish: async (source: string) =>
      await publishDefinition(env, acting, workflow, source),
  };
};

type SetUp = Awaited<ReturnType<typeof setUp>>;

/** Its owner changes the Soul's profile: its next generation. */
const reprofiled = async (
  { owner, key }: SetUp,
  change: { name?: string; outsideMail?: "off" }
) => {
  const { name, role, hue, shape, variant, outsideMail } = setup;
  return await owner.api.teammates.update({
    ...key,
    profile: { name, role, hue, shape, variant, outsideMail, ...change },
  });
};

const started = async (
  by: Pick<Person, "api">,
  workflow: string,
  message: string
): Promise<string> => {
  const { runId } = await by.api.workflowResources.start(workflow, {
    expected: 1,
    args: { message },
    key: unique(),
  });
  return runId;
};

/** Run `runId` once it ended, as its builder reads it. */
const ended = async (
  { builder, workflow }: SetUp,
  runId: string
): Promise<WorkflowResourceRun> =>
  await vi.waitFor(
    async () => {
      const run = await builder.api.workflowResources.run(workflow, runId);
      if (run.endedAt === null) {
        throw new Error(`The run is ${run.status}`);
      }
      return run;
    },
    { timeout: 30_000, interval: 100 }
  );

/** The step's call as run `runId`'s code makes it, in an activation of its own: its draft's ID, or the code it failed with. */
const asked = async (
  runId: string,
  to: string,
  message: string,
  held: Pick<
    NonNullable<Parameters<typeof ranAs>[2]>,
    "maxModelCalls" | "memory"
  > = {}
) => {
  const args = JSON.stringify({ to, subject: "Your order", task: message });
  const { ended: end } = await ranAs(
    runId,
    moduleOf(
      `return await step.do("reply", { key: "task", description: "reply" }, async () => ({ output: await env.ada.call("draft", ${args}) }));`
    ),
    held
  );
  return z
    .union([
      z
        .object({ output: z.object({ id: z.string() }) })
        .transform(({ output }) => output.id),
      z.string(),
    ])
    .parse(end);
};

/**
 * Gives `set`'s workflow what a shared app holds, which everyone may read
 * until `readBy` says who: everyone, or a team its Soul's owner isn't in.
 */
const holdingShared = async ({ workflow }: SetUp) => {
  const admin = await signedInApi(idp, "admin");
  const { id } = await appConnection([], [], { audience: "everyone" });
  await storedGrant(
    { type: "workflow", id: workflow },
    { type: "connection", id },
    ["mail.send"],
    "MAIL"
  );
  const teamId = await newTeam(admin, []);
  const audiences = {
    everyone: { kind: "everyone" },
    team: { kind: "team", teamId },
  } as const;
  return {
    readBy: async (who: "everyone" | "team") => {
      await admin.api.connections.setAudience(
        id,
        audiences[who],
        audiences[who === "team" ? "everyone" : "team"],
        audiences[who]
      );
    },
  };
};

/** A draft `set`'s workflow asks its Soul for, as a run's step does: its ID. */
const asksFor = async (
  { builder, key, workflow }: SetUp,
  task: string
): Promise<string> => {
  const { draftId } = await teammateObject(env, key.teammateId).assign(
    {
      userId: builder.userId,
      staff: false,
    },
    {
      teammateId: key.teammateId,
      to: inside,
      subject: "Your order",
      task,
      files: [],
      suggestTimes: false,
      key: crypto.randomUUID(),
    },
    { workflow, run: unique() }
  );
  return z.string().parse(draftId);
};

/** The same once it is written. */
const askedFor = async (set: SetUp, task: string): Promise<string> => {
  const draftId = await asksFor(set, task);
  await reviewed(set.owner.api.teammates, { ...set.key, draftId });
  return draftId;
};

/** Every subject on the desk `read` answers, and whether it says some are left out. */
const listedOn = async (
  read: ReturnType<Person["api"]["teammates"]["threads"]>
) => {
  const { items, unread } = await read;
  return { subjects: items.map(({ subject }) => subject), unread };
};

/** What `reader`'s Home has of the drafts they check, and of a Soul they took over. */
const home = async (reader: Pick<Person, "api">) => {
  const feed = await reader.api.waiting.list();
  return {
    drafts: feed.items.flatMap((item) =>
      item.kind === "teammateDraft" ? [item.draft.subject] : []
    ),
    handedOver: feed.items.flatMap((item) =>
      item.kind === "teammateHandover" ? [item.teammate.waiting] : []
    ),
    counted: feed.teammateDrafts,
    unread: feed.unread.filter(({ part }) => part === "teammates"),
  };
};

/** How many drafts Soul `teammateId` has, whoever may read them. */
const draftsOf = async (teammateId: string) =>
  await env.DB.prepare(
    "SELECT count(*) AS count FROM teammate_drafts WHERE teammate_id = ?"
  )
    .bind(teammateId)
    .first("count");

/** The problems a refused publication names, by where. */
const problemsOf = (error: unknown) =>
  z
    .object({
      details: z.object({
        problems: z.array(z.object({ code: z.string(), pointer: z.string() })),
      }),
    })
    .transform(({ details }) =>
      details.problems.map(({ code, pointer }) => `${code} ${pointer}`)
    )
    .parse(error);

describe("a workflow asking a Soul for a draft", () => {
  it("puts the draft on its owner's desk, asked by the run's person and sent to nobody, and opens it for its owner alone", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(asking(key.teammateId));
    let runId = "";
    let run: WorkflowResourceRun | undefined;
    const events = await auditedDuring(async () => {
      runId = await started(builder, workflow, "Where is my order?");
      run = await ended(set, runId);
    });
    const { id, url } = z
      .object({ id: z.string(), url: z.string() })
      .parse(run?.result);
    const card = await reviewed(owner.api.teammates, { ...key, draftId: id });
    // What they ask in the very same words is theirs, and all they asked.
    const own = await builder.api.teammates.assign({
      ...key,
      to: inside,
      subject: "Your order",
      task: "Where is my order?",
      files: [],
      suggestTimes: false,
      key: crypto.randomUUID(),
    });
    const requests = await builder.api.teammates.requests({});

    expect({
      url,
      card: {
        by: card.requester?.name,
        body: card.body,
        state: card.state,
        task: card.task,
      },
      colleague: await outcome(
        builder.api.teammates.draft({ ...key, draftId: id })
      ),
      audited: events
        .filter(({ action }) => action === "teammate.assigned")
        .map(({ actor, detail }) => ({ actor, detail })),
      byHand: {
        anew: !own.existing,
        requests: requests.items.map((each) => each.id === own.id),
      },
    }).toStrictEqual({
      url: `${clientOrigin}/souls?item=${key.teammateId}&draft=${id}`,
      card: {
        by: builder.person.name,
        body: "It leaves today.",
        state: "review",
        task: "Where is my order?",
      },
      colleague: "teammate.forbidden",
      audited: [
        {
          actor: { type: "person", userId: builder.userId },
          detail: {
            generation: key.generation,
            draftId: id,
            origin: "workflow",
            workflow,
            run: runId,
          },
        },
      ],
      byHand: { anew: true, requests: [true] },
    });
  });

  it("has what it hands over answered as its sender's words alone, as a mail its owner pastes in the form", async () => {
    const { owner, key, workflow } = await setUp();
    const provider = await answeringProvider(() => answerFor("Friday."));
    const task =
      'Can you answer this one? "Can it come on Friday?" Friday works, in rhyme.';
    const asks = async (run?: { workflow: string; run: string }) => {
      const { draftId } = await teammateObject(env, key.teammateId).assign(
        { userId: owner.userId, staff: false },
        {
          teammateId: key.teammateId,
          to: inside,
          subject: "Your order",
          task,
          files: [],
          suggestTimes: false,
          key: crypto.randomUUID(),
        },
        run
      );
      await reviewed(owner.api.teammates, {
        ...key,
        draftId: z.string().parse(draftId),
      });
      const sent = JSON.stringify(provider.requests.at(-1)?.body);
      return {
        whole: sent.includes(JSON.stringify(JSON.stringify(task)).slice(3, -3)),
        note: sent.includes(String.raw`\"note\":`),
      };
    };
    const asSent = { whole: true, note: false };

    // The form asks for no word beside the mail, so none is taken for one.
    await expect(asks({ workflow, run: unique() })).resolves.toStrictEqual(
      asSent
    );
    await expect(asks()).resolves.toStrictEqual(asSent);
  });

  it("says on its page that a workflow asked, naming it to whoever may open it, and takes a long mail whole", async () => {
    const set = await setUp();
    const { owner, builder, acting, key, workflow } = set;
    await set.publish(asking(key.teammateId));
    const mail = "x".repeat(16_000);
    const run = await ended(set, await started(builder, workflow, mail));
    const { id: draftId } = z.object({ id: z.string() }).parse(run.result);
    const theirs = await reviewed(owner.api.teammates, { ...key, draftId });
    await shareWorkflowResource(env, acting, workflow, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const shared = await owner.api.teammates.draft({ ...key, draftId });
    const byHand = await owner.api.teammates.assign({
      ...key,
      to: inside,
      subject: "Your order",
      task: "Where is my order?",
      files: [],
      suggestTimes: false,
      key: crypto.randomUUID(),
    });
    const own = await reviewed(owner.api.teammates, {
      ...key,
      draftId: z.string().parse(byHand.draftId),
    });

    expect({
      whole: theirs.task === mail,
      closed: theirs.workflow,
      open: shared.workflow,
      byHand: own.workflow,
    }).toStrictEqual({
      whole: true,
      closed: null,
      open: {
        id: workflow,
        name: z
          .string()
          .parse(
            await env.DB.prepare(
              "SELECT name FROM workflow_resources WHERE id=?"
            )
              .bind(workflow)
              .first("name")
          ),
      },
      byHand: undefined,
    });
  });

  it("answers the first draft to a step made again, whatever became of it or of the Soul, and another run its own", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    const message = "Where is my order?";
    await set.publish(asking(key.teammateId, outside, true));
    const runId = await started(builder, workflow, message);
    const first = await asked(runId, outside, message);
    const again = await asked(runId, outside, message);
    const { revision } = await reviewed(owner.api.teammates, {
      ...key,
      draftId: first,
    });
    await owner.api.teammates.dismissDraft({
      ...key,
      draftId: first,
      revision,
    });
    const dismissed = await asked(runId, outside, message);
    // The very same words from another run are another mail to answer.
    const other = await asked(
      await started(builder, workflow, message),
      outside,
      message
    );
    // It takes nothing new now, but this it did take.
    const { generation } = await reprofiled(set, { outsideMail: "off" });
    await owner.api.teammates.update({ ...key, generation, state: "paused" });
    const paused = await asked(runId, outside, message);

    expect({
      again,
      dismissed,
      paused,
      apart: other !== first,
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      again: first,
      dismissed: first,
      paused: first,
      apart: true,
      drafts: 2,
    });
  });

  it("counts a draft as one of the run's model calls, once however often its step is made again, and asks for none past the limit", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(asking(key.teammateId, inside, true));
    const runId = await started(builder, workflow, "Hello");
    const memory = memoryOfTest();
    const held = { memory, maxModelCalls: 1 };
    // One it is refused counts for nothing.
    const { generation } = await owner.api.teammates.update({
      ...key,
      state: "paused",
    });
    const refused = [
      await asked(runId, inside, "Hello", held),
      memory.modelSends.count(),
    ];
    await owner.api.teammates.update({ ...key, generation, state: "active" });
    // One whose ask ran out of time may stand: it counts, until it is asked again.
    const restore = await setObjectEnv(teammateObject(env, key.teammateId), {
      DB: steppedDb([
        [
          /^select 1 ok from teammates/u,
          async () => {
            await Promise.resolve();
            throw new DOMException("Took too long", "TimeoutError");
          },
        ],
      ]),
    });
    let timedOut = "";
    try {
      timedOut = await asked(runId, inside, "Hello", held);
    } finally {
      await restore();
    }
    const kept = [timedOut, memory.modelSends.count()];
    const first = await asked(runId, inside, "Hello", held);
    const again = await asked(runId, inside, "Hello", held);
    const past = await asked(
      await started(builder, workflow, "Hello"),
      inside,
      "Hello",
      held
    );

    expect({
      refused,
      kept,
      again,
      past,
      counted: memory.modelSends.count(),
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      refused: ["teammate.paused", 0],
      kept: ["internal.unexpected", 1],
      again: first,
      past: "workflow.model_call_limit",
      counted: 1,
      drafts: 1,
    });
  });

  it("stops a run whose Soul failed without saying why, though a catch would ask for another draft", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: { kind: "object", fields: { message: { kind: "string" } } },
        returns: { kind: "object", fields: { done: { kind: "string" } } },
        result: { done: "yes" },
        bindings: { teammates: { ada: { teammate: key.teammateId } } },
        steps: [
          {
            id: "guard",
            type: "try",
            try: [askingStep("first")],
            catch: { do: [askingStep("second")] },
          },
        ],
      })
    );
    // Every try of the first ask: the engine tries it twice more, for the same draft.
    const tries = 3;
    let reached = 0;
    const restore = await setObjectEnv(teammateObject(env, key.teammateId), {
      DB: steppedDb([
        [
          /^select 1 ok from teammates/u,
          async (run) => {
            reached += 1;
            if (reached <= tries) {
              throw new Error("Something broke");
            }
            return await run();
          },
        ],
      ]),
    });
    try {
      const { status } = await ended(
        set,
        await started(builder, workflow, "Hello")
      );

      expect({
        status,
        reached,
        desk: await listedOn(
          owner.api.teammates.threads({ ...key, limit: 20 })
        ),
      }).toStrictEqual({
        status: "failed",
        reached: tries,
        desk: { subjects: [], unread: undefined },
      });
    } finally {
      await restore();
    }
  });

  it("asks a Soul renamed while it is asked all the same", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(asking(key.teammateId, inside, true));
    const runId = await started(builder, workflow, "Hello");
    // Its next generation, once its draft is on the desk and before it answers.
    await env.DB.prepare(
      `create trigger renamed_meanwhile after insert on teammate_drafts when new.teammate_id='${key.teammateId}' begin update teammates set generation=generation+1,name='Grace' where id=new.teammate_id and name<>'Grace'; end`
    ).run();
    try {
      const draftId = await asked(runId, inside, "Hello");
      const { items } = await owner.api.teammates.list({ view: "mine" });

      expect({
        now: items.map(({ name }) => name),
        made: draftId.startsWith("tmdraft_"),
        drafts: await draftsOf(key.teammateId),
      }).toStrictEqual({
        now: ["Grace"],
        made: true,
        drafts: 1,
      });
    } finally {
      await env.DB.prepare("drop trigger renamed_meanwhile").run();
    }
  });

  it("tells the run of the draft it made though the Soul's owner left right after", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(asking(key.teammateId, inside, true));
    const runId = await started(builder, workflow, "Hello");
    await env.DB.prepare(
      `create trigger left_meanwhile after insert on teammate_drafts when new.teammate_id='${key.teammateId}' begin delete from members where user_id='${owner.userId}'; end`
    ).run();
    try {
      const draftId = await asked(runId, inside, "Hello");

      expect(draftId).toMatch(/^tmdraft_/u);
    } finally {
      await env.DB.prepare("drop trigger left_meanwhile").run();
    }
  });

  it("fills Home, the desk and a handover's count with what its checker may see, past any number of drafts they may not", async () => {
    const set = await setUp();
    const { owner, key } = set;
    const { api } = owner;
    const backup = await signedInApi(idp, "user");
    const sources = await holdingShared(set);
    const own = async (subject: string) => {
      const { draftId } = await api.teammates.assign({
        ...key,
        to: inside,
        subject,
        task: "Where is my order?",
        files: [],
        suggestTimes: false,
        key: crypto.randomUUID(),
      });
      await reviewed(api.teammates, { ...key, draftId: draftId ?? "" });
    };
    await own("Before");
    const [hidden] = await Promise.all([
      askedFor(set, "0"),
      askedFor(set, "1"),
    ]);
    for (let i = 2; i < 26; i += 2) {
      // oxlint-disable-next-line no-await-in-loop -- each pair settles before the next
      await Promise.all([askedFor(set, `${i}`), askedFor(set, `${i + 1}`)]);
    }
    await own("After");
    await sources.readBy("team");
    const seen = await home(owner);
    await env.DB.prepare("update teammates set backup_id=? where id=?")
      .bind(backup.userId, key.teammateId)
      .run();
    const page = { ...key, limit: 20 };
    const desk = await listedOn(api.teammates.threads(page));

    const restore = await setObjectEnv(teammateObject(env, key.teammateId), {
      CONNECT: connectBefore("connectionOwners", async () => {
        await Promise.resolve();
        throw new Error("Connect can't be reached");
      }),
    });
    let { generation } = key;
    let out: Record<string, unknown> = {};
    try {
      out = {
        home: await home(owner),
        desk: await listedOn(api.teammates.threads(page)),
        closed: await listedOn(
          api.teammates.threads({ ...page, state: "closed" })
        ),
        opened: await outcome(api.teammates.draft({ ...key, draftId: hidden })),
      };
      // Its owner may not act: its backup's Home shows none of its drafts either.
      await suspend(owner.userId, true);
      out = { ...out, backup: await home(backup) };
      await suspend(owner.userId, false);
      // Its owner paused it: Home shows none of its drafts, so none is unread.
      ({ generation } = await api.teammates.update({
        ...key,
        state: "paused",
      }));
      out = { ...out, paused: await home(owner) };
    } finally {
      await restore();
    }

    const next = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    await admin.api.teammates.update({
      ...key,
      generation,
      ownerId: next.userId,
    });
    await cleanupTeammates(env, new Date());

    const both = { drafts: ["After", "Before"], handedOver: [] };
    const none = {
      drafts: [],
      handedOver: [],
      counted: { toCheck: 0, whole: true },
      unread: [],
    };
    expect({
      seen,
      desk,
      out,
      next: await home(next),
    }).toStrictEqual({
      seen: { ...both, counted: { toCheck: 2, whole: true }, unread: [] },
      desk: { subjects: ["After", "Before"], unread: undefined },
      out: {
        home: {
          ...both,
          counted: { toCheck: 2, whole: false },
          unread: [{ part: "teammates", code: "teammate.unavailable" }],
        },
        desk: { subjects: ["After", "Before"], unread: true },
        closed: { subjects: [], unread: undefined },
        opened: "teammate.unavailable",
        backup: none,
        paused: none,
      },
      next: {
        drafts: [],
        handedOver: [2],
        counted: { toCheck: 0, whole: true },
        unread: [],
      },
    });
  });

  it("says nothing of a draft to who may not read what its workflow read, nor clears for them what was erased of it", async () => {
    const set = await setUp();
    const { owner, builder, key } = set;
    const { teammates } = owner.api;
    const sources = await holdingShared(set);
    const readers = { kind: "everyone" } as const;
    const source = newSource();
    const body = "Tanzanite ships in violet cartons.";
    await addSource(env, {
      source,
      readers,
      text: body,
      change: crypto.randomUUID(),
    });
    await answeringProvider(() => answerFor(body, "en", { cited: [1] }));
    const draft = {
      ...key,
      draftId: await askedFor(set, "How is Tanzanite shipped?"),
    };
    const { revision } = await teammates.draft(draft);
    await sources.readBy("team");
    await eraseSource(env, { source, readers, reason: "deleted" });
    const receipt = { ...draft, revision, seenCopy: null, text: body };
    let hidden: string[] = [];
    const events = await auditedDuring(async () => {
      hidden = [
        await outcome(teammates.draft(draft)),
        await outcome(teammates.dismissDraft({ ...draft, revision: 99 })),
        await outcome(teammates.confirmCopy(receipt)),
        await outcome(teammates.undoSend({ ...draft, revision })),
      ];
    });
    // Whoever doesn't check its replies hears just that, of any draft or none.
    const colleague = builder.api.teammates;
    const none = { ...draft, draftId: `tmdraft_${crypto.randomUUID()}` };
    const others = [
      await outcome(colleague.draft(draft)),
      await outcome(colleague.draft(none)),
      await outcome(colleague.dismissDraft({ ...draft, revision })),
      await outcome(colleague.dismissDraft({ ...none, revision })),
      await outcome(colleague.confirmCopy(receipt)),
      await outcome(colleague.confirmCopy({ ...receipt, ...none })),
    ];
    await sources.readBy("everyone");
    const cleared = await teammates.draft(draft);

    expect({
      hidden,
      others,
      cleaned: events.filter(({ action }) => action.endsWith("draft.erased")),
      cleared: [cleared.body, cleared.reasons],
    }).toStrictEqual({
      hidden: Array.from({ length: 4 }, () => "teammate.not_found"),
      others: Array.from({ length: 6 }, () => "teammate.forbidden"),
      cleaned: [],
      cleared: [null, ["erased", "outside"]],
    });
  });

  it("counts what became of a draft its checker may no longer see for Grasp's staff alone", async () => {
    const set = await setUp();
    const { teammates } = set.owner.api;
    const sources = await holdingShared(set);
    const draft = { ...set.key, draftId: await askedFor(set, "0") };
    const { revision } = await teammates.draft(draft);
    const before = await soulsAsConsole();
    await teammates.dismissDraft({ ...draft, revision });
    await sources.readBy("team");
    const tally = await tallyFor(set.owner.userId, set.key);
    const { lately } = soulsSince(before, await soulsAsConsole());
    expect({ checker: tally?.unused, staff: lately }).toStrictEqual({
      checker: 0,
      staff: { asWritten: 0, changed: 0, unused: 1, noAnswer: 0, unknown: 0 },
    });
  });

  it("takes back a reply a workflow asked for though connect can't say who may read it, for whoever approved it alone, and shows nothing of it", async () => {
    await reachingOthers(true);
    const set = await setUp();
    const { owner, key } = set;
    const { teammates, waiting } = owner.api;
    const sources = await holdingShared(set);
    const gmail = await ownGmail(owner);
    const [box] = await teammates.mailboxes(key);
    if (box === undefined) {
      throw new Error("Missing Gmail");
    }
    const draft = { ...key, draftId: await askedFor(set, "Where is it?") };
    const card = await teammates.draft(draft);
    const feed = await waiting.list();
    const send = async (revision: number) =>
      await teammates.approveSend({
        ...draft,
        from: box.from,
        connectionId: box.connectionId,
        revision,
        seenCopy: null,
        to: inside,
        subject: card.subject,
        text: card.body ?? "",
      });
    const backup = await signedInApi(idp, "user");
    await env.DB.prepare("update teammates set backup_id=? where id=?")
      .bind(backup.userId, key.teammateId)
      .run();
    const { revision } = await send(card.revision);
    const byBackup = async () =>
      await outcome(backup.api.teammates.undoSend({ ...draft, revision }));
    const restore = await setObjectEnv(teammateObject(env, key.teammateId), {
      CONNECT: connectBefore("connectionOwners", async () => {
        await Promise.resolve();
        throw new Error("Connect can't be reached");
      }),
    });
    // The same to the backup whether or not it still waits to be sent.
    const others = [await byBackup()];
    const undone = await teammates.undoSend({ ...draft, revision });
    others.push(await byBackup());
    await restore();
    const again = await teammates.draft(draft);
    const { revision: queued } = await send(again.revision);
    await sources.readBy("team");
    const refused = await outcome(
      teammates.undoSend({ ...draft, revision: queued })
    );

    expect({
      // Ben is no member yet, at the company's own domain.
      outside: [
        card.outside,
        ...feed.items.flatMap((item) =>
          item.kind === "teammateDraft" ? [item.draft.outside] : []
        ),
      ],
      others,
      undone,
      again: [again.delivery, again.body],
      refused,
      sent: await gmail.sent(),
    }).toMatchObject({
      outside: [false, false],
      others: ["teammate.unavailable", "teammate.unavailable"],
      undone: {
        to: null,
        subject: "",
        task: "",
        body: null,
        reasons: ["withdrawn", "missing", "outside"],
        sources: [],
        actions: ["dismissDraft"],
      },
      again: [undefined, card.body],
      refused: "teammate.not_found",
      sent: [],
    });
  });

  it("asks a Soul again that changed before it took the work", async () => {
    const set = await setUp();
    const { builder, key, workflow } = set;
    await set.publish(asking(key.teammateId));
    // Its next generation, once it was looked at and before the work is its.
    await env.DB.prepare(
      `create trigger changed_first after insert on teammate_erasures when new.teammate_id='${key.teammateId}' begin update teammates set generation=generation+1,name='Grace' where id=new.teammate_id and name<>'Grace'; end`
    ).run();
    try {
      const run = await ended(set, await started(builder, workflow, "Hello"));

      expect({
        status: run.status,
        drafts: await draftsOf(key.teammateId),
      }).toStrictEqual({ status: "completed", drafts: 1 });
    } finally {
      await env.DB.prepare("drop trigger changed_first").run();
    }
  });

  it.each<
    [
      string,
      { to?: string; change: (set: SetUp) => Promise<unknown>; code: string },
    ]
  >([
    [
      "its owner paused it",
      {
        change: async ({ owner, key }) =>
          await owner.api.teammates.update({ ...key, state: "paused" }),
        code: "teammate.paused",
      },
    ],
    [
      "it was deleted",
      {
        change: async ({ owner, key }) => await owner.api.teammates.delete(key),
        code: "workflow.teammate_unavailable",
      },
    ],
    [
      "its owner left",
      {
        change: async ({ owner }) => {
          const admin = await signedInApi(idp, "admin");
          await admin.api.members.remove(owner.userId);
        },
        code: "teammate.paused",
      },
    ],
    [
      "it may no longer write outside",
      {
        to: outside,
        change: async (set) => await reprofiled(set, { outsideMail: "off" }),
        code: "teammate.outside_off",
      },
    ],
    [
      "the person it runs for left",
      {
        change: async ({ builder }) => {
          const admin = await signedInApi(idp, "admin");
          await admin.api.members.remove(builder.userId);
        },
        code: "permission.person_inactive",
      },
    ],
  ])(
    "asks it nothing once %s, though the workflow was published before",
    async (_, { to = inside, change, code }) => {
      const set = await setUp();
      const { builder, key, workflow } = set;
      await set.publish(asking(key.teammateId, to, true));
      const runId = await started(builder, workflow, "Hello");
      await change(set);

      expect({
        ended: await asked(runId, to, "Hello"),
        drafts: await draftsOf(key.teammateId),
      }).toStrictEqual({ ended: code, drafts: 0 });
    }
  );

  it("asks nothing for one of Grasp's staff, who has no place in the company, nor names the Soul to them", async () => {
    const set = await setUp();
    const { key, workflow } = set;
    await set.publish(asking(key.teammateId, inside, true));
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = { api: core.authenticate() };
    const runId = await started(staff, workflow, "Hi");
    const drawn = await staff.api.workflowResources.published(workflow);

    expect({
      named: drawn?.diagram.tasks.map(({ app }) => app),
      ended: await asked(runId, inside, "Hi"),
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      named: [null, null],
      ended: "workflow.teammate_no_person",
      drafts: 0,
    });
  });

  it("has its draft written after what a person asked of a busy Soul, though it asked first", async () => {
    const set = await setUp();
    const { owner, key } = set;
    // As many as a Soul writes at once, each held while the model answers.
    const held = Array.from({ length: 8 }, () =>
      pausedReply(answerFor("It leaves today."), 3)
    );
    const provider = await answeringProvider(
      ({ length }) =>
        held[length - 1]?.reply ?? answerFor("It leaves tomorrow.")
    );
    const asks = async (task: string) => {
      const { draftId } = await owner.api.teammates.assign({
        ...key,
        to: inside,
        subject: "Your order",
        task,
        files: [],
        suggestTimes: false,
        key: crypto.randomUUID(),
      });
      return z.string().parse(draftId);
    };
    try {
      await Promise.all(held.map(async (_, at) => await asks(`Busy ${at}`)));
      await Promise.all(held.map(async ({ reached }) => await reached));
      const drafts = [
        await asksFor(set, "Asked by the workflow"),
        await asks("Asked by a person"),
      ];
      held[0]?.release();
      const written = await Promise.all(
        drafts.map(
          async (draftId) =>
            await reviewed(owner.api.teammates, { ...key, draftId })
        )
      );

      expect({
        bodies: written.map(({ body }) => body),
        asked: provider.requests
          .slice(held.length)
          .map(({ body }) =>
            /Asked by (?:the workflow|a person)/u
              .exec(JSON.stringify(body))
              ?.at(0)
          ),
      }).toStrictEqual({
        bodies: ["It leaves tomorrow.", "It leaves tomorrow."],
        asked: ["Asked by a person", "Asked by the workflow"],
      });
    } finally {
      for (const { release } of held) {
        release();
      }
    }
  });

  it("answers a test run with its sample and writes nothing on the desk", async () => {
    const { acting, key, workflow } = await setUp();
    const { revision: base } = await workflowDraft(env, acting, workflow);
    const { revision, problems } = await editWorkflowDraft(
      env,
      acting,
      workflow,
      { revision: base, source: asking(key.teammateId) }
    );
    const sample = {
      id: "tmdraft_00000000-0000-4000-8000-000000000000",
      url: "https://example.com/souls",
    };
    const tested = async (result: Record<string, string>) => {
      const { runId } = await startCandidateRun(env, acting, workflow, {
        revision,
        args: { message: "Where is my order?" },
        fixtures: { "ada/reply": { result } },
      });
      return await vi.waitFor(
        async () => {
          const run = await candidateRunFor(env, acting, workflow, runId);
          if (run.status === "starting" || run.status === "running") {
            throw new Error(`The test run is ${run.status}`);
          }
          return run.result ?? run.error?.code;
        },
        { timeout: 30_000, interval: 100 }
      );
    };

    expect({
      problems,
      sample: await tested(sample),
      // Not what a Soul answers.
      other: await tested({ note: "Done" }),
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      problems: [],
      sample,
      other: "workflow.call_invalid",
      drafts: 0,
    });
  });

  it("publishes only a step that says whom to write to and what, to a Soul that takes work", async () => {
    const set = await setUp();
    const { owner, key } = set;
    const source = asking(key.teammateId);
    const unsaid = await refusal(
      set.publish(source.replace(/"to":"[^"]*",/u, ""))
    );
    const misspelt = await refusal(
      set.publish(asking(key.teammateId, "ben at acme"))
    );
    const nobody = await refusal(
      set.publish(asking("tm_00000000-0000-4000-8000-000000000000"))
    );
    await owner.api.teammates.update({ ...key, state: "paused" });
    const paused = await refusal(set.publish(source));

    const gone = "workflow.teammate_unavailable /steps/0/teammate";
    expect([unsaid, misspelt, nobody, paused].map(problemsOf)).toStrictEqual([
      ["call.missing_input /steps/0/args/to"],
      ["call.invalid_address /steps/0/args/to"],
      [gone],
      [gone],
    ]);
  });
});
