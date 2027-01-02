import {
  chatIdSchema,
  teammateActorSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { skillErrors } from "@grasp-os/shared/skills";
import type { Card } from "@grasp-os/shared/teammates";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import {
  encodeBrainPin,
  readableSources,
} from "../src/chat/assistant/history-access.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { teammateObject } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { cleanupTeammates } from "../src/teammates/cleanup.ts";
import { lookUp } from "../src/teammates/lookup.ts";
import { newTeam } from "./admin-teams.ts";
import {
  connectBefore,
  pausedReply,
  says,
  setObjectEnv,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { interruptedDb } from "./d1-faults.ts";
import {
  cardsOf,
  drafted,
  homeModel,
  ownGmail,
  reachingOthers,
  triaged,
} from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema, settles } from "./json-workflow-apps.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { callAuth, outcome, signedInApi, unique } from "./sign-in.ts";
import { storeHomeSkills } from "./stored-skills.ts";
import {
  answerFor,
  askedLine,
  copyOut,
  isLook,
  reviewed,
  rewrite,
  setup,
  teachesNothing,
  watched,
  work,
} from "./teammate-review.ts";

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
    rewritten: z.boolean().optional(),
    history: z.array(z.object({ reply: z.unknown() })).optional(),
    found: z
      .object({ index: z.int(), records: z.array(z.unknown()) })
      .nullable(),
  }),
});
const requestSchema = z.object({
  // More of them where the model is asked once more.
  messages: z.tuple(
    [
      z.object({
        content: z.union([
          z.string(),
          z.tuple([z.object({ text: z.string() })]),
        ]),
      }),
    ],
    z.unknown()
  ),
});
type Provider = Awaited<ReturnType<typeof fakeProvider>>;
/** What each request told the model, of what was looked up and written before. */
const told = ({ requests }: Provider) =>
  requests.map(({ body }) => {
    const [{ content }] = requestSchema.parse(body).messages;
    return dataSchema.parse(
      JSON.parse(typeof content === "string" ? content : content[0].text)
    ).data;
  });
/** A teammate of `owner`'s that `backup` stands in for, asked where `parcels` are. */
const soulOf = async (
  owner: Person,
  backup: Person,
  parcels: string,
  playbook: string = setup.playbook
) => {
  const api = owner.api.teammates;
  const { teammateId, generation } = await api.create({
    ...setup,
    playbook,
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

const restsOn = ({ sources }: Card) =>
  sources.map(({ kind, index, cited }) => [kind, index, cited]);

const outcomeOf = async (...asked: Parameters<typeof shared>) => {
  const { came } = await shared(...asked);
  return came;
};
/**
 * Has the approved reply `desk` holds be due, and says how trying to send it
 * went. Its own alarm tries, one at a time: run by hand, that alarm would go
 * off beside it, as it is set again for as long as a reply is due.
 */
const triedOnceDue = async (desk: ReturnType<typeof teammateObject>) => {
  await runInDurableObject(desk, async (_obj, state) => {
    state.storage.sql.exec(
      "update drafts set mail_due=1 where mail_due is not null"
    );
    await state.storage.setAlarm(1);
  });
  return await vi.waitFor(async () => {
    const { tried, went } = await runInDurableObject(desk, (_obj, state) =>
      state.storage.sql
        .exec<{ tried: number; went: string }>(
          "select mail_due is not 1 and json_extract(mail,'$.state')!='sending' tried,concat_ws(' ',json_extract(mail,'$.state'),json_extract(mail,'$.code')) went from drafts"
        )
        .one()
    );
    if (tried === 0) {
      throw new Error("Not tried yet");
    }
    return went;
  }, settles);
};

/** Ends that `userId` is in the team, and gives it back. */
const membership = (teamId: string, userId: string) => {
  const { DB: database } = env;
  const change = async (query: string) =>
    await database.prepare(query).bind(teamId, userId).run();
  return {
    lose: async () =>
      await change("delete from team_members where team_id=? and user_id=?"),
    regain: async () =>
      await change(
        "insert into team_members(id,team_id,user_id) values(lower(hex(randomblob(16))),?,?)"
      ),
  };
};
type Moment = (() => Promise<void>) | undefined;
/** A draft with what was looked up in it, and the right of its `backup` to read that, which `lose` ends and `regain` gives back. */
const readByBackup = async (parcels: string) => {
  const { builder, admin, backup } = await people();
  const teamId = await newTeam(admin, [builder, backup]);
  const shopped = await shop(builder, admin, { audience: { teamId } });
  await shopped.app.answers({ FIND_ORDERS: finds() });
  await approved(builder, admin, shopped, parcels);
  await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
  const { key, ask } = await soulOf(builder, backup, parcels);
  await fakeProvider(
    answerFor("Your order 10234 has shipped.", "en", { cited: [1] })
  );
  const { draftId } = await ask();
  const desk = teammateObject(env, key.teammateId);
  // Its copy in D1 follows by itself: no trip of what is done here.
  await expect
    .poll(async () => {
      const kept = await runInDurableObject(desk, (_obj, state) =>
        state.storage.sql
          .exec("select sync_due is null settled from drafts")
          .one()
      );
      return kept.settled;
    })
    .toBe(1);
  const { lose, regain } = membership(teamId, backup.userId);
  const ahead: { trip?: Moment; ask?: Moment } = {};
  const restore = await setObjectEnv(desk, {
    DB: interruptedDb(async () => {
      await ahead.trip?.();
    }),
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown =>
        name === "connectionOwners"
          ? async (...of: Parameters<typeof target.connectionOwners>) => {
              await ahead.ask?.();
              return await target.connectionOwners(...of);
            }
          : Reflect.get(target, name),
    }),
  });
  onTestFinished(restore);
  return {
    api: backup.api.teammates,
    backup,
    desk,
    draft: { ...key, draftId },
    key,
    lose,
    regain,
    /** What the teammate waits for ahead of each `trip` to core's database, and as it asks (`ask`) whose an app is, to say who may read what it found. */
    ahead,
    /**
     * What `act` gives where the right ends at each `moment` in turn, and at
     * last where it never does: ahead of each `trip`, or as each `ask` is made
     * once the shop was asked again. `first` runs before each try.
     */
    lostAtEach: async <Given>(
      moment: keyof typeof ahead,
      act: () => Promise<Given>,
      first?: () => Promise<unknown>
    ) => {
      const given: Given[] = [];
      for (let lost = true; lost;) {
        let passed = 0;
        lost = false;
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        await first?.();
        // oxlint-disable-next-line no-await-in-loop
        const before = await shopped.app.ran();
        ahead[moment] = async () => {
          const now = await shopped.app.ran();
          passed += moment === "trip" || now.length > before.length ? 1 : 0;
          if (passed === given.length + 1) {
            lost = true;
            await lose();
          }
        };
        // oxlint-disable-next-line no-await-in-loop
        given.push(await act());
        ahead[moment] = undefined;
        if (lost) {
          // oxlint-disable-next-line no-await-in-loop
          await regain();
        }
      }
      return given;
    },
  };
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
    const [silent, moved] = [
      await triedOnceDue(desk),
      await triedOnceDue(desk),
    ];

    expect({ silent, moved }).toStrictEqual({
      silent: "queued",
      moved: "refused teammate.changed",
    });
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("sends a reply written on Home only while the app says the same, and shows none once its owner may not read that or its Soul forgot the customer", async () => {
    const { builder, admin, backup } = await people();
    const teamId = await newTeam(admin, [builder]);
    await storeHomeSkills();
    await reachingOthers(true);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "euclases");
    const { key } = await soulOf(builder, backup, "euclases");
    const model = await homeModel({
      triage: () => ({
        cards: [
          triaged("t1", {
            consultSkills: [key.teammateId.replace("tm_", "soul-")],
          }),
        ],
      }),
      draft: () => drafted("Home wrote this."),
      soul: () => ({
        body: "Order 10234 is on its way.",
        asks: [],
        cited: [1],
        language: "en",
        lines: [],
        noReplyReason: null,
        uncounted: [],
        usedSlots: [],
      }),
    });
    const gmail = await ownGmail(builder, new Date());
    const { home } = builder.api;
    const asks = async (ago: number) => {
      await gmail.receive({
        thread: `t-euclases-${ago}`,
        from: `Customer <${work.to}>`,
        subject: "My euclases",
        body: "Where are the euclases I ordered, and when do my euclases arrive?",
        ago,
      });
      await home.makeBrief();
    };
    await asks(5);
    const shown = async () => {
      const [card] = await cardsOf(builder);
      return { itemId: card?.id ?? "", prepared: card?.prepared ?? null };
    };
    /** Has it written, unless it stands already, while the app gives `answers` from now on. */
    const written = async (...answers: unknown[]) => {
      await shopped.app.answers({ FIND_ORDERS: answers });
      const { itemId } = await shown();
      await home.prepareCards({ itemIds: [itemId], ahead: false });
    };
    const send = async (known?: Awaited<ReturnType<typeof shown>>) => {
      const { itemId, prepared } = known ?? (await shown());
      return await outcome(
        home.sendReply({
          itemId,
          revision: prepared?.revision ?? "",
          body: prepared?.reply ?? "None",
          declines: false,
          anyway: false,
        })
      );
    };
    const stands = async () => {
      const { prepared } = await shown();
      return prepared?.writer?.name ?? null;
    };
    const shipped = finds(order("Shipped"));
    const { lose, regain } = membership(teamId, builder.userId);

    await written(shipped);
    const mine = await stands();
    await lose();
    const notMine = await stands();
    await regain();
    await written(shipped, finds(order("Delivered")));
    const moved = [await send(), await stands()];
    await written(
      shipped,
      { content: [{ type: "text", text: "No" }], isError: true },
      shipped
    );
    const silent = [await send(), await stands()];
    const before = await gmail.sent();
    // A Soul that is paused keeps what it wrote.
    const { teammates } = builder.api;
    const paused = await teammates.update({ ...key, state: "paused" });
    const same = await send();
    const { generation } = await teammates.update({
      ...key,
      generation: paused.generation,
      state: "active",
    });
    // A page still open shows it as it was.
    await asks(1);
    await written(shipped, shipped);
    const open = await shown();
    await teammates.eraseContact({ ...key, generation, address: work.to });
    const forgotten = [await send(open), await stands()];
    const sent = await gmail.sent();

    expect({
      told: model.souls().map((asked) => asked.includes("Shipped")),
      mine,
      notMine,
      moved,
      silent,
      before: before.length,
      same,
      again: open.prepared?.writer?.name,
      forgotten,
      sent: sent.length,
    }).toStrictEqual({
      told: [true, true, true, true],
      mine: "Ada",
      notMine: null,
      moved: ["home.thread_moved", null],
      silent: ["home.send_failed", "Ada"],
      before: 0,
      same: "ok",
      again: "Ada",
      forgotten: ["home.thread_moved", null],
      sent: 1,
    });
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

  it("goes on from a reviewer's own text only with what the app says now, and takes no figure for theirs that it said before", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "bixbites");
    await shopped.app.answers({
      FIND_ORDERS: [
        finds(order("Due on 12 March 2027")),
        finds(order("Due on 14 March 2027")),
        finds(order("Due on 14 March 2027")),
        { content: [{ type: "text", text: "No" }], isError: true },
      ],
    });
    const { ask } = await soulOf(builder, backup, "bixbites");
    // The day the app said first is said by the reviewer, and by nobody since.
    const own = "It is due on 12 March 2027, and you get 10% off.";
    const provider = await fakeProvider(
      answerFor("It is on its way.", "en", { cited: [1] }),
      answerFor("It is due on 14 March 2027.", "en", { cited: [1] }),
      // Its day is nobody's now, and stays with a note, as it is their text.
      answerFor(own, "en", { cited: [1] }),
      answerFor("You get 10% off.")
    );
    const api = builder.api.teammates;
    const redraft = async (card: Card, change: { body: string }) => {
      const { seenCopy: _, ...decision } = pressed(card);
      await api.redraft({ ...decision, ...change, instruction: "Warmer." });
      const { revision: _revision, ...key } = decision;
      return await reviewed(api, key);
    };
    const first = await ask();
    const moved = await redraft(first, { body: own });
    const putBack = await redraft(moved, { body: own });
    const silent = await redraft(putBack, { body: `${own} Bye.` });

    const now = [
      [{ number: "10234", status: "Due on 14 March 2027" }],
      own,
      true,
    ];
    expect({
      told: told(provider).map(({ found, previous, rewritten }) => [
        found?.records,
        previous,
        rewritten,
      ]),
      notes: [first, moved, putBack, silent].map(({ notes }) => notes),
    }).toStrictEqual({
      told: [
        [
          [{ number: "10234", status: "Due on 12 March 2027" }],
          undefined,
          undefined,
        ],
        now,
        now,
        // Nobody can say whether what it was told still holds.
        [undefined, undefined, undefined],
      ],
      notes: [[], [], [{ why: "nowhere", shown: "12 March" }], []],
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

  it("shows a remark on what was looked up only to whoever made it, once the reply rests on that no more", async () => {
    const { builder, admin, backup } = await people();
    const teamId = await newTeam(admin, [builder, backup]);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "kunzites");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { key, ask } = await soulOf(builder, backup, "kunzites");
    const provider = await fakeProvider(
      answerFor("It has shipped.", "en", { cited: [1] }),
      answerFor("It has shipped.", "en", { cited: [1] }),
      answerFor("Which order do you mean?"),
      answerFor("Which order do you mean?"),
      answerFor("Which order do you mean?")
    );
    const { draftId, revision } = await ask();
    const { draftId: fileDraftId } = await builder.api.teammates.assign({
      ...key,
      ...work,
      subject: "My kunzites",
      task: "Where are the kunzites I ordered, and when do my kunzites arrive?",
      files: [
        {
          name: "note.txt",
          bytes: Uint8Array.from(new TextEncoder().encode("note")),
        },
      ],
      key: crypto.randomUUID(),
    });
    const withFile = fileDraftId ?? "";
    const fileDraft = await reviewed(builder.api.teammates, {
      ...key,
      draftId: withFile,
    });
    await callAuth("/organization/remove-team-member", admin.session, {
      teamId,
      userId: backup.userId,
    });
    const seenBy = async ({ api }: Person) => {
      const card = await api.teammates.draft({ ...key, draftId });
      return [card.body, card.remarks?.map(({ text: said }) => said)];
    };
    const before = await seenBy(backup);
    const owned = builder.api.teammates;
    await owned.redraft({
      ...key,
      draftId,
      revision,
      instruction: "Say that 10234 has shipped.",
    });
    const afterRedraft = await reviewed(owned, { ...key, draftId });
    const after = await seenBy(backup);
    const own = await seenBy(builder);
    await backup.api.teammates.redraft({
      ...key,
      draftId,
      revision: afterRedraft.revision,
      instruction: "Repeat earlier remarks.",
    });
    await reviewed(backup.api.teammates, { ...key, draftId });
    await owned.redraft({
      ...key,
      draftId: withFile,
      revision: fileDraft.revision,
      removeFiles: [0],
      instruction: "Say that 10234 has shipped.",
    });
    await reviewed(owned, { ...key, draftId: withFile });

    expect({
      before,
      after,
      own,
      leakedToModel: JSON.stringify(provider.requests.slice(2)).includes(
        "10234"
      ),
    }).toStrictEqual({
      before: [null, undefined],
      after: ["Which order do you mean?", undefined],
      own: ["Which order do you mean?", ["Say that 10234 has shipped."]],
      leakedToModel: false,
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

  it("marks a discount only the app names, also where a reviewer leaves it in", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "morganites");
    // Whoever orders with somebody's address can type a note there.
    await shopped.app.answers({
      FIND_ORDERS: finds(order("Shipped, agreed 50% off")),
    });
    const { ask } = await soulOf(builder, backup, "morganites");
    const said = "Order 10234 has shipped, with 50% off.";
    const reply = answerFor(said, "en", { cited: [1] });
    await fakeProvider(reply, reply);
    const first = await ask();
    const { seenCopy: _, ...decision } = pressed(first);
    // A reviewer who leaves it in as they rewrite the rest doesn't give it.
    await builder.api.teammates.redraft({
      ...decision,
      body: `Hi! ${said}`,
      instruction: "Warmer.",
    });
    const { revision: _revision, ...key } = decision;
    const again = await reviewed(builder.api.teammates, key);

    const marked = [{ why: "outsider", shown: "50%" }];
    expect([first.notes, again.notes]).toStrictEqual([marked, marked]);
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
    await approved(builder, admin, shopped, "alexandrites");
    await shopped.app.answers({
      FIND_ORDERS: finds(order("Held back until the invoice is paid")),
    });
    const { key, ask } = await soulOf(builder, backup, "alexandrites");
    await watched(key);
    const looks: string[] = [];
    await answeringProvider((requests) => {
      const body = requests.at(-1)?.body;
      if (!isLook(body)) {
        return answerFor("It is on its way.", "en", { cited: [1] });
      }
      looks.push(JSON.stringify(body));
      return teachesNothing;
    });
    const { draftId } = await ask();
    const api = builder.api.teammates;
    const draft = { ...key, draftId };
    await rewrite(
      api,
      draft,
      "Say hi. Order 10234 is held back until the invoice is paid. Be brief."
    );
    await copyOut(api, draft);
    await askedLine(api, key);

    expect(looks).toStrictEqual([
      expect.stringContaining(
        String.raw`\"typed\":[\"Say hi.\",\"Be brief.\"]`
      ),
    ]);
  });

  it("tells no later draft of a reply that rests on what an app said, as not all who check that one may read it", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "sinhalites");
    await shopped.app.answers({
      FIND_ORDERS: [
        finds(order("Shipped")),
        finds(order("Shipped")),
        { content: [{ type: "text", text: "No" }], isError: true },
      ],
    });
    const { key, ask } = await soulOf(builder, backup, "sinhalites");
    const provider = await fakeProvider(
      answerFor("Your order 10234 has shipped.", "en", { cited: [1] }),
      answerFor("I'll come back to you on it.")
    );
    const api = builder.api.teammates;
    const { draftId } = await ask();
    const copied = await copyOut(api, { ...key, draftId });
    await api.finishDraft({
      ...pressed(copied),
      seenCopy: copied.copied?.at ?? null,
    });
    await ask(" I need them.");

    expect(told(provider).map(({ history }) => history)).toStrictEqual([
      undefined,
      [{ reply: null }],
    ]);
    expect(JSON.stringify(provider.requests)).not.toContain(
      "Your order 10234 has shipped."
    );
  });

  it("shows the model nothing of the reply a remark was about once the app says something else", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "spinels");
    const late = "Held back until the invoice is paid";
    await shopped.app.answers({ FIND_ORDERS: finds(order(late)) });
    const { key, ask } = await soulOf(builder, backup, "spinels");
    await watched(key);
    const looks: string[] = [];
    const replies = [`Hello. ${late}.`, "It has shipped."];
    await answeringProvider((requests) => {
      const body = requests.at(-1)?.body;
      if (!isLook(body)) {
        return answerFor(replies.shift() ?? "", "en", { cited: [1] });
      }
      looks.push(JSON.stringify(body));
      return teachesNothing;
    });
    const { draftId } = await ask();
    const api = builder.api.teammates;
    const draft = { ...key, draftId };
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    await rewrite(api, draft, "Too stiff.");
    await copyOut(api, draft);
    await askedLine(api, key);

    expect(looks).toStrictEqual([
      expect.stringContaining(
        String.raw`\"typed\":[\"Too stiff.\"],\"was\":[]`
      ),
    ]);
  });

  it("asks its owner about no line from a reply once they may not read what was found for it, and about the next", async () => {
    const { builder, admin, backup } = await people();
    const teamId = await newTeam(admin, [builder, backup]);
    const shopped = await shop(builder, admin, { audience: { teamId } });
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "sugilites");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { key, ask } = await soulOf(builder, backup, "sugilites");
    await watched(key);
    const line = { rule: "Leave out closing phrases.", replaces: null };
    const next = { rule: "Greet people by saying hi.", replaces: null };
    const taught = (rule: typeof line) =>
      says(JSON.stringify({ ...rule, from: [1] }));
    const look = pausedReply(taught(next), 3);
    const looks = [taught(line), look.reply, taught(next)];
    await answeringProvider((requests) => {
      const body = requests.at(-1)?.body;
      return isLook(body)
        ? looks.shift()
        : answerFor("It is on its way.", "en", {
            cited: JSON.stringify(body).includes("sugilites") ? [1] : [],
          });
    });
    const api = builder.api.teammates;
    const wished = async (draftId: string | null, wish: string) => {
      const draft = { ...key, draftId: draftId ?? "" };
      await reviewed(api, draft);
      await rewrite(api, draft, wish);
      return draft;
    };
    /** One nothing is looked up for. */
    const plain = async (to: string) => {
      const { draftId } = await api.assign({
        ...key,
        ...work,
        to,
        key: crypto.randomUUID(),
      });
      return await wished(draftId, "Say hi.");
    };
    const teaches = async (draft: Awaited<ReturnType<typeof wished>>) => {
      await copyOut(api, draft);
      return await askedLine(api, key);
    };
    const { draftId } = await ask();
    const found = await wished(draftId, "No closing phrase.");
    const early = await plain("a@example.net");
    const late = await plain("b@example.net");
    const last = await plain("c@example.net");
    const lesson = await teaches(found);
    // It reached the clipboard: that is noted also while connect is down.
    const card = await api.draft(early);
    const { text: taken } = await api.copyDraft({
      ...pressed(card),
      body: card.body ?? "",
    });
    const restore = await setObjectEnv(teammateObject(env, key.teammateId), {
      CONNECT: connectBefore("connectionOwners", async () => {
        await Promise.resolve();
        throw new Error("connect is unreachable");
      }),
    });
    let unsure: typeof lesson;
    try {
      await api.confirmCopy({ ...pressed(card), text: taken });
      unsure = await askedLine(api, key);
    } finally {
      await restore();
    }
    const still = await askedLine(api, key);
    const { lose, regain } = membership(teamId, builder.userId);
    await lose();
    const hidden = await askedLine(api, key);
    const yes = await outcome(api.learn({ ...found, ...line, keep: true }));
    await copyOut(api, late);
    try {
      await look.reached;
      await regain();
    } finally {
      look.release();
    }
    const back = await askedLine(api, key);
    await lose();
    const after = await teaches(last);

    expect({ lesson, unsure, still, hidden, yes, back, after }).toMatchObject({
      lesson: line,
      unsure: undefined,
      still: line,
      hidden: undefined,
      yes: "teammate.not_found",
      back: line,
      after: next,
    });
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

  it("shows whoever may no longer read it nothing of it, however late, and does what they ask without it", async () => {
    const { api, draft, lose, regain, lostAtEach } =
      await readByBackup("redberyls");
    const opened = await lostAtEach("trip", async () => {
      const { body } = await api.draft(draft);
      return body;
    });
    const card = await api.draft(draft);
    const { seenCopy, text: copied } = await api.copyDraft({
      ...pressed(card),
      body: card.body ?? "",
    });
    await lose();
    const { revision } = card;
    const confirmed = await api.confirmCopy({
      ...draft,
      revision,
      seenCopy,
      text: copied,
    });
    await regain();
    const forgotten = await api.dismissDraft({ ...draft, revision });
    await api.undoDraft({ ...draft, revision: forgotten.revision });
    const again = await api.draft(draft);
    await lose();
    const dismissed = await api.dismissDraft({
      ...draft,
      revision: again.revision,
    });

    // Who may is asked right after, in the last trip there is.
    expect(opened.length).toBeGreaterThan(3);
    expect(new Set(opened.slice(0, -2))).toStrictEqual(new Set([null]));
    expect({
      whole: opened.at(-1),
      confirmed: [confirmed.copied !== null, confirmed.body],
      // They have to open it again first.
      forgotten: [forgotten.state, forgotten.body],
      again: again.body,
      dismissed: [dismissed.state, dismissed.body],
    }).toStrictEqual({
      whole: "Your order 10234 has shipped.",
      confirmed: [true, null],
      forgotten: ["dismissed", null],
      again: "Your order 10234 has shipped.",
      dismissed: ["dismissed", null],
    });
  });

  it("copies, approves and sends nothing for whoever may no longer read it, also once the app has answered again", async () => {
    await reachingOthers(true);
    const { api, backup, desk, draft, key, lose, regain, lostAtEach } =
      await readByBackup("tanzanites");
    const gmail = await ownGmail(backup);
    const [box] = await api.mailboxes(key);
    if (box === undefined) {
      throw new Error("Missing Gmail");
    }
    const card = await api.draft(draft);
    const approve = async (seen: Card) =>
      await api.approveSend({
        ...pressed(seen),
        from: box.from,
        connectionId: box.connectionId,
        to: work.to,
        subject: seen.subject,
        text: seen.body ?? "",
      });
    const copying = await lostAtEach(
      "ask",
      async () =>
        await outcome(
          api.copyDraft({ ...pressed(card), body: card.body ?? "" })
        )
    );
    const approving = await lostAtEach(
      "ask",
      async () => await outcome(approve(card))
    );
    const { revision } = await api.draft(draft);
    await lose();
    const undone = await api.undoSend({ ...draft, revision });
    await regain();
    const sending = await lostAtEach(
      "ask",
      async () => await triedOnceDue(desk),
      async () => await approve(await api.draft(draft))
    );
    const sent = await gmail.sent();
    // It is asked more than once after the app has answered, last right before a reply leaves.
    expect(copying.length).toBeGreaterThan(1);
    expect(approving.length).toBeGreaterThan(1);
    expect(sending.length).toBeGreaterThan(2);
    expect({
      copying: [...new Set(copying.slice(0, -1)), copying.at(-1)],
      approving: [...new Set(approving.slice(0, -1)), approving.at(-1)],
      undone: [undone.state, undone.body],
      sending: [...new Set(sending.slice(0, -1)), sending.at(-1)],
      sent: sent.length,
    }).toStrictEqual({
      copying: ["teammate.changed", "ok"],
      approving: ["teammate.changed", "ok"],
      undone: ["review", null],
      sending: ["refused teammate.changed", "sent"],
      sent: 1,
    });
  });

  it("goes on from what it wrote, or not at all, where nobody can say for a moment who may read it", async () => {
    const { api, ahead, draft } = await readByBackup("painites");
    const { revision } = await api.draft(draft);
    const provider = await fakeProvider(answerFor("Hi. It has shipped."));
    let asked = 0;
    ahead.ask = async () => {
      await Promise.resolve();
      asked += 1;
      // As it is read it can, and right before it is written again it can't.
      if (asked === 2) {
        throw new Error("connect is unreachable");
      }
    };
    const redraft = async () =>
      await outcome(
        api.redraft({ ...draft, revision, instruction: "Say hi." })
      );
    const tried = [await redraft(), await redraft()];
    await reviewed(api, draft);

    expect(tried).toStrictEqual(["teammate.unavailable", "ok"]);
    expect(told(provider).map(({ previous }) => previous)).toStrictEqual([
      "Your order 10234 has shipped.",
    ]);
  });

  it("stands beside what is kept about the same person and the Soul's own skill, each by its own number, and all of it goes with whoever is erased", async () => {
    const { builder, admin, backup } = await people();
    const shopped = await shop(builder, admin);
    await shopped.app.answers({ FIND_ORDERS: finds() });
    await approved(builder, admin, shopped, "cuprites");
    await shopped.app.answers({ FIND_ORDERS: finds(order("Shipped")) });
    const { key, ask } = await soulOf(
      builder,
      backup,
      "cuprites",
      "Be brief.\n\n## Good to know\n- Carrier: Canoe Post\n- Depot:\n\n## Use when someone asks where their order is\nName the carrier."
    );
    const { teammateId } = key;
    const about = { teammateId, about: work.to };
    const kept = "Wants the carrier named.";
    const later = "Reads mail on Mondays.";
    await backup.api.teammates.tell({ ...about, says: kept, replaces: null });
    const api = builder.api.teammates;
    await api.tell({ ...about, says: later, replaces: null });
    const provider = await fakeProvider(
      answerFor("10234 has shipped with Canoe Post.", "en", {
        cited: [1, 3],
      }),
      answerFor("10234 has shipped.", "en", { cited: [3] })
    );
    const first = await ask();
    const { copied } = await api.confirmCopy({
      ...pressed(first),
      text: first.body ?? "",
    });
    await api.finishDraft({ ...pressed(first), seenCopy: copied?.at ?? null });
    const second = await ask();
    const sent = provider.requests.map(({ body }) => JSON.stringify(body));
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    await cleanupTeammates(env, new Date());
    const { generation } = await api.get({ teammateId });
    const left = await api.draft({
      teammateId,
      generation,
      draftId: second.draftId,
    });
    const facts = await api.facts(about);
    await api.eraseContact({ teammateId, generation, address: work.to });
    await cleanupTeammates(env, new Date());

    expect({
      first: restsOn(first),
      second: restsOn(second),
      reasons: [first.reasons, second.reasons],
      known: sent.map((body) => body.includes("Carrier: Canoe Post")),
      blank: sent.map((body) => body.includes("Depot")),
      left: [left.body, left.sources],
      facts,
      gone: [
        await outcome(api.facts(about)),
        await outcome(
          api.tell({ ...about, says: "Back again.", replaces: null })
        ),
      ],
    }).toStrictEqual({
      first: [
        ["fact", 1, true],
        ["fact", 2, false],
        ["found", 3, true],
        ["skill", 4, false],
      ],
      second: [
        ["fact", 1, false],
        ["fact", 2, false],
        ["found", 3, true],
        ["skill", 4, false],
      ],
      reasons: [["outside"], ["outside"]],
      known: [true, true],
      blank: [false, false],
      left: [null, []],
      facts: [later],
      gone: ["teammate.not_found", "teammate.excluded"],
    });
  });
});
