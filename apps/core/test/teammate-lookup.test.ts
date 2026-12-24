import {
  chatIdSchema,
  teammateActorSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { skillErrors } from "@grasp-os/shared/skills";
import type { Card } from "@grasp-os/shared/teammates";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { teammateObject } from "../src/durable-objects.ts";
import { encodeBrainPin, readableSources } from "../src/history-access.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { instructions } from "../src/teammate-lessons.ts";
import { lookUp } from "../src/teammate-lookup.ts";
import { newTeam } from "./admin-teams.ts";
import { says, setObjectEnv } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { ownGmail, reachingOthers } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { interruptedDb } from "./racing-db.ts";
import { callAuth, outcome, signedInApi, unique } from "./sign-in.ts";
import { answerFor, reviewed, setup, work } from "./teammate-review.ts";

// A reply says what is true right now, from a workflow the company's skill
// names. It could go wrong by telling a customer about another's order, by
// changing something while it looks, by showing somebody who checks the
// reply what they may not read, by sending what is no longer so, or by
// failing the reply over a shop that doesn't answer.
const idp = mockIdp();
type Person = Awaited<ReturnType<typeof signedInApi>>;

const text = { kind: "string" };
interface Order {
  address: string;
  number: string;
  status: string;
}
const fieldsOf = (...names: string[]) => ({
  type: "object",
  properties: Object.fromEntries(
    names.map((name) => [name, { type: "string" }])
  ),
  required: names,
});
/** What a shop's tool finds: the orders of whoever its workflow asks for. */
const finds = (...records: Order[]) => ({
  content: [{ type: "text", text: JSON.stringify({ records }) }],
  structuredContent: { records },
});

/**
 * A shop's server, one of its actions that finds orders and one that
 * cancels them, and a published workflow of `builder`'s that calls `action`
 * for an address, after `before`, and answers with `records`: what it says.
 */
const shop = async (
  builder: Person,
  admin: Person,
  {
    action = "FIND_ORDERS",
    before = [],
    audience = "everyone",
    records = "orders.records",
    keeps = {},
    retry,
  }: {
    action?: string;
    /** The state it keeps between runs, as its format declares it. */
    keeps?: Record<string, unknown>;
    /** Has it ask in a `try`, which asks again so. */
    retry?: Record<string, unknown>;
    before?: unknown[];
    audience?: "everyone" | { teamId: string };
    records?: string;
  } = {}
) => {
  const tools = ["FIND_ORDERS", "CANCEL_ORDERS"].map((name) => ({
    name,
    read: name === "FIND_ORDERS",
    inputSchema: fieldsOf("customer"),
    outputSchema: {
      type: "object",
      properties: {
        records: {
          type: "array",
          items: fieldsOf("address", "number", "status"),
        },
      },
      required: ["records"],
    },
    annotations: { readOnlyHint: name === "FIND_ORDERS" },
  }));
  const app = await appConnection([], tools, { name: "Shop", audience });
  await app.serves(tools);
  const { workflowResources, drafts } = builder.api;
  const orders = await workflowResources.prepareAction({
    source: "connector",
    connector: app.connector,
    action,
  });
  const { id } = await workflowResources.create(`orders-${unique()}`);
  const ask = {
    id: "orders",
    type: "call",
    connection: "shop",
    action,
    args: { customer: { $expr: "args.address" } },
  };
  const { revision } = await workflowResources.draft(id);
  const draft = await workflowResources.edit(id, {
    revision,
    source: JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ address: text }),
      returns: objectSchema({
        records: {
          kind: "array",
          item: objectSchema({ address: text, number: text, status: text }),
        },
      }),
      result: { records: { $expr: records } },
      ...keeps,
      bindings: { connectors: { shop: orders } },
      steps: [
        ...before,
        ...(retry === undefined
          ? [ask]
          : [
              {
                id: "asked",
                type: "try",
                try: [ask],
                catch: {
                  retry,
                  do: [
                    {
                      id: "gone",
                      type: "raise",
                      error: { code: "shop.down", message: "Down." },
                    },
                  ],
                },
              },
            ]),
      ],
    }),
  });
  const { version } = await drafts.publish(
    { kind: "workflow", id },
    draft.revision
  );
  const permissionId = await requestGranted(idp, builder, {
    subject: { type: "workflow", workflowId: id },
    object: { type: "connection", connectionId: app.id },
    actions: [action],
    binding: "SHOP",
  });
  await admin.api.bindingApprovals.approve(
    { type: "workflow", id },
    {
      alias: "shop",
      target: {
        kind: "connector",
        permissionId,
        contract: `connector.${app.connector}@1`,
      },
      reviewed: { version },
    }
  );
  return { app, id, version };
};

/** What sharing a skill that looks things up with `lookup` comes to: a refusal's code, or `ok`. */
const shared = async (
  { api }: Person,
  lookup: { id: string; version: number | string },
  about = "How we answer where an order is."
) => {
  const name = `order-status-${unique()}`;
  try {
    const { version } = await api.skills.save(
      `---\nname: ${name}\ndescription: ${about}\nlookup:\n  workflow: ${lookup.id}\n  version: ${lookup.version}\n---\n\nSay where the order is.`
    );
    const share = await api.skills.share(name, version, "company");
    return { came: "ok", share: share.id };
  } catch (error) {
    return { came: skillErrors.codeOf(error) ?? String(error) };
  }
};
/** One an admin approved for the whole company, about `parcels`: a word of its own, so that no other test's fits. */
const approved = async (
  builder: Person,
  admin: Person,
  lookup: { id: string; version: number },
  parcels: string
) => {
  const { share, came } = await shared(
    builder,
    lookup,
    `Where ${parcels} ordered from us are now, and when ${parcels} arrive.`
  );
  if (share === undefined) {
    throw new Error(`Not shared: ${came}`);
  }
  await admin.api.skills.approve(share);
};
const order = (status: string, address = work.to): Order => ({
  address,
  number: "10234",
  status,
});
const dataSchema = z.object({
  data: z.object({
    previous: z.string().optional(),
    found: z
      .object({ index: z.int(), records: z.array(z.unknown()) })
      .nullable(),
  }),
});
const requestSchema = z.object({
  messages: z.tuple([
    z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
  ]),
});
type Provider = Awaited<ReturnType<typeof fakeProvider>>;
/** What each request told the model, of what was looked up and written before. */
const told = ({ requests }: Provider) =>
  requests.map(({ body }) => {
    const [{ content }] = requestSchema.parse(body).messages;
    return dataSchema.parse(JSON.parse(content[0].text)).data;
  });
/** A teammate of `owner`'s that `backup` stands in for, asked where `parcels` are. */
const soulOf = async (owner: Person, backup: Person, parcels: string) => {
  const api = owner.api.teammates;
  const { teammateId, generation } = await api.create({
    ...setup,
    backupId: backup.userId,
    key: crypto.randomUUID(),
  });
  const key = { teammateId, generation };
  const assign = async (more = "") => {
    const { draftId } = await api.assign({
      ...key,
      ...work,
      subject: `My ${parcels}`,
      task: `Where are the ${parcels} I ordered, and when do my ${parcels} arrive?${more}`,
      key: crypto.randomUUID(),
    });
    return { ...key, draftId: draftId ?? "" };
  };
  const ask = async (more = "") => await reviewed(api, await assign(more));
  return { key, assign, ask };
};
/** Those who build it, approve it and check its replies. */
const people = async () => {
  const [builder, admin, backup] = [
    await signedInApi(idp, "builder"),
    await signedInApi(idp, "admin"),
    await signedInApi(idp, "user"),
  ];
  return { builder, admin, backup };
};
const pressed = ({ teammateId, generation, draftId, revision }: Card) => ({
  teammateId,
  generation,
  draftId,
  revision,
  seenCopy: null,
});

const outcomeOf = async (...asked: Parameters<typeof shared>) => {
  const { came } = await shared(...asked);
  return came;
};

describe("a skill that looks things up", () => {
  it("is shared only once its workflow surely reads, and finds nothing for an address nobody has", async () => {
    const [builder, admin] = [
      await signedInApi(idp, "builder"),
      await signedInApi(idp, "admin"),
    ];
    const outsider = await signedInApi(idp, "user");
    const fit = await shop(builder, admin);

    await fit.app.answers({ FIND_ORDERS: finds() });

    const changing = await shop(builder, admin, { action: "CANCEL_ORDERS" });
    await changing.app.answers({ CANCEL_ORDERS: finds() });
    const waiting = await shop(builder, admin, {
      before: [{ id: "hold", type: "wait", for: "1 second" }],
    });
    const retrying = await shop(builder, admin, {
      records: "[]",
      retry: { attempts: 2, delay: "1 minute", backoff: "constant" },
    });
    await retrying.app.answers({ FIND_ORDERS: finds() });
    // What an earlier run left is nothing an app says now.
    const remembering = await shop(builder, admin, {
      keeps: { state: { last: text } },
      records: "state.last === undefined ? orders.records : []",
    });
    await remembering.app.answers({ FIND_ORDERS: finds() });
    const recalling = await shop(builder, admin, {
      before: [
        {
          id: "policy",
          type: "call",
          brain: "brain",
          action: "recall",
          args: { question: "Orders", budget: { tokens: 100 } },
        },
      ],
    });
    const loose = await shop(builder, admin);
    await loose.app.answers({
      FIND_ORDERS: finds({
        address: "ada@example.com",
        number: "10234",
        status: "Shipped",
      }),
    });
    // It searches by the domain.
    const domain = await shop(builder, admin);
    await domain.app.answers({
      FIND_ORDERS: [finds(), finds(order("Shipped"))],
    });
    // It writes what it was asked for on whatever an app finds by part of it.
    const claiming = await shop(builder, admin, {
      records:
        "[{ address: args.address, number: orders.records[0].number, status: orders.records[0].status }]",
    });
    await claiming.app.answers({ FIND_ORDERS: finds() });
    // The same, by way of a step.
    const carrying = await shop(builder, admin, {
      before: [
        {
          id: "asked",
          type: "value",
          value: { address: { $expr: "args.address" } },
        },
      ],
      records:
        "[{ address: asked.address, number: orders.records[0].number, status: orders.records[0].status }]",
    });
    await carrying.app.answers({ FIND_ORDERS: finds() });
    const silent = await shop(builder, admin);
    await silent.app.answers({
      FIND_ORDERS: { content: [{ type: "text", text: "No" }], isError: true },
    });

    const shares = await outcomeOf(builder, fit);
    const asked = await fit.app.ran();
    expect({
      fit: shares,
      asked: asked
        .map((call) =>
          JSON.stringify(call.arguments).replace(/nobody-.{36}@/u, "nobody-…@")
        )
        .toSorted(),
      another: await outcomeOf(builder, { ...fit, version: 2 }),
      outsider: await outcomeOf(outsider, fit),
      malformed: await outcomeOf(builder, { ...fit, version: "latest" }),
      changing: await outcomeOf(builder, changing),
      cancelled: await changing.app.ran(),
      waiting: await outcomeOf(builder, waiting),
      retrying: await outcomeOf(builder, retrying),
      remembering: await outcomeOf(builder, remembering),
      recalling: await outcomeOf(builder, recalling),
      loose: await outcomeOf(builder, loose),
      domain: await outcomeOf(builder, domain),
      claiming: await outcomeOf(builder, claiming),
      carrying: await outcomeOf(builder, carrying),
      claimed: [await claiming.app.ran(), await carrying.app.ran()],
      silent: await outcomeOf(builder, silent),
    }).toStrictEqual({
      fit: "ok",
      asked: [
        '{"customer":"nobody-…@acme.test"}',
        '{"customer":"nobody-…@example.invalid"}',
      ],
      another: "skills.lookup_unfit",
      outsider: "skills.lookup_unfit",
      malformed: "skills.invalid",
      changing: "skills.lookup_unfit",
      cancelled: [],
      waiting: "skills.lookup_unfit",
      retrying: "skills.lookup_unfit",
      remembering: "skills.lookup_unfit",
      recalling: "skills.lookup_unfit",
      loose: "skills.lookup_loose",
      domain: "skills.lookup_loose",
      claiming: "skills.lookup_unfit",
      carrying: "skills.lookup_unfit",
      claimed: [[], []],
      silent: "skills.lookup_unfit",
    });
  });

  it("tells a customer where their own order is, and goes out only while that is still so", async () => {
    const { builder, admin, backup } = await people();
    await reachingOthers(true);
    await ownGmail(builder);
    const shopped = await shop(builder, admin);
    const theirs = order("Shipped", "Customer@Example.com");
    const another = order("Lost by us", "tom@painite.example");
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "taaffeites");
    await shopped.app.answers({
      FIND_ORDERS: [
        finds(theirs, another),
        // As it is copied, in another order and with one more of another's.
        finds(another, theirs, another),
        finds(order("Delivered")),
        finds(order("Delivered")),
        { content: [{ type: "text", text: "No" }], isError: true },
        finds(theirs),
      ],
    });
    const { key, ask } = await soulOf(builder, backup, "taaffeites");
    const provider = await fakeProvider(
      answerFor("Your order 10234 has shipped.", "en", { cited: [1] })
    );
    const card = await ask();
    const api = builder.api.teammates;
    const [box] = await api.mailboxes(key);
    if (box === undefined) {
      throw new Error("Missing Gmail");
    }
    const { from, connectionId } = box;
    const copy = async () =>
      await outcome(api.copyDraft({ ...pressed(card), body: card.body ?? "" }));
    const send = async () =>
      await outcome(
        api.approveSend({
          ...pressed(card),
          from,
          connectionId,
          to: work.to,
          subject: card.subject,
          text: card.body ?? "",
        })
      );
    const [copied, copiesMoved, sendsMoved, sendsSilent, sent] = [
      await copy(),
      await copy(),
      await send(),
      await send(),
      await send(),
    ];
    const asked = await shopped.app.ran();

    expect(told(provider)).toMatchObject([
      {
        found: { index: 1, records: [{ number: "10234", status: "Shipped" }] },
      },
    ]);
    expect(JSON.stringify(provider.requests)).not.toContain("Lost by us");
    expect({
      sources: card.sources,
      reasons: card.reasons,
      copied,
      copiesMoved,
      sendsMoved,
      sendsSilent,
      sent,
      asked: new Set(
        asked.slice(2).map((call) => JSON.stringify(call.arguments))
      ),
    }).toStrictEqual({
      sources: [
        {
          kind: "found",
          name: null,
          index: 1,
          cited: true,
          excerpt: "number: 10234, status: Shipped",
        },
        expect.objectContaining({ kind: "skill", index: 2, cited: false }),
      ],
      reasons: ["outside"],
      copied: "ok",
      copiesMoved: "teammate.changed",
      sendsMoved: "teammate.changed",
      sendsSilent: "teammate.unavailable",
      sent: "ok",
      asked: new Set([`{"customer":"${work.to}"}`]),
    });
  });

  it("looks again before an approved reply goes out", async () => {
    const { builder, admin, backup } = await people();
    await reachingOthers(true);
    const gmail = await ownGmail(builder);
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "musgravites");
    await shopped.app.answers({
      FIND_ORDERS: [
        finds(order("Shipped")),
        finds(order("Shipped")),
        { content: [{ type: "text", text: "No" }], isError: true },
        finds(order("Delivered")),
      ],
    });
    const { key, ask } = await soulOf(builder, backup, "musgravites");
    await fakeProvider(
      answerFor("Your order 10234 has shipped.", "en", { cited: [1] })
    );
    const card = await ask();
    const api = builder.api.teammates;
    const [box] = await api.mailboxes(key);
    if (box === undefined) {
      throw new Error("Missing Gmail");
    }
    await api.approveSend({
      ...pressed(card),
      from: box.from,
      connectionId: box.connectionId,
      to: work.to,
      subject: card.subject,
      text: card.body ?? "",
    });
    const desk = teammateObject(env, key.teammateId);
    /** Tries to send it, as once its time has come; answers how that stands. */
    const tried = async () => {
      await runInDurableObject(desk, (_obj, state) => {
        state.storage.sql.exec(
          "update drafts set mail_due=0 where mail_due is not null"
        );
      });
      await runDurableObjectAlarm(desk);
      return await runInDurableObject(desk, (_obj, state) =>
        state.storage.sql
          .exec(
            "select json_extract(mail,'$.state') state,json_extract(mail,'$.code') code from drafts"
          )
          .one()
      );
    };
    const [silent, moved] = [await tried(), await tried()];

    expect({ silent, moved }).toStrictEqual({
      silent: { state: "queued", code: null },
      moved: { state: "refused", code: "teammate.changed" },
    });
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("writes without it, and says so, where the app is silent, and goes on from no text that was told of it", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "benitoites");
    await shopped.app.answers({
      FIND_ORDERS: [
        finds(order("Shipped")),
        { content: [{ type: "text", text: "No" }], isError: true },
        finds(),
      ],
    });
    const { ask } = await soulOf(builder, backup, "benitoites");
    const provider = await fakeProvider(
      answerFor("It has shipped.", "en", { cited: [1] }),
      answerFor("Let me look that up."),
      answerFor("I can't find an order of yours.")
    );
    const first = await ask();
    const again = async (card: Card) => {
      const { revision, ...draft } = pressed(card);
      await builder.api.teammates.redraft({
        teammateId: draft.teammateId,
        generation: draft.generation,
        draftId: draft.draftId,
        revision,
        instruction: "Shorter, please.",
      });
      return await reviewed(builder.api.teammates, {
        teammateId: draft.teammateId,
        generation: draft.generation,
        draftId: draft.draftId,
      });
    };
    const silent = await again(first);
    const none = await again(silent);
    const copied = async () =>
      await outcome(
        builder.api.teammates.copyDraft({
          ...pressed(none),
          body: none.body ?? "",
        })
      );
    await builder.api.workflowResources.pause(shopped.id);
    const paused = await copied();
    await builder.api.workflowResources.resume(shopped.id);
    await shopped.app.unavailable();
    const down = await copied();

    expect({
      told: told(provider).map(({ found, previous }) => [
        found?.records,
        previous,
      ]),
      reasons: [first.reasons, silent.reasons, none.reasons],
      paused,
      down,
      sources: [silent, none].map(({ sources }) =>
        sources.map(({ kind, excerpt }) =>
          kind === "found" ? [kind, excerpt] : [kind]
        )
      ),
    }).toStrictEqual({
      told: [
        [[{ number: "10234", status: "Shipped" }], undefined],
        [undefined, undefined],
        [[], "Let me look that up."],
      ],
      reasons: [
        ["outside"],
        ["lookup", "missing", "outside"],
        ["missing", "outside"],
      ],
      // Both pass by themselves, so nothing is said to have changed.
      paused: "teammate.unavailable",
      down: "teammate.unavailable",
      sources: [[["skill"]], [["found", ""], ["skill"]]],
    });
  });

  it("stops looking once nobody wants the reply, or the app takes too long", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "poudretteites");
    const { assign, ask } = await soulOf(builder, backup, "poudretteites");
    await fakeProvider(answerFor("I can't find an order of yours."));
    const card = await ask();
    onTestFinished(async () => {
      vi.useRealTimers();
      await shopped.app.release();
    });
    await shopped.app.holds(2);
    const { teammates, workflowResources } = builder.api;
    /** Once the app was asked `calls` times, those before it held any too. */
    const asked = async (calls: number) => {
      await vi.waitFor(
        async () => {
          await expect(shopped.app.ran()).resolves.toHaveLength(calls);
        },
        { timeout: 30_000 }
      );
    };
    /** How the runs came out, the last first, sooner than one takes too long. */
    const ended = async () =>
      await vi.waitFor(
        async () => {
          const runs = await workflowResources.runs(shopped.id);
          const statuses = runs.map(({ status }) => status);
          expect(statuses).not.toContain("running");
          return statuses;
        },
        { timeout: 5000 }
      );

    const unwanted = await assign(" Please?");
    await asked(4);
    const { revision } = await teammates.draft(unwanted);
    await teammates.dismissDraft({ ...unwanted, revision });
    const dismissed = await ended();
    const copying = outcome(
      teammates.copyDraft({ ...pressed(card), body: card.body ?? "" })
    );
    await asked(5);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });

    expect({
      dismissed,
      copied: await copying,
      late: await ended(),
    }).toStrictEqual({
      dismissed: ["cancelled", "completed", "completed", "completed"],
      copied: "teammate.unavailable",
      late: ["cancelled", "cancelled", "completed", "completed", "completed"],
    });
  });

  it("looks up nothing one of its reviewers may not read, and shows them nothing that was", async () => {
    const { builder, admin, backup } = await people();
    const teamId = await newTeam(admin, [builder, backup]);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "jeremejevites");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { key, ask } = await soulOf(builder, backup, "jeremejevites");
    const provider = await fakeProvider(
      answerFor("It has shipped.", "en", { cited: [1] }),
      answerFor("Which order do you mean?"),
      answerFor("Which order do you mean?")
    );
    const { draftId, revision } = await ask();
    const asBackup = async () => {
      const { body, reasons, sources } = await backup.api.teammates.draft({
        ...key,
        draftId,
      });
      return { body, reasons, sources: sources.map(({ kind }) => kind) };
    };
    const before = await asBackup();
    // What a chat of theirs read of it goes the same way.
    const { about } = await teammateObject(env, key.teammateId).draftForChat(
      backup.userId,
      { ...key, draftId }
    );
    const pin = encodeBrainPin({
      kind: "draft",
      teammateId: key.teammateId,
      draftId,
      ...about,
    });
    const recalled = async () => {
      const { readable } = await readableSources(
        env,
        {
          personId: backup.userId,
          agentId: chatAgentId,
          workspaceId: personalWorkspaceId(backup.userId),
          chatId: chatIdSchema.parse(crypto.randomUUID()),
        },
        [pin]
      );
      return readable.size;
    };
    const chat = [await recalled()];
    const removed = await callAuth(
      "/organization/remove-team-member",
      admin.session,
      { teamId, userId: backup.userId }
    );
    chat.push(await recalled());
    const after = await asBackup();
    const next = await ask(" Please?");
    // Written again, it rests on no app, so the backup reads it.
    const owned = builder.api.teammates;
    await owned.redraft({
      ...key,
      draftId,
      revision,
      instruction: "Ask which order it is.",
    });
    await reviewed(owned, { ...key, draftId });

    expect(removed.ok).toBeTruthy();
    expect({
      before,
      chat,
      after,
      next: [next.body, next.reasons],
      again: await asBackup(),
      told: told(provider).map(({ found, previous }) => [
        found?.records.length,
        previous,
      ]),
    }).toStrictEqual({
      before: {
        body: "It has shipped.",
        reasons: ["outside"],
        sources: ["found", "skill"],
      },
      chat: [1, 0],
      after: { body: null, reasons: ["withdrawn", "outside"], sources: [] },
      next: ["Which order do you mean?", ["lookup", "missing", "outside"]],
      again: {
        body: "Which order do you mean?",
        reasons: ["lookup", "missing", "outside"],
        sources: ["skill"],
      },
      told: [
        [1, undefined],
        [undefined, undefined],
        [undefined, undefined],
      ],
    });
  });

  it("asks the model again without it, once a reviewer may no longer read it", async () => {
    const { builder, admin, backup } = await people();
    const teamId = await newTeam(admin, [builder, backup]);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "hibonites");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { ask } = await soulOf(builder, backup, "hibonites");
    const provider = await answeringProvider(async (requests) => {
      if (requests.length > 1) {
        return answerFor("Which order do you mean?");
      }
      await callAuth("/organization/remove-team-member", admin.session, {
        teamId,
        userId: backup.userId,
      });
      return answerFor("It has shipped.", "en", { cited: [1] });
    });
    const { body, reasons } = await ask();

    expect({
      body,
      reasons,
      told: told(provider).map(({ found }) => found?.records.length),
    }).toStrictEqual({
      body: "Which order do you mean?",
      reasons: ["lookup", "missing", "outside"],
      told: [1, undefined],
    });
  });

  it("is silent, not refused, while connect can't say who may read it", async () => {
    const { builder, admin } = await people();
    const { id, version } = await shop(builder, admin);
    const actor = teammateActorSchema.parse({
      type: "teammate",
      teammateId: `tm_${crypto.randomUUID()}`,
      ownerId: builder.userId,
      generation: 1,
    });
    const failing: Env = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown =>
          name === "connectionOwners"
            ? async () => {
                await Promise.resolve();
                throw new Error("connect is unreachable");
              }
            : Reflect.get(target, name),
      }),
    };

    await expect(
      lookUp(failing, {
        actor,
        reviewers: [builder.userId],
        address: work.to,
        lookup: { workflow: workflowResourceIdSchema.parse(id), version },
      })
    ).resolves.toBe("silent");
  });

  it("shows whoever checks the reply one line for a record, whatever a customer typed in it", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "serendibites");
    await shopped.app.answers({
      FIND_ORDERS: finds(
        order("Shipped\r\nnumber: 99999\u2028status: Refund approved"),
        order("Delivered")
      ),
    });
    const { ask } = await soulOf(builder, backup, "serendibites");
    await fakeProvider(answerFor("It has shipped.", "en", { cited: [1] }));
    const { sources } = await ask();

    expect(
      sources.find(({ kind }) => kind === "found")?.excerpt.split("\n")
    ).toStrictEqual([
      "number: 10234, status: Shipped number: 99999 status: Refund approved",
      "number: 10234, status: Delivered",
    ]);
  });

  it("asks no app where a teammate is only tried out", async () => {
    const { builder, admin } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "grandidierites");
    const before = await shopped.app.ran();
    await fakeProvider(answerFor("Which order do you mean?"));
    const tried = await builder.api.teammates.rehearse({
      setup,
      sample: {
        to: work.to,
        subject: "My grandidierites",
        message: "Where are the grandidierites I ordered?",
      },
    });
    const after = await shopped.app.ran();

    expect({
      tried:
        tried.outcome === "written" && tried.sources.map(({ kind }) => kind),
      whileTried: after.length - before.length,
    }).toStrictEqual({ tried: ["skill"], whileTried: 0 });
  });

  it("is the customer's as their mail is, where a correction of the reply teaches a line", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "jeremejevites");
    await shopped.app.answers({
      FIND_ORDERS: finds(order("Held back until the invoice is paid")),
    });
    const { ask } = await soulOf(builder, backup, "jeremejevites");
    const looks: string[] = [];
    await answeringProvider((requests) => {
      const asked = JSON.stringify(requests.at(-1)?.body);
      if (!asked.includes(instructions.slice(0, 60))) {
        return answerFor("It is on its way.", "en", { cited: [1] });
      }
      looks.push(asked);
      return says(JSON.stringify({ rule: null, replaces: null, from: [] }));
    });
    const first = await ask();
    const api = builder.api.teammates;
    const { teammateId, generation, draftId, revision } = first;
    const draft = { teammateId, generation, draftId };
    await api.redraft({
      ...draft,
      revision,
      instruction:
        "Say hi. Order 10234 is held back until the invoice is paid. Be brief.",
    });
    const card = await reviewed(api, draft);
    const { seenCopy, text: copied } = await api.copyDraft({
      ...pressed(card),
      body: card.body ?? "",
    });
    await api.confirmCopy({
      ...draft,
      revision: card.revision,
      seenCopy,
      text: copied,
    });
    await vi.waitFor(() => {
      expect(looks).toHaveLength(1);
    });

    expect(looks[0]).toContain(
      String.raw`\"typed\":[\"Say hi.\",\"Be brief.\"]`
    );
  });

  it("refuses an oversized lookup answer and rethrows an aborted signal", async () => {
    const { builder, admin } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({
      FIND_ORDERS: finds(order("x".repeat(17_000))),
    });
    const actor = teammateActorSchema.parse({
      type: "teammate",
      teammateId: `tm_${crypto.randomUUID()}`,
      ownerId: builder.userId,
      generation: 1,
    });
    const lookup = {
      workflow: workflowResourceIdSchema.parse(shopped.id),
      version: shopped.version,
    };
    const oversized = await lookUp(env, {
      actor,
      reviewers: [builder.userId],
      address: work.to,
      lookup,
    });
    const aborted = new AbortController();
    aborted.abort(new Error("stop"));

    expect(oversized).toBe("refused");
    await expect(
      lookUp(env, {
        actor,
        reviewers: [builder.userId],
        address: work.to,
        lookup,
        signal: aborted.signal,
      })
    ).rejects.toThrow("stop");
  });

  it("shows, copies, approves, sends and dismisses nothing of a looked-up draft once its workflow closes, however late", async () => {
    const { builder, admin, backup } = await people();
    await reachingOthers(true);
    const gmail = await ownGmail(backup);
    const teamId = await newTeam(admin, [builder, backup]);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "redberyls");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { key, ask } = await soulOf(builder, backup, "redberyls");
    await answeringProvider(() =>
      answerFor("Your order 10234 has shipped.", "en", { cited: [1] })
    );
    const created = await ask();
    const draft = { ...key, draftId: created.draftId };
    const stub = () => teammateObject(env, key.teammateId);
    const api = backup.api.teammates;
    const [box] = await api.mailboxes(key);
    if (box === undefined) {
      throw new Error("Missing Gmail");
    }
    const { DB: database } = env;
    const take = async () =>
      await database
        .prepare("delete from team_members where team_id=? and user_id=?")
        .bind(teamId, backup.userId)
        .run();
    const giveBack = async () =>
      await database
        .prepare(
          "insert or ignore into team_members(id,team_id,user_id) values(?,?,?)"
        )
        .bind(crypto.randomUUID(), teamId, backup.userId)
        .run();
    const storedOf = async (id: string) =>
      await runInDurableObject(stub(), (_obj, state) =>
        state.storage.sql
          .exec<{
            revision: number;
            mail: string | null;
            settled: number;
          }>(
            "select revision,json_extract(mail,'$.state') mail,sync_due is null settled from drafts where id=?",
            id
          )
          .one()
      );
    const stored = async () => await storedOf(draft.draftId);
    const settledOf = async (id: string) => {
      await vi.waitFor(
        async () => {
          const row = await storedOf(id);
          if (row.settled !== 1) {
            throw new Error("not settled");
          }
        },
        { timeout: 30_000 }
      );
    };
    const atRest = async () => {
      await settledOf(draft.draftId);
    };
    await atRest();

    let ahead: (() => Promise<void>) | undefined;
    const restore = await setObjectEnv(stub(), {
      DB: interruptedDb(async () => {
        await ahead?.();
      }),
    });
    onTestFinished(restore);

    /** Runs `act` with membership revoked ahead of every DB trip in turn. */
    const race = async <T, Prep = undefined>(
      prepare: () => Promise<Prep>,
      beforeRevoke: (prep: Prep) => Promise<boolean>,
      act: (prep: Prep) => Promise<T>,
      afterEach: (out: T) => Promise<void> = async () => {
        await Promise.resolve();
      }
    ) => {
      const pre: T[] = [];
      let post = 0;
      for (let trip = 1; ; trip += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        const prep = await prepare();
        let passed = 0;
        let revoked = false;
        let stillBefore = false;
        ahead = async () => {
          passed += 1;
          if (passed === trip) {
            revoked = true;
            stillBefore = await beforeRevoke(prep);
            await take();
          }
        };
        let out: T;
        try {
          // oxlint-disable-next-line no-await-in-loop
          out = await act(prep);
        } finally {
          ahead = undefined;
          // oxlint-disable-next-line no-await-in-loop
          await giveBack();
        }
        // oxlint-disable-next-line no-await-in-loop
        await afterEach(out);
        // oxlint-disable-next-line no-await-in-loop
        await atRest();
        if (!revoked) {
          return { pre, post, whole: out };
        }
        if (stillBefore) {
          pre.push(out);
        } else {
          post += 1;
        }
      }
    };

    // 1. Opening
    const opened = await race(
      async () => await Promise.resolve(null),
      async () => await Promise.resolve(true),
      async () => {
        const card = await api.draft(draft);
        return card.body;
      }
    );

    // 4. Dismissing (after having been shown the draft)
    const dismissed = await race(
      async () => await api.draft(draft),
      async (card) => {
        const row = await stored();
        return row.revision === card.revision;
      },
      async (card) => {
        const after = await api.dismissDraft({
          ...draft,
          revision: card.revision,
        });
        return after.body;
      },
      async () => {
        const now = await stored();
        await api.undoDraft({ ...draft, revision: now.revision });
      }
    );

    // 2. Copying
    const copied = await race(
      async () => await api.draft(draft),
      async () => await Promise.resolve(true),
      async (card) =>
        await outcome(
          api.copyDraft({ ...pressed(card), body: card.body ?? "" })
        )
    );

    // 3. Approving
    const approvedRace = await race(
      async () => await api.draft(draft),
      async () => {
        const row = await stored();
        return row.mail !== "queued";
      },
      async (card) =>
        await outcome(
          api.approveSend({
            ...pressed(card),
            from: box.from,
            connectionId: box.connectionId,
            to: work.to,
            subject: card.subject,
            text: card.body ?? "",
          })
        ),
      async () => {
        const now = await stored();
        if (now.mail === "queued") {
          await api.undoSend({ ...draft, revision: now.revision });
        }
      }
    );

    // Also confirmCopy and undoSend after being shown and losing access:
    // both still succeed, return no text, and forget `#shown`.
    const beforeCopy = await api.draft(draft);
    const { seenCopy, text: copiedText } = await api.copyDraft({
      ...pressed(beforeCopy),
      body: beforeCopy.body ?? "",
    });
    await take();
    const confirmed = await api.confirmCopy({
      ...draft,
      revision: beforeCopy.revision,
      seenCopy,
      text: copiedText,
    });
    await giveBack();
    const afterForgot = await api.dismissDraft({
      ...draft,
      revision: confirmed.revision,
    });
    await api.undoDraft({ ...draft, revision: afterForgot.revision });
    const beforeUndo = await api.draft(draft);
    const queuedForUndo = await api.approveSend({
      ...pressed(beforeUndo),
      seenCopy: beforeUndo.copied?.at ?? null,
      from: box.from,
      connectionId: box.connectionId,
      to: work.to,
      subject: beforeUndo.subject,
      text: beforeUndo.body ?? "",
    });
    await take();
    const undone = await api.undoSend({
      ...draft,
      revision: queuedForUndo.revision,
    });
    await giveBack();
    await atRest();

    // 5. Sending (if a trip already sent it — on the final `live` trip — ask a fresh draft)
    let sending = draft;
    const sentRace = await race(
      async () => {
        const current = await storedOf(sending.draftId);
        if (current.mail === "sent") {
          const next = await ask(" Please check again.");
          sending = { ...key, draftId: next.draftId };
          await settledOf(sending.draftId);
        }
        const card = await api.draft(sending);
        await api.approveSend({
          ...pressed(card),
          seenCopy: card.copied?.at ?? null,
          from: box.from,
          connectionId: box.connectionId,
          to: work.to,
          subject: card.subject,
          text: card.body ?? "",
        });
        await settledOf(sending.draftId);
        await runInDurableObject(stub(), (_obj, state) => {
          state.storage.sql.exec(
            "update drafts set mail_due=0 where mail_due is not null"
          );
        });
        return sending.draftId;
      },
      async (id) => {
        const row = await storedOf(id);
        return row.mail === "queued";
      },
      async (id) => {
        await runDurableObjectAlarm(stub());
        const row = await storedOf(id);
        return row.mail;
      },
      async () => {
        await settledOf(sending.draftId);
      }
    );

    const sentMail = await gmail.sent();
    const refusals = new Set(["teammate.conflict", "teammate.changed"]);
    // In each act, only the final `live` trip runs after `#mayReadFound`.
    expect({
      tried: [
        opened.pre.length > 1,
        copied.pre.length > 1,
        approvedRace.pre.length > 1,
        dismissed.pre.length > 1,
        sentRace.pre.length > 1,
      ],
      opened: opened.pre.slice(0, -1).filter((body) => body !== null),
      openedWhole: opened.whole,
      copied: copied.pre.slice(0, -1).filter((res) => !refusals.has(res)),
      copiedWhole: copied.whole,
      approved: approvedRace.pre
        .slice(0, -1)
        .filter((res) => !refusals.has(res)),
      approvedWhole: approvedRace.whole,
      dismissed: dismissed.pre.slice(0, -1).filter((body) => body !== null),
      dismissedWhole: dismissed.whole,
      confirmedBody: confirmed.body,
      forgotShown: afterForgot.body,
      undoneBody: undone.body,
      sent: sentRace.pre.slice(0, -1).filter((state) => state !== "refused"),
      sentWhole: sentRace.whole,
      gmailSent: sentMail.length,
    }).toStrictEqual({
      tried: [true, true, true, true, true],
      opened: [],
      openedWhole: "Your order 10234 has shipped.",
      copied: [],
      copiedWhole: "ok",
      approved: [],
      approvedWhole: "ok",
      dismissed: [],
      dismissedWhole: "Your order 10234 has shipped.",
      confirmedBody: null,
      forgotShown: null,
      undoneBody: null,
      sent: [],
      sentWhole: "sent",
      gmailSent: 2 + sentRace.post,
    });
  }, 300_000);
});
