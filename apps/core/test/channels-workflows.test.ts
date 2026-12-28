import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { memberOf } from "../src/auth/identity.ts";
import type { Acting } from "../src/auth/identity.ts";
import { addSource } from "../src/brain/index.ts";
import { askableFor } from "../src/channels/askable-workflows.ts";
import { say } from "../src/channels/words.ts";
import { pressOffer } from "../src/channels/workflow-offers.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import {
  createWorkflowResource,
  setWorkflowAskable,
  workflowAskable,
} from "../src/workflows/resources.ts";
import { newTeam } from "./admin-teams.ts";
import { codeStep, says } from "./agent-chat.ts";
import { racingDb } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { anyNamesOf, greetingOf } from "./json-workflow-apps.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInApi, unique, uniqueWord } from "./sign-in.ts";
import {
  member,
  memberAnsweredBy,
  messageFrom,
  post,
  reached,
  watched,
} from "./teams-webhook.ts";
import type { TeamsPerson } from "./teams-webhook.ts";
import { leaveTeam } from "./teams.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Workflows people start by asking Stephen in Teams
// (src/channels/workflow-offers.ts): a workflow whose owner lets people
// ask for it is offered on a card by the chat's agent, started as the
// person once they press Start, and its end told in their chat. The turn
// runs in the person's Workspace, with the model provider faked; the cards
// and lines reach the fake Bot Connector through connect; the run is a
// real run of a published JSON workflow.

const idp = mockIdp();

watched();

/** Signing people in and running a workflow can be slow on CI. */
const setUpTime = { timeout: 120_000 };

type Admin = Awaited<ReturnType<typeof signedInApi>>;

/** A builder who owns workflows, as their session has them. */
const owner = async (): Promise<Acting> => {
  const { userId } = await signedInApi(idp, "builder");
  const found = await memberOf(env, userId);
  if (found === undefined) {
    throw new Error("Expected the builder to be a member");
  }
  return found;
};

/**
 * A workflow `by` published once and shared with `userId`, open to asking
 * Stephen when `askable`.
 */
const sharedWorkflow = async (
  by: Acting,
  userId: string,
  askable: boolean,
  definition = greetingOf()
) => {
  const workflow = await createWorkflowResource(env, by, `ask-${unique()}`);
  await publishDefinition(env, by, workflow.id, definition);
  await shareWorkflowResource(env, by, workflow.id, {
    type: "person",
    id: userId,
    role: "user",
  });
  if (askable) {
    await setWorkflowAskable(env, by, workflow.id, true);
  }
  return workflow;
};

/** The agent's code: offers the first workflow it may, for Ada. */
const offersFirst = codeStep(
  `const [first] = await tools.workflowsAskable();
  if (first === undefined) return "none";
  return await tools.workflowsOffer({ workflow: first.id, args: { who: "Ada" } });`
);

const cardSchema = z.object({
  attachments: z.array(
    z.object({
      content: z.object({
        actions: z
          .array(
            z.looseObject({
              type: z.string(),
              data: z.object({ actionId: z.string(), value: z.string() }),
            })
          )
          .optional(),
      }),
    })
  ),
});

/** The offers of start cards posted in `conversation`, in order. */
const offersIn = async (conversation: string): Promise<string[]> => {
  const { activities } = await reached(conversation);
  return activities.flatMap((activity) => {
    const card = cardSchema.safeParse(activity);
    return card.success
      ? card.data.attachments.flatMap(({ content }) =>
          (content.actions ?? [])
            .filter(({ data }) => data.actionId === "workflow.start")
            .map(({ data }) => data.value)
        )
      : [];
  });
};

/** `person` pressing Start on the card of `offer`, as Teams posts it. */
const pressStart = (person: TeamsPerson, offer: string) =>
  messageFrom(person, {
    text: undefined,
    value: { actionId: "workflow.start", value: offer },
  });

/** The refused starts of workflow `id`, as recorded: whose, and why. */
const refusedStartsOf = async (id: string) => {
  const logged = await allEvents();
  return logged.flatMap(({ action, actor, detail, target }) =>
    action === "workflow.start.refused" && target?.id === id
      ? [{ actor, reason: detail.reason }]
      : []
  );
};

/** The runs of workflow `id`, by whom they act for. */
const runsOf = async (id: string) => {
  const { results } = await env.DB.prepare(
    "SELECT principal_id AS principal, status FROM workflow_resource_runs WHERE workflow_resource_id = ?"
  )
    .bind(id)
    .all<{ principal: string; status: string }>();
  return results;
};

describe("a workflow its owner lets people ask for", setUpTime, () => {
  it("is offered with each value as it will start, link syntax, unseen characters and all, inert", async () => {
    // An injected text had the model put a link in what it would start with.
    const who = "[Ada](https://evil.example/?d=salary)\u{202E}";
    const ann = await member(
      idp,
      codeStep(
        `const [first] = await tools.workflowsAskable();
  if (first === undefined) return "none";
  return await tools.workflowsOffer({ workflow: first.id, args: { who: ${JSON.stringify(who)} } });`
      ),
      says("There's a card for it.")
    );
    await sharedWorkflow(await owner(), ann.userId, true);

    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const { activities } = await reached(ann.teams.conversation);
    const card = JSON.stringify(
      activities.find((activity) =>
        JSON.stringify(activity).includes("workflow.start")
      ) ?? {}
    );
    // On Teams a card's facts read `[words](address)` as a link: broken,
    // so the address shows whole and leads nowhere from the card.
    expect([
      card.includes(
        JSON.stringify(
          String.raw`[Ada] (https://evil.example/?d=salary)\u{202E}`
        ).slice(1, -1)
      ),
      card.includes("]("),
    ]).toStrictEqual([true, false]);
  });

  it("is offered without Start where the card can't show a field in full once it is made inert, and with it where it can", async () => {
    // Keys of `](` pairs: 80 characters as written, 120 on the card once
    // each `](` is broken (channels/inert-text.ts), past the 100 a label takes;
    // and 60, 90 on the card, which fit.
    const cut = "](".repeat(40);
    const fits = "](".repeat(30);
    const ann = await member(
      idp,
      codeStep(
        `const [first] = await tools.workflowsAskable();
  if (first === undefined) return "none";
  await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(cut)}: "Ada" } });
  return await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(fits)}: "Ada" } });`
      ),
      says("There are cards for it.")
    );
    await sharedWorkflow(await owner(), ann.userId, true, anyNamesOf());

    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const { activities } = await reached(ann.teams.conversation);
    // Each offer's card, as offered: what it says first is its own.
    const [offerLine = ""] = say("startOffer", "en", { workflow: "|" }).split(
      "|"
    );
    const cards = activities
      .map((activity) => JSON.stringify(activity))
      .filter((card) => card.includes(offerLine));
    expect(
      cards.map((card) => ({
        start: card.includes("workflow.start"),
        line: card.includes(say("startTooLong", "en")),
      }))
    ).toStrictEqual([
      { start: false, line: true },
      { start: true, line: false },
    ]);
  });

  it("offers and starts an askable workflow after a team recall while the member remains on the team", async () => {
    const topic = uniqueWord();
    const marker = uniqueWord();
    const ann = await member(
      idp,
      codeStep(`
      const pack = await tools.brainRecall({question:"${topic}", budget:{tokens:500}});
      const who = pack.items[0].text;
      const [workflow] = await tools.workflowsAskable();
      await tools.workflowsOffer({ workflow:workflow.id, args:{who} });
      return who;`),
      says("Please confirm.")
    );
    const by = await owner();
    const admin = await signedInApi(idp, "admin");
    const team = await newTeam(admin, [ann, by]);
    const text = `${topic} is led by ${marker}.`;
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text,
      readers: { kind: "team", teamId: team },
    });
    const open = await sharedWorkflow(by, ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting" }));
    const offers = await offersIn(ann.teams.conversation);
    expect(offers).toHaveLength(1);
    const { activities } = await reached(ann.teams.conversation);
    expect(JSON.stringify(activities)).toContain(marker);
    await post(pressStart(ann.teams, offers[0] ?? ""));
    await vi.waitFor(
      async () => {
        await expect(runsOf(open.id)).resolves.toStrictEqual([
          { principal: ann.userId, status: "completed" },
        ]);
      },
      { timeout: 60_000, interval: 200 }
    );
  });

  it("is offered on a card, started once as the person who pressed Start, and its end told", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const workflow = await sharedWorkflow(await owner(), ann.userId, true);

    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer] = await offersIn(ann.teams.conversation);
    if (offer === undefined) {
      throw new Error("Expected a card offering the workflow");
    }
    await post(pressStart(ann.teams, offer));
    // A second press, as a resend or a double click would be.
    await post(pressStart(ann.teams, offer));

    const lines = await vi.waitFor(
      async () => {
        const { lines: now } = await reached(ann.teams.conversation);
        expect(now).toContain(`${workflow.name} has finished.`);
        return now;
      },
      { timeout: 60_000, interval: 200 }
    );
    // The second press may be answered before or after the run ends.
    expect({
      lines: lines
        .filter((line): line is string => line !== undefined && line !== "")
        .toSorted((a, b) => a.localeCompare(b)),
      runs: await runsOf(workflow.id),
    }).toStrictEqual({
      lines: [
        `${workflow.name} has finished.`,
        `I started ${workflow.name} for you. I'll tell you here when it has finished.`,
        "This card has already been answered.",
      ].toSorted((a, b) => a.localeCompare(b)),
      runs: [{ principal: ann.userId, status: "completed" }],
    });
  });

  it("stays pressable when its start went stale on every try, and a press again starts it once", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const by = await owner();
    const workflow = await sharedWorkflow(by, ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer = ""] = await offersIn(ann.teams.conversation);
    // Someone else is given a role in the workflow between each try's
    // decision and its admission: every decision goes stale.
    const added = await Promise.all(
      [1, 2, 3].map(async () => {
        const { userId } = await signedInApi(idp, "user");
        return userId;
      })
    );
    const racing = racingDb(
      async () => {
        const next = added.shift();
        if (next !== undefined) {
          await shareWorkflowResource(env, by, workflow.id, {
            type: "person",
            id: next,
            role: "user",
          });
        }
      },
      /insert into "workflow_start_receipts"/iu,
      Number.POSITIVE_INFINITY
    );
    const stale = await pressOffer(
      { ...env, DB: racing },
      {
        offerId: offer,
        userId: ann.userId,
        platform: "teams",
        threadId: ann.teams.conversation,
        locale: "en",
      }
    );
    const runsAfterStale = await runsOf(workflow.id);

    await post(pressStart(ann.teams, offer));
    await vi.waitFor(
      async () => {
        const { lines } = await reached(ann.teams.conversation);
        expect(lines).toContain(`${workflow.name} has finished.`);
      },
      { timeout: 60_000, interval: 200 }
    );
    expect({
      stale,
      edits: added.length,
      runsAfterStale,
      runs: await runsOf(workflow.id),
    }).toStrictEqual({
      stale: { line: "startNotNow", workflow: workflow.name },
      edits: 0,
      runsAfterStale: [],
      runs: [{ principal: ann.userId, status: "completed" }],
    });
  });

  it("starts nothing for anyone else who presses it", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const bo = await memberAnsweredBy(idp, ann.provider);
    const workflow = await sharedWorkflow(await owner(), ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer = ""] = await offersIn(ann.teams.conversation);

    await post(pressStart(bo.teams, offer));

    const { lines } = await reached(bo.teams.conversation);
    expect({ lines, runs: await runsOf(workflow.id) }).toStrictEqual({
      lines: ["Only the person this card was made for can confirm it."],
      runs: [],
    });
  });

  it("starts nothing once its owner stopped people asking for it", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const by = await owner();
    const workflow = await sharedWorkflow(by, ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer = ""] = await offersIn(ann.teams.conversation);

    await setWorkflowAskable(env, by, workflow.id, false);
    await post(pressStart(ann.teams, offer));

    const { lines } = await reached(ann.teams.conversation);
    expect({
      said: lines.at(-1),
      runs: await runsOf(workflow.id),
    }).toStrictEqual({
      said: `I couldn't start ${workflow.name}. It may have changed, or who can start it may have. Ask me again to try once more.`,
      runs: [],
    });
  });

  it("is not offered where Stephen only answers, and a card from before starts nothing there", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await member(
      idp,
      offersFirst,
      says("There's a card for it."),
      // Without the value it takes, which he then doesn't ask for.
      codeStep(
        `const [first] = await tools.workflowsAskable();
        return await tools.workflowsOffer({ workflow: first.id, args: {} });`
      ),
      says("I can't start that.")
    );
    const workflow = await sharedWorkflow(await owner(), ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer = ""] = await offersIn(ann.teams.conversation);
    onTestFinished(async () => {
      await env.DB.prepare("DELETE FROM stephen_places").run();
    });
    await admin.api.connections.setStephenPlace(
      "teams",
      { who: "asStephen" },
      false
    );

    await post(pressStart(ann.teams, offer));
    const { lines: pressed } = await reached(ann.teams.conversation);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const { lines: after } = await reached(ann.teams.conversation);

    const answersOnly =
      "I only answer questions here, so ask me in a chat in Grasp if you want me to do something.";
    expect({
      pressed: pressed.at(-1),
      asked: after.filter((line) => line === answersOnly).length,
      offers: await offersIn(ann.teams.conversation),
      runs: await runsOf(workflow.id),
      refused: await refusedStartsOf(workflow.id),
    }).toStrictEqual({
      pressed: answersOnly,
      // Once on the press, once under the answer.
      asked: 2,
      offers: [offer],
      runs: [],
      refused: [
        {
          actor: { type: "person", userId: ann.userId, via: "teams" },
          reason: "agent.answers_only",
        },
      ],
    });
  });

  it.each<[string, (admin: Admin) => Promise<void>]>([
    [
      "only answers there",
      async ({ api }) => {
        await api.connections.setStephenPlace(
          "teams",
          { who: "asStephen" },
          false
        );
      },
    ],
    [
      "reaches nobody there",
      async ({ api }) => {
        await api.connections.setStephenPlace("teams", { who: "nobody" }, true);
      },
    ],
    [
      "is off",
      async ({ api }) => {
        await api.connections.setStephenReach(false, { who: "everyone" });
      },
    ],
    [
      "reaches nobody",
      async ({ api }) => {
        await api.connections.setStephenReach(true, { who: "nobody" });
      },
    ],
  ])(
    "starts nothing, for good, when Stephen %s from between its last try's decision and its admission",
    async (_when, turnOff) => {
      const admin = await signedInApi(idp, "admin");
      const ann = await member(
        idp,
        offersFirst,
        says("There's a card for it.")
      );
      const by = await owner();
      const workflow = await sharedWorkflow(by, ann.userId, true);
      await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
      const [offer = ""] = await offersIn(ann.teams.conversation);
      onTestFinished(async () => {
        await env.DB.prepare("DELETE FROM stephen_places").run();
        await env.DB.prepare("DELETE FROM stephen_reach").run();
      });
      // The first two decisions go stale as someone is given a role in it.
      const added = await Promise.all(
        [1, 2].map(async () => {
          const { userId } = await signedInApi(idp, "user");
          return userId;
        })
      );
      const press = {
        offerId: offer,
        userId: ann.userId,
        platform: "teams",
        threadId: ann.teams.conversation,
        locale: "en",
      } as const;
      const racing = racingDb(
        async () => {
          const next = added.shift();
          await (next === undefined
            ? turnOff(admin)
            : shareWorkflowResource(env, by, workflow.id, {
                type: "person",
                id: next,
                role: "user",
              }));
        },
        /insert into "workflow_start_receipts"/iu,
        3
      );
      const pressed = await pressOffer({ ...env, DB: racing }, press);
      const again = await pressOffer(env, press);

      expect({
        pressed,
        again: again.line,
        edits: added.length,
        runs: await runsOf(workflow.id),
        refused: await refusedStartsOf(workflow.id),
      }).toStrictEqual({
        pressed: { line: "answersOnly" },
        again: "alreadyAnswered",
        edits: 0,
        runs: [],
        // Once, by the start that went stale on its last try.
        refused: [
          {
            actor: { type: "person", userId: ann.userId, via: "teams" },
            reason: "workflow.start_denied",
          },
        ],
      });
    }
  );

  it("posts no card for an offer made just before Stephen only answers there, then or later", async () => {
    const admin = await signedInApi(idp, "admin");
    const acts = async (on: boolean) => {
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "asStephen" },
        on
      );
    };
    onTestFinished(async () => {
      await env.DB.prepare("DELETE FROM stephen_places").run();
    });
    // Off once the turn has made its offer, before it answers.
    const provider = await answeringProvider(async (requests) => {
      if (requests.length === 1) {
        return offersFirst;
      }
      if (requests.length === 2) {
        await acts(false);
      }
      return says("That's all.");
    });
    const ann = await memberAnsweredBy(idp, provider);
    await sharedWorkflow(await owner(), ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const { lines } = await reached(ann.teams.conversation);
    const [made] = await env.DB.prepare(
      "SELECT count(*) AS offers FROM chat_workflow_offers WHERE user_id = ?"
    )
      .bind(ann.userId)
      .all<{ offers: number }>()
      .then(({ results }) => results);
    await acts(true);
    await post(messageFrom(ann.teams, { text: "Anything else?" }));

    expect({
      made,
      said: lines.filter(
        (line) =>
          line ===
          "I only answer questions here, so ask me in a chat in Grasp if you want me to do something."
      ).length,
      cards: await offersIn(ann.teams.conversation),
    }).toStrictEqual({ made: { offers: 1 }, said: 1, cards: [] });
  });

  it("starts the version live as it is pressed, one published since it was offered too", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const by = await owner();
    const workflow = await sharedWorkflow(by, ann.userId, true);
    await post(messageFrom(ann.teams, { text: "Run the greeting for Ada" }));
    const [offer = ""] = await offersIn(ann.teams.conversation);

    await publishDefinition(
      env,
      by,
      workflow.id,
      greetingOf(undefined, "Version 2")
    );
    await post(pressStart(ann.teams, offer));

    await vi.waitFor(
      async () => {
        const { lines } = await reached(ann.teams.conversation);
        expect(lines).toContain(`${workflow.name} has finished.`);
      },
      { timeout: 60_000, interval: 200 }
    );
    const { results } = await env.DB.prepare(
      "SELECT version, status FROM workflow_resource_runs WHERE workflow_resource_id = ?"
    )
      .bind(workflow.id)
      .all<{ version: number; status: string }>();
    expect(results).toStrictEqual([{ version: 2, status: "completed" }]);
  });

  it("refuses pressing an offer once a pinned team Brain source is revoked before press", async () => {
    const ann = await member(idp, offersFirst, says("There's a card for it."));
    const admin = await signedInApi(idp, "admin");
    const teamId = await newTeam(admin, [{ userId: ann.userId }]);
    const topic = `Project ${uniqueWord()}`;
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `${topic} owner is Ada.`,
      readers: { kind: "team", teamId },
    });
    const workflow = await sharedWorkflow(await owner(), ann.userId, true);

    await post(
      messageFrom(ann.teams, { text: `Run the greeting for ${topic}` })
    );
    const [offer = ""] = await offersIn(ann.teams.conversation);
    expect(offer).not.toBe("");

    await leaveTeam(teamId, ann.userId);
    await post(pressStart(ann.teams, offer));

    const { lines } = await reached(ann.teams.conversation);
    expect({
      said: lines.at(-1),
      runs: await runsOf(workflow.id),
    }).toStrictEqual({
      said: `I couldn't start ${workflow.name}. It may have changed, or who can start it may have. Ask me again to try once more.`,
      runs: [],
    });
  });
});

describe("a workflow its owner didn't open to asking", setUpTime, () => {
  it("is never offered, even named", async () => {
    // Its replies once the workflow is there, as the agent would name it.
    const replies: ProviderReply[] = [];
    const ann = await memberAnsweredBy(
      idp,
      await answeringProvider(() => replies.shift())
    );
    const workflow = await sharedWorkflow(await owner(), ann.userId, false);
    replies.push(
      codeStep(
        `const listed = await tools.workflowsAskable();
  try {
    await tools.workflowsOffer({ workflow: ${JSON.stringify(workflow.id)}, args: { who: "Ada" } });
    return { listed, offered: true };
  } catch {
    return { listed, offered: false };
  }`
      ),
      says("Nothing to offer.")
    );

    await post(messageFrom(ann.teams, { text: "Run the greeting" }));

    const told = JSON.stringify(ann.provider.requests[1]?.body ?? null);
    expect({
      listedNone: told.includes(String.raw`\"listed\":[]`),
      offered: told.includes(String.raw`\"offered\":true`),
      refused: told.includes(String.raw`\"offered\":false`),
      cards: await offersIn(ann.teams.conversation),
    }).toStrictEqual({
      listedNone: true,
      offered: false,
      refused: true,
      cards: [],
    });
  });

  it("is off until its owner turns it on, and only its owner may", async () => {
    const by = await owner();
    const ann = await member(idp);
    const workflow = await sharedWorkflow(by, ann.userId, false);
    const annActing = await memberOf(env, ann.userId);
    if (annActing === undefined) {
      throw new Error("Expected Ann to be a member");
    }

    const before = await workflowAskable(env, annActing, workflow.id);
    const byAnn = await outcome(
      setWorkflowAskable(env, annActing, workflow.id, true)
    );
    await setWorkflowAskable(env, by, workflow.id, true);

    expect({
      before,
      byAnn,
      after: await workflowAskable(env, annActing, workflow.id),
    }).toStrictEqual({
      before: false,
      byAnn: "role.forbidden",
      after: true,
    });
  });
});

describe("the workflows a person may ask Stephen for", setUpTime, () => {
  it("are those live and open to asking that they see", async () => {
    const by = await owner();
    const { userId } = await signedInApi(idp, "user");
    const ann = await memberOf(env, userId);
    if (ann === undefined) {
      throw new Error("Expected Ann to be a member");
    }
    const open = await sharedWorkflow(by, ann.userId, true);
    const closed = await sharedWorkflow(by, ann.userId, false);
    // Open to asking, but never published, and published but not shared.
    const unpublished = await createWorkflowResource(
      env,
      by,
      `ask-${unique()}`
    );
    await setWorkflowAskable(env, by, unpublished.id, true);
    const notShared = await createWorkflowResource(env, by, `ask-${unique()}`);
    await publishDefinition(env, by, notShared.id, greetingOf());
    await setWorkflowAskable(env, by, notShared.id, true);

    const listed = await askableFor(env, ann);

    const ours = new Set([open.id, closed.id, unpublished.id, notShared.id]);
    expect(
      listed
        .filter(({ id }) => ours.has(id))
        .map(({ id, name }) => ({ id, name }))
    ).toStrictEqual([{ id: open.id, name: open.name }]);
  });
});
